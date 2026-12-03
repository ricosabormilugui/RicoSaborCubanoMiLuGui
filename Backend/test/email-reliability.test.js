import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { sendContact } from "../src/controllers/contact.controller.js";
import { registerCustomer } from "../src/controllers/auth.controller.js";
import { confirmOrderPayment, expirePaymentReservation, updateOrderStatus } from "../src/repositories/orders.repository.js";
import { commitOrderUnitOfWork } from "../src/services/order-unit-of-work.service.js";
import { sweepPaymentNotifications } from "../src/services/order-expiration.job.js";
import { notifyCustomerOrderStatus } from "../src/services/order-notification.service.js";
import { replyContactForAdmin } from "../src/controllers/admin-contacts.controller.js";
import { ObjectId } from "mongodb";
import { closeMongoConnection, getDb, runMongoTransaction } from "../src/lib/mongo.js";
import { createEmailDeliveryService, emailDeliveryService, sendResendEmail } from "../src/services/email-delivery.service.js";
import { sendContactEmail, sendOrderEmail, sendOrderStatusEmail } from "../src/services/email.service.js";
import { deliverOrderRecovery, recoverOrder } from "../src/services/order-recovery.service.js";
import { notifyContact } from "../src/services/contact-notification.service.js";

const env = { RESEND_API_KEY: "synthetic", NOTIFY_EMAIL_FROM: "sender@example.test", NOTIFY_EMAIL_TO: "admin@example.test" };
const accepted = { state: "accepted", providerId: "fake-provider-id" };
const unavailable = { state: "failed", error: "email-provider-500", retryable: true };

globalThis.fetch = () => { throw new Error("No se permite la red HTTP en esta prueba"); };

test("Resend: ID de proveedor, clave estable y errores sanitizados", async () => {
  const request = async (_url, init) => {
    assert.equal(init.headers["Idempotency-Key"], "stable-id");
    return Response.json({ id: "fake-provider-id" });
  };
  assert.deepEqual(await sendResendEmail({}, "stable-id", { env, request }), accepted);
  for (const [status, name, retryable] of [
    [422, "validation_error", false], [401, "invalid_api_key", false], [429, "rate_limit_exceeded", true],
    [409, "invalid_idempotent_request", false], [409, "concurrent_idempotent_requests", true], [503, "internal_error", true]
  ]) {
    const result = await sendResendEmail({}, "stable-id", { env, request: async () =>
      Response.json({ name, message: "no almacenar este dato" }, { status, headers: { "Retry-After": "75" } }) });
    assert.deepEqual(result, { state: "failed", error: "email-provider-" + status, retryable, retryAfter: 75_000 });
  }
  assert.deepEqual(await sendResendEmail({}, "stable-id", { env, request: async () => {
    throw Object.assign(new Error("mensaje privado"), { code: "EXTERNAL_TIMEOUT" });
  } }), { state: "failed", error: "email-timeout", retryable: true });
});

