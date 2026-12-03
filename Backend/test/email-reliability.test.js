import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { closeMongoConnection, getDb } from "../src/lib/mongo.js";
import { createEmailDeliveryService, sendResendEmail } from "../src/services/email-delivery.service.js";
import { sendContactEmail, sendOrderEmail, sendOrderStatusEmail } from "../src/services/email.service.js";
import { deliverOrderRecovery } from "../src/services/order-recovery.service.js";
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
  const child = spawn("mongod", ["--dbpath", directory, "--port", String(port), "--bind_ip", "127.0.0.1"], { stdio: "ignore" });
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
  assert.equal(new URL(process.env.MONGODB_URI).hostname, "127.0.0.1");
  assert.equal(db.databaseName, "mixsabor_email_test");
  const collection = db.collection("email_deliveries");
  const createDelivery = (options = {}) => createEmailDeliveryService({
    collectionProvider: async () => collection, env, transport: async () => accepted, ...options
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

  await t.test("recuperación administrativa: replays no duplican correo ni aviso interno", async () => {
    let notifications = 0;
    let sends = 0;
    const delivery = createDelivery({ transport: async () => { sends++; return accepted; } });
    const event = {
      _id: "recovery",
      orderId: "f02",
      mode: "paid",
      message: { orderId: "f02", status: "confirmado", customer: { email: "customer@example.test" } }
    };
    await db.collection("order_recovery_events").insertOne(event);
    const options = {
      notify: async () => { notifications++; },
      send: (order, message) => sendOrderStatusEmail(order, message, { delivery, env })
    };
    await Promise.all([deliverOrderRecovery(event, options), deliverOrderRecovery(event, options)]);
    await deliverOrderRecovery(event, options);
    assert.equal(notifications, 1);
    assert.equal(sends, 1);
    assert.equal((await db.collection("order_recovery_events").findOne({ _id: event._id })).email.state, "accepted");
  });
});