test("Registro persistente de correo en MongoDB local desechable", { skip: process.env.RUN_LOCAL_EMAIL_MONGO !== "1" }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "mixsabor-f052-"));
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  process.env.MONGODB_URI = `mongodb://127.0.0.1:${port}/?directConnection=true`;
  process.env.MONGODB_DB_NAME = "mixsabor_email_test";
  process.env.MONGODB_SERVER_SELECTION_TIMEOUT_MS = "300";
  const child = spawn("mongod", ["--dbpath", directory, "--port", String(port), "--bind_ip", "127.0.0.1", "--replSet", "emailTest"], { stdio: "ignore" });
  let spawnError;
  child.on("error", error => { spawnError = error; });
  t.after(async () => {
    await closeMongoConnection();
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  let db;
  for (let attempt = 0; attempt < 30; attempt++) {
    if (spawnError) throw spawnError;
    try {
      const socket = createConnection({ port, host: "127.0.0.1" });
      await once(socket, "connect");
      socket.end();
      db = await getDb();
      await db.command({ ping: 1 });
      break;
    } catch (error) {
      if (attempt === 29) throw error;
      await delay(120);
    }
  }
  const adminDb = db.client.db("admin");
  await adminDb.command({ replSetInitiate: { _id: "emailTest", members: [{ _id: 0, host: `127.0.0.1:${port}` }] } });
  for (let attempt = 0; attempt < 50; attempt++) {
    if ((await adminDb.command({ hello: 1 })).isWritablePrimary) break;
    if (attempt === 49) assert.fail("La réplica aislada no admite transacciones");
    await delay(100);
  }
  assert.equal(new URL(process.env.MONGODB_URI).hostname, "127.0.0.1");
  assert.equal(db.databaseName, "mixsabor_email_test");
  const collection = db.collection("email_deliveries");
  const createDelivery = (options = {}) => createEmailDeliveryService({
    collectionProvider: async () => collection, env, transport: async () => accepted, ...options
  });

  await t.test("F05.3: el pedido y ambos avisos hacen rollback juntos y se reanudan tras commit", async () => {
    const orders = db.collection("orders");
    const staged = [];
    const delivery = createDelivery({ transport: async payload => {
      staged.push(payload.to[0]);
      return accepted;
    } });
    const transact = (orderId, abort) => runMongoTransaction(async session => {
      const order = { orderId, items: [], paymentMethod: "cash", customer: { email: "customer@example.test" } };
      await commitOrderUnitOfWork(order, {
        session, customerUpserter: async () => null, stockAdjuster: async () => {}, notificationWriter: async () => {},
        orderSaver: (value, { session }) => orders.insertOne(value, { session }),
        emailWriter: (value, { session }) => sendOrderEmail(value, { env, session, delivery })
      });
      if (abort) throw new Error("rollback intencional");
    });
    await assert.rejects(transact("rollback-email", true), /rollback intencional/);
    assert.equal(await orders.countDocuments({ orderId: "rollback-email" }), 0);
    assert.equal(await collection.countDocuments({ entityId: "rollback-email" }), 0);
    await transact("after-commit", false);
    assert.equal(await orders.countDocuments({ orderId: "after-commit" }), 1);
    assert.equal(await collection.countDocuments({ entityId: "after-commit", state: "pending" }), 2);
    assert.deepEqual(staged, []);
    const restarted = createDelivery({
      clock: () => new Date(Date.now() + 25 * 60 * 60_000),
      transport: async payload => { staged.push(payload.to[0]); return accepted; }
    });
    assert.equal((await restarted.retryDue()).length, 2);
    assert.deepEqual(staged.sort(), ["admin@example.test", "customer@example.test"]);
    assert.equal((await restarted.retryDue()).length, 0);
  });

  await t.test("F05.3.2: recorridos de correo, confirmaciones, recuperación y políticas retiradas", async (t) => {
    const oldFetch = globalThis.fetch;
    const testEnv = { ...env, APP_ENV: "development", COUPON_ENGINE_ENABLED: "false",
      PAYMENT_BIZUM_PHONE: "600000001", ORDERS_COLLECTION: "orders", MONGODB_ORDERS_COLLECTION: "orders" };
    const previousEnv = Object.fromEntries(Object.keys(testEnv).map(key => [key, process.env[key]]));
    t.after(() => {
      globalThis.fetch = oldFetch;
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    Object.assign(process.env, testEnv);
    const requests = [];
    globalThis.fetch = async (target, init) => {
      assert.equal(target, "https://api.resend.com/emails");
      requests.push(JSON.parse(init.body));
      return Response.json({ id: "fake-f053-" + requests.length });
    };
    const invoke = async (handler, body) => {
      let result;
      await handler({ body }, { status(code) { result = { code }; return this; }, json(value) { result.body = value; } });
      return result;
    };
    const registration = await invoke(registerCustomer, { fullName: "Prueba", email: "welcome@example.test", password: "Abcdef12345" });
    assert.equal(registration.code, 201, JSON.stringify(registration));
    assert.equal(await collection.countDocuments({ event: "account.welcome", entityId: registration.body.userId, state: "pending" }), 1);
    assert.deepEqual(requests, []);
    const contact = await invoke(sendContact, { name: "Prueba", email: "contact@example.test", message: "Hola", requestId: "f053-contact" });
    assert.equal(contact.code, 200, JSON.stringify(contact));
    assert.equal(await collection.countDocuments({ entityId: contact.body.contactId }), 1);
    const contactReply = await invoke((req, res) => replyContactForAdmin({
      ...req, get: () => "f0532-contact", params: { id: contact.body.contactId }
    }, res), { message: "Respuesta", sendEmail: true });
    assert.equal(contactReply.code, 200);
    assert.deepEqual(requests.map(email => email.to[0]).sort(), ["admin@example.test", "contact@example.test"]);
    const again = await invoke(sendContact, { name: "Prueba", email: "contact@example.test", message: "Hola", requestId: "f053-contact" });
    assert.equal(again.body.duplicated, true);

    const now = new Date();
    const orders = db.collection("orders");
    const order = (orderId, fields = {}) => ({
      orderId, status: "nuevo", paymentStatus: "pending", payment: { status: "pending", method: "bizum" },
      paymentMethod: "bizum", deliveryType: "pickup", paymentExpiresAt: new Date(+now + 10 * 60_000).toISOString(),
      createdAt: new Date(+now - 30 * 60_000).toISOString(), customer: { email: "orders@example.test" },
      items: [], total: 15, statusHistory: [{ status: "nuevo", at: now.toISOString() }], ...fields
    });
    const update = (orderId, status, statusNote) => updateOrderStatus(orderId, status, { statusNote }, {
      emailWriter: (updated, options) => notifyCustomerOrderStatus(updated, { status, statusNote }, options)
    });
    const createOrder = value => runMongoTransaction(async session => {
      await orders.insertOne(value, { session });
      await sendOrderEmail(value, { session });
    });
    for (const [id, deliveryType, nextStatus] of [["pickup", "pickup", "listo"], ["delivery", "delivery", "enviado"]]) {
      await createOrder(order(id, { deliveryType, customer: { email: id + "@example.test" } }));
      const confirm = () => confirmOrderPayment(id, { status: "paid", confirmedAt: now.toISOString() }, {},
        { now, notifyCustomer: true, confirmOrder: true });
      const concurrent = await Promise.all([confirm(), confirm()]);
      assert.equal(concurrent.filter(Boolean).length, 1);
      assert.equal(concurrent.find(Boolean).status, "confirmado");
      await update(id, "confirmado");
      await update(id, "preparando");
      await update(id, nextStatus);
      await update(id, "entregado");
    }
    await createOrder(order("expired", {
      customer: { email: "expired@example.test" }, paymentExpiresAt: new Date(+now - 5 * 60_000).toISOString()
    }));
    const expired = await expirePaymentReservation("expired", { now, queueEmails: true });
    assert.equal(expired.cancellationReason, "payment_expired");
    assert.equal(await expirePaymentReservation("expired", { now, queueEmails: true }), null);
    await orders.insertMany([order("independent"), order("manual", { paymentStatus: "paid" }), order("pending")]);
    const payment = await confirmOrderPayment("independent", { status: "paid", confirmedAt: now.toISOString() }, {}, { now, notifyCustomer: true });
    assert.equal(payment.status, "nuevo");
    await update("independent", "confirmado");
    await update("manual", "cancelado", "La fecha solicitada no estaba disponible.");
    const old = [
      { event: "order.payment_reminder", occurrence: "expiry", subject: "Recordatorio antiguo" },
      { event: "order.expired_admin", occurrence: "expiry", subject: "Expiración antigua" },
      { event: "order.recovery", occurrence: "event", subject: "Recuperación antigua" },
      { event: "contact.acknowledged", occurrence: "", subject: "Acuse antiguo" },
      { event: "order.status", occurrence: "delivered", subject: "Tu pedido ha sido entregado" },
      { event: "order.status", occurrence: "2", subject: "Tu pedido está en preparación" }
    ];
    await collection.insertMany(old.map((entry, index) => ({
      _id: "retired-" + index, entityId: "legacy", event: entry.event, occurrence: entry.occurrence, role: "customer",
      state: index % 2 ? "retry_pending" : "pending", attempts: index % 2, maxAttempts: 4, nextAttemptAt: new Date(+now - 1000),
      expiresAt: new Date(+now + 10_000), payload: { subject: entry.subject, to: ["legacy@example.test"] }
    })));
    await collection.insertOne({ _id: "historical-accepted", entityId: "legacy", event: "order.payment_reminder", state: "accepted", providerId: "old" });
    await sweepPaymentNotifications();
    const restarted = createEmailDeliveryService();
    await restarted.retryDue({ limit: 50 });
    await restarted.retryDue({ limit: 50 });
    assert.equal(await collection.countDocuments({ event: "order.payment_reminder", entityId: "pending" }), 0);
    assert.equal(await collection.countDocuments({ entityId: "legacy", state: "skipped", error: "email-policy-retired" }), old.length);
    assert.equal((await collection.findOne({ _id: "historical-accepted" })).providerId, "old");
    assert.ok(!requests.some(email => email.to[0] === "legacy@example.test"));
    for (const id of ["pickup", "delivery"]) {
      const copy = requests.filter(email => email.to[0] === id + "@example.test");
      assert.equal(copy.length, 3);
      assert.equal(copy.filter(email => email.subject.startsWith("Pago y pedido confirmados")).length, 1);
      assert.ok(copy.some(email => email.subject.includes(id === "pickup" ? "está listo" : "está en camino")));
    }
    const unpaid = requests.filter(email => email.to[0] === "expired@example.test");
    assert.equal(unpaid.length, 2);
    assert.ok(unpaid.some(email => /PAGO PENDIENTE[\s\S]*Bizum/.test(email.text)));
    assert.ok(unpaid.some(email => email.subject.includes("ha sido cancelado")));
    assert.equal(requests.filter(email => email.to[0] === env.NOTIFY_EMAIL_TO && email.subject.includes("#expired")).length, 1);
    const paymentOnly = requests.find(email => email.subject === "Pago confirmado · Pedido #independent");
    assert.ok(paymentOnly && !paymentOnly.text.includes("Tu pedido está confirmado"));
    assert.ok(requests.some(email => email.subject.includes("#independent está confirmado")));
    assert.ok(requests.some(email => email.text.includes("La fecha solicitada no estaba disponible.")));
    assert.ok(requests.some(email => email.to[0] === "welcome@example.test"));
    const customer = new ObjectId();
    await db.collection("customers").insertOne({ _id: customer, email: "historical@example.test", orderCount: 0, orderIds: [], totalSpent: 0 });
    const previous = new Date(+now - 3 * 86_400_000).toISOString();
    await orders.insertOne(order("historically-delivered", {
      customerId: String(customer), status: "cancelado", paymentStatus: "cancelled",
      payment: { status: "cancelled", method: "bizum" }, paymentExpiresAt: previous,
      paymentExpiredAt: now.toISOString(), inventoryReleasedAt: now.toISOString(),
      cancellationReason: "payment_expired", inventoryReleaseReason: "payment_expired",
      deliveryDate: previous.slice(0, 10), deliverySlot: "12:00-14:00",
      delivery: { type: "pickup", date: previous.slice(0, 10), slot: "12:00-14:00" },
      customer: { email: "historical@example.test" }
    }));
    const historical = await recoverOrder("historically-delivered", {
      mode: "paid", epoch: now.toISOString(), reason: "Pedido entregado y pago comprobado",
      reference: "ref-f053-historical", paymentVerified: true, alreadyDelivered: true
    }, { key: "historical-order-email", actor: "admin:test", now });
    assert.equal(historical.event.next.status, "entregado");
    assert.deepEqual(await deliverOrderRecovery(historical.event), { deliveryState: "not_required" });
    assert.equal(await collection.countDocuments({ entityId: "historically-delivered" }), 0);
    const future = new Date(+now + 86_400_000).toISOString().slice(0, 10);
    const recoveryProduct = new ObjectId();
    await db.collection("products").insertOne({ _id: recoveryProduct, name: "Prueba", price: 15, category: "tartas", published: true, available: true, trackStock: false });
    for (const mode of ["pending", "paid"]) {
      const id = "recover-" + mode;
      await orders.insertOne(order(id, {
        items: [{ productId: String(recoveryProduct), quantity: 1, unitPrice: 15 }],
        status: "cancelado", paymentStatus: "cancelled", payment: { status: "cancelled", method: "bizum" },
        paymentExpiresAt: previous, paymentExpiredAt: now.toISOString(), inventoryReleasedAt: now.toISOString(),
        cancellationReason: "payment_expired", inventoryReleaseReason: "payment_expired",
        deliveryDate: future, deliverySlot: "12:00-14:00", delivery: { type: "pickup", date: future, slot: "12:00-14:00" }
      }));
      const restored = await recoverOrder(id, {
        mode, epoch: now.toISOString(), reason: "Rectificación administrativa",
        ...(mode === "paid" ? { reference: "ref-f0532-paid", paymentVerified: true } : {})
      }, { key: "recover-email-silent-" + mode, actor: "admin:test", now });
      assert.equal(restored.event.next.paymentStatus, mode === "paid" ? "paid" : "pending");
      assert.deepEqual(await deliverOrderRecovery(restored.event), { deliveryState: "processed" });
    }
    await sweepPaymentNotifications();
    const restartedAfterRecovery = createEmailDeliveryService({ clock: () => new Date(+now + 60 * 60_000) });
    await restartedAfterRecovery.retryDue();
    assert.equal(await collection.countDocuments({ entityId: { $in: ["recover-pending", "recover-paid"] } }), 0);
    await update("recover-paid", "listo");
    await emailDeliveryService.retryDue();
    assert.equal(await collection.countDocuments({ entityId: "recover-paid", event: "order.status", state: "accepted" }), 1);
    assert.equal(await collection.countDocuments({ event: /newsletter|coupon/i }), 0);
  });

  await t.test("pedido: cliente y administración independientes y sin falsos positivos", async () => {
    const order = { orderId: "created", status: "nuevo", customer: { email: "customer@example.test" }, paymentMethod: "cash" };
    for (const failed of [null, env.NOTIFY_EMAIL_TO, order.customer.email]) {
      const calls = [];
      const delivery = createDelivery({ transport: async ({ to }) => {
        calls.push(to[0]);
        return to[0] === failed ? { state: "failed", error: "email-provider-422" } : accepted;
      } });
      const orderId = "created-" + (failed ?? "ok");
      const result = await sendOrderEmail({ ...order, orderId }, { delivery, env, loadPaymentSettings: async () => ({}) });
      assert.deepEqual(calls.sort(), [env.NOTIFY_EMAIL_TO, order.customer.email]);
      assert.equal(result[0].sent, failed !== env.NOTIFY_EMAIL_TO);
      assert.equal(result[1].sent, failed !== order.customer.email);
    }
    const delivery = createDelivery();
    const skipped = await sendOrderStatusEmail({ ...order, orderId: "no-email", customer: {} }, { status: "listo" }, { delivery, env });
    assert.deepEqual([skipped.sent, skipped.state, skipped.warning], [false, "skipped", "email-no-recipient"]);
    let requests = 0;
    const unconfigured = createDelivery({ env: {}, transport: async () => { requests++; return accepted; } });
    const [admin, customer] = await sendOrderEmail(order, { delivery: unconfigured, env: {} });
    assert.equal(requests, 0);
    assert.deepEqual([admin.warning, customer.warning], ["email-configuration", "email-configuration"]);
  });

  await t.test("contacto: reintento diferido y límite de cuatro intentos", async () => {
    let now = new Date();
    const calls = [];
    const delivery = createDelivery({ clock: () => now, transport: async (payload, key) => {
      calls.push({ payload, key });
      return calls.length === 1 ? unavailable : accepted;
    } });
    const contact = { _id: "contact", name: "Prueba", email: "customer@example.test", message: "Hola" };
    const first = await notifyContact(contact, { send: data => sendContactEmail(data, { delivery, env }) });
    assert.equal(first.notifications.email.state, "retry_pending");
    assert.equal((await delivery.retryDue()).length, 0);
    now = new Date(now.getTime() + 61_000);
    const [retry] = await delivery.retryDue();
    assert.equal(retry.state, "accepted");
    assert.deepEqual(calls[0], calls[1]);
    const stored = await collection.findOne({ _id: retry.deliveryId });
    assert.equal(stored.attempts, 2);
    assert.equal(stored.providerId, accepted.providerId);
    assert.equal(stored.payload, undefined);

    const failing = createDelivery({ clock: () => now, transport: async () => unavailable });
    const initial = await sendContactEmail({ contactId: "max-retries", details: contact }, { delivery: failing, env });
    for (const minutes of [1, 5, 20, 20]) {
      now = new Date(now.getTime() + minutes * 60_000);
      await failing.retryDue();
    }
    const terminal = await collection.findOne({ _id: initial.deliveryId });
    assert.equal(terminal.state, "failed");
    assert.equal(terminal.attempts, 4);
  });

  await t.test("concurrencia, reinicio y respuesta ambigua conservan clave y payload", async () => {
    let now = new Date();
    const providerRequests = [];
    let release, reportStarted;
    const started = new Promise(resolve => { reportStarted = resolve; });
    const transport = async (payload, key) => {
      providerRequests.push({ payload, key });
      if (providerRequests.length > 1) return accepted;
      reportStarted();
      return new Promise(resolve => { release = resolve; });
    };
    const options = { clock: () => now, transport };
    const originalProcess = createDelivery(options);
    const descriptor = { event: "order.status", entityId: "concurrent", occurrence: 4, role: "customer",
      recipient: "customer@example.test", payload: { from: env.NOTIFY_EMAIL_FROM, to: ["customer@example.test"], subject: "Prueba" } };
    const first = originalProcess.deliver(descriptor);
    await started;
    const duplicate = await originalProcess.deliver(descriptor);
    assert.equal(duplicate.state, "pending");
    assert.equal(providerRequests.length, 1);
    now = new Date(now.getTime() + 121_000);
    const restarted = createDelivery(options);
    const [retry] = await restarted.retryDue();
    assert.equal(retry.state, "accepted");
    release({ state: "failed", error: "email-timeout", retryable: true });
    assert.equal((await first).state, "accepted");
    assert.deepEqual(providerRequests[0], providerRequests[1]);
    assert.equal((await restarted.deliver(descriptor)).state, "accepted");
    const later = await restarted.deliver({ ...descriptor, occurrence: 5 });
    assert.notEqual(later.deliveryId, retry.deliveryId);
  });

  await t.test("un token de contraseña no se guarda ni se reintenta", async () => {
    let calls = 0;
    let now = new Date();
    const delivery = createDelivery({ clock: () => now, transport: async () => { calls++; return unavailable; } });
    const result = await delivery.deliver({
      event: "account.password_reset", entityId: "test-user", occurrence: "hashed-token",
      role: "customer", recipient: "recipient@example.test",
      payload: { from: env.NOTIFY_EMAIL_FROM, html: "synthetic-plaintext-token" },
      singleAttempt: true
    });
    assert.equal(result.state, "failed");
    const persisted = await collection.findOne({ _id: result.deliveryId });
    assert.equal(persisted.payload, undefined);
    assert.ok(!JSON.stringify(persisted).includes("synthetic-plaintext-token"));
    now = new Date(now.getTime() + 180_000);
    await delivery.retryDue();
    assert.equal(calls, 1);
  });

  await t.test("no reenvía después de la ventana segura ni tras fallo permanente", async () => {
    let now = new Date();
    let calls = 0;
    const delivery = createDelivery({ clock: () => now, transport: async () => { calls++; return unavailable; } });
    const descriptor = { event: "order.status", entityId: "old-timeout", occurrence: 1,
      role: "customer", recipient: "customer@example.test", payload: { from: env.NOTIFY_EMAIL_FROM } };
    const queued = await delivery.deliver(descriptor);
    now = new Date(now.getTime() + 24 * 60 * 60_000);
    await delivery.retryDue();
    const [record] = await delivery.findResults(descriptor.event, descriptor.entityId);
    assert.equal(record.state, "failed");
    assert.equal(record.warning, "email-retry-window-ended");
    assert.equal((await collection.findOne({ _id: queued.deliveryId })).lastError, "email-provider-500");
    assert.equal(calls, 1);
    const rejected = createDelivery({ clock: () => now, transport: async () => { calls++; return { state: "failed", error: "email-provider-422" }; } });
    assert.equal((await rejected.deliver({ ...descriptor, entityId: "invalid-address" })).state, "failed");
    now = new Date(now.getTime() + 120_000);
    assert.equal((await rejected.retryDue()).length, 0);
    assert.equal(calls, 2);
  });

  await t.test("respuesta de contacto: doble petición no duplica filas ni llamadas al proveedor", async (t) => {
    const priorFetch = globalThis.fetch;
    const restored = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    t.after(() => {
      globalThis.fetch = priorFetch;
      for (const [key, value] of Object.entries(restored)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    Object.assign(process.env, env);
    let requests = 0;
    globalThis.fetch = async (target, init) => {
      assert.equal(target, "https://api.resend.com/emails");
      assert.ok(init.headers["Idempotency-Key"]);
      requests++;
      return Response.json({ id: "fake-contact-message" });
    };
    const contactId = new ObjectId();
    const contacts = db.collection(process.env.MONGODB_CONTACTS_COLLECTION ?? "contacts");
    await contacts.insertOne({ _id: contactId, email: "customer@example.test", messages: [] });
    const invoke = async (contactId, reply = "Primera respuesta", key = "") => {
      let result;
      await replyContactForAdmin({
        params: { id: contactId }, body: { message: reply, sendEmail: true }, get: () => key
      }, {
        status(code) { result = { code }; return this; },
        json(body) { result.body = body; }
      });
      return result;
    };
    const [first, duplicate] = await Promise.all([invoke(String(contactId)), invoke(String(contactId).toUpperCase())]);
    assert.deepEqual([first.code, duplicate.code], [200, 200]);
    assert.equal(requests, 1);
    assert.equal((await contacts.findOne({ _id: contactId })).messages.length, 1);
    assert.equal((await invoke(String(contactId), "Segunda respuesta", "new-reply")).code, 200);
    assert.equal((await invoke(String(contactId), "Texto distinto", "new-reply")).code, 409);
    assert.equal(requests, 2);
  });

  await t.test("recuperación administrativa: replays no duplican correo ni aviso interno", async () => {
    let notifications = 0;

    const event = {
      _id: "recovery",
      orderId: "f02",
      mode: "paid",
      message: { orderId: "f02", status: "confirmado", customer: { email: "customer@example.test" } }
    };
    await db.collection("order_recovery_events").insertOne(event);
    const options = {
      notify: async () => { notifications++; },
      send: async () => assert.fail("La recuperación no envía correos")
    };
    await Promise.all([deliverOrderRecovery(event, options), deliverOrderRecovery(event, options)]);
    await deliverOrderRecovery(event, options);
    assert.equal(notifications, 1);
    assert.equal(await collection.countDocuments({ event: "order.recovery", entityId: event.orderId }), 0);
    assert.equal((await db.collection("order_recovery_events").findOne({ _id: event._id })).deliveryState, "processed");
  });
});
