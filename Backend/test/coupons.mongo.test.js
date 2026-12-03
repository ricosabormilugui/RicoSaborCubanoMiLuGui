import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { MongoClient, ObjectId } from "mongodb";
import { invalidatePaymentSettingsCache } from "../src/services/payment-settings.service.js";
import { buildCustomerOrderEmail } from "../src/services/order-email.templates.js";
import { createApp } from "../src/app.js";
import { signToken } from "../src/lib/auth.js";
import { closeMongoConnection, getDb, runMongoTransaction } from "../src/lib/mongo.js";
import { planPrimer10, prepareCouponIndexes, rollbackPrimer10Staging, stagePrimer10 } from "../src/migrations/f011-primer10.js";
import { lockCouponLifecycle } from "../src/repositories/coupons.repository.js";
import { confirmOrderPayment, expirePaymentReservation, updateOrderStatus } from "../src/repositories/orders.repository.js";
import { normalizeCouponDefinition, quoteManagedCoupon, reserveManagedCoupon, resolveCouponIdentity } from "../src/services/coupons.service.js";
import { deliverOrderRecovery, previewOrderRecovery, recoverOrder } from "../src/services/order-recovery.service.js";
import { instantInBusinessTimezone } from "../src/services/order-rules.service.js";
import { voidOrderAndReleaseInventory } from "../src/services/order-inventory.service.js";

test("motor de cupones en MongoDB desechable con transacciones", { skip: process.env.RUN_LOCAL_COUPON_MONGO !== "1", timeout: 45000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "mixsabor-f011-"));
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  const child = spawn("mongod", ["--dbpath", directory, "--port", String(port), "--bind_ip", "127.0.0.1", "--replSet", "couponTest", "--logpath", join(directory, "mongod.log")], { stdio: "ignore" });
  let spawnError;
  child.on("error", (error) => { spawnError = error; });
  const uri = `mongodb://127.0.0.1:${port}/?directConnection=true`;
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 300 });
  t.after(async () => {
    await closeMongoConnection();
    await client.close();
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, "exit");
      child.kill();
      await stopped;
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  const admin = client.db("admin");
  async function eventually(operation) {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (spawnError) throw spawnError;
      try {
        if (await operation()) return;
      } catch (error) {
        if (attempt === 59) throw error;
      }
      await delay(200);
    }
    assert.fail("MongoDB local no está listo");
  }
  try {
    await eventually(async () => {
      await client.connect();
      return (await admin.command({ ping: 1 })).ok;
    });
  } catch (error) {
    const log = await readFile(join(directory, "mongod.log"), "utf8").catch(() => "");
    throw new Error(log.split("\n").filter((line) => /"s":"[EF]"/.test(line)).slice(-4).join("\n") || error.message, { cause: error });
  }
  await admin.command({ replSetInitiate: { _id: "couponTest", members: [{ _id: 0, host: `127.0.0.1:${port}` }] } });
  await eventually(async () => (await admin.command({ hello: 1 })).isWritablePrimary);

  process.env.MONGODB_URI = uri;
  process.env.MONGODB_DB_NAME = "mixsabor_coupon_test";
  process.env.MONGODB_ORDERS_COLLECTION = "orders";
  process.env.MONGODB_CUSTOMERS_COLLECTION = "customers";
  process.env.COUPON_ENGINE_ENABLED = "true";

  const db = await getDb();
  const catalog = db.collection("coupons");
  const orders = db.collection("orders");
  const redemptions = db.collection("coupon_redemptions");
  const legacyPending = ["legacy-pay", "legacy-release"].map(orderId => ({
    orderId, couponCode: "PRIMER10", subtotal: 20, discountAmount: 2, status: "nuevo", paymentStatus: "pending",
    payment: { status: "pending" }, customer: { email: orderId + "@example.test" }
  }));
  await orders.insertMany(legacyPending);
  const plan = planPrimer10({ orders: legacyPending, customers: [] });
  await prepareCouponIndexes(db, plan);
  const stage = () => runMongoTransaction((session) => stagePrimer10(db, plan, session));
  await stage();
  await stage();
  await runMongoTransaction((session) => rollbackPrimer10Staging(db, session));
  assert.equal(await catalog.countDocuments(), 0);
  await stage();

  const runSetup = async (...args) => {
    const { stdout } = await promisify(execFile)(process.execPath, [
      fileURLToPath(new URL("../scripts/diagnose-primer10.js", import.meta.url)), ...args
    ], { env: { ...process.env, COUPON_ENGINE_ENABLED: "false" } });
    return stdout.split(/\r?\n/).filter(line => line.startsWith('{"dryRun"')).map(line => JSON.parse(line)).at(-1);
  };
  const diagnostics = await runSetup("--dry-run");
  assert.deepEqual(diagnostics.issues, {});
  assert.equal(diagnostics.redemptions.reserved, 2);
  assert.equal((await runSetup("--apply", "--database", "mixsabor_coupon_test")).dryRun, false);

  const add = async (code, limits) => {
    const coupon = normalizeCouponDefinition({ code, type: "percent", value: 1000, enabled: true, ...limits });
    await catalog.insertOne({ ...coupon, _id: coupon.code, archivedAt: null });
  };
  await add("ULTIMO", { maxUses: 1 });
  await add("OTRO", { firstOrderOnly: true });
  await add("PRIMERA", { eligibility: "first" });
  await assert.rejects(() => add(" uLtimo ", {}), { code: 11000 });
  const items = [{ baseProductId: "tarta", category: "tartas", unitPrice: 20, quantity: 1 }];
  const first = ["email:guest@example.test", "phone:600000001"];
  const second = ["email:otro@example.test", "phone:600000002"];
  const registered = await resolveCouponIdentity({ userId: "registered", email: "guest@example.test", phone: "600 000 001" });
  const reserve = (code, orderId, aliases, abort = false) => runMongoTransaction(async (session) => {
    await lockCouponLifecycle(session);
    const snapshot = await quoteManagedCoupon({ code, items, aliases, session });
    const order = {
      orderId, couponSnapshot: snapshot, status: "nuevo", paymentStatus: "pending",
      payment: { status: "pending" }, createdAt: new Date().toISOString(),
      customer: { email: aliases.find((alias) => alias.startsWith("email:")).slice(6) }
    };
    await orders.insertOne(order, { session });
    await reserveManagedCoupon(order, snapshot, aliases, session);
    if (abort) throw new Error("forced rollback");
    return orderId;
  });
  const cancel = (orderId) => voidOrderAndReleaseInventory(orderId, {
    reason: "admin_cancelled", collection: orders, runTransaction: runMongoTransaction,
    stockRestorer: async () => {}, customerCounterReverter: async () => {}
  });
  await quoteManagedCoupon({ code: "ULTIMO", items, aliases: first });
  assert.equal(await redemptions.countDocuments({ code: "ULTIMO" }), 0);
  await assert.rejects(reserve("ULTIMO", "aborted", first, true), /forced rollback/);
  assert.equal(await orders.countDocuments({ orderId: "aborted" }), 0);
  const contenders = await Promise.allSettled([reserve("ULTIMO", "a", first), reserve("ULTIMO", "b", second)]);
  assert.equal(contenders.filter((result) => result.status === "fulfilled").length, 1);
  const winner = contenders.find((result) => result.status === "fulfilled").value;
  await Promise.all([cancel(winner), cancel(winner)]);
  assert.equal((await redemptions.findOne({ _id: winner })).state, "released");
  await reserve("ULTIMO", "next", second);

  const firstOrders = await Promise.allSettled([reserve("PRIMERA", "first", first), reserve("OTRO", "other", registered)]);
  assert.equal(firstOrders.filter((result) => result.status === "fulfilled").length, 1);
  const firstOrderId = firstOrders.find((result) => result.status === "fulfilled").value;
  const payment = { status: "paid", confirmedAt: new Date().toISOString() };
  await confirmOrderPayment("legacy-pay", payment);
  await cancel("legacy-release");
  assert.equal((await redemptions.findOne({ _id: "legacy-pay" })).state, "consumed");
  assert.equal((await redemptions.findOne({ _id: "legacy-release" })).state, "released");
  assert.equal((await orders.findOne({ orderId: "legacy-pay" })).discountAmount, 2);
  const confirmation = await Promise.all([confirmOrderPayment(firstOrderId, payment), confirmOrderPayment(firstOrderId, payment)]);
  assert.equal(confirmation.filter(Boolean).length, 1);
  await cancel(firstOrderId);
  assert.equal((await redemptions.findOne({ _id: firstOrderId })).state, "consumed");
  await assert.rejects(reserve("OTRO", "repeat", registered), /primer pedido/);

  process.env.AUTH_TOKEN_SECRET = "local-synthetic-test-secret";
  process.env.PAYMENT_CASH_INSTRUCTIONS = "Pago de prueba";
  process.env.MONGODB_PRODUCTS_COLLECTION = "products";
  delete process.env.RESEND_API_KEY;

  const productId = new ObjectId();
  await db.collection("products").insertOne({ _id: productId, slug: "tarta-prueba", name: "Tarta", category: "tartas", price: 20 });
  const api = createApp().listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => api.close(resolve)));
  await once(api, "listening");
  const base = `http://127.0.0.1:${api.address().port}/api`;
  const post = (path, body, headers = {}) => fetch(base + path, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body)
  });
  assert.equal((await fetch(base + "/admin/coupons")).status, 401);
  assert.equal((await fetch(base + "/admin/coupons", {
    headers: { authorization: `Bearer ${signToken({ role: "customer", sub: "buyer" })}` }
  })).status, 403);
  const adminHeader = { authorization: `Bearer ${signToken({ role: "admin", sub: "admin" })}` };
  const coupon = { code: " fijo ", type: "fixed", value: 300, enabled: true, maxUsesPerCustomer: 1 };
  assert.equal((await post("/admin/coupons", coupon, adminHeader)).status, 201);
  assert.equal((await post("/admin/coupons", { ...coupon, code: "FIJO" }, adminHeader)).status, 409);
  const checkoutItems = [{ productId: String(productId), quantity: 2, unitPrice: 0.01 }];
  const quote = await post("/coupons/validate", { code: "FIJO", phone: "600000009", items: checkoutItems, shippingCost: 200 });
  assert.equal(quote.status, 200);
  const quoted = await quote.json();
  assert.equal(quoted.eligibleCents, 4000);
  assert.equal(quoted.subtotalCents, 4000);
  assert.equal(await redemptions.countDocuments({ code: "FIJO" }), 0);

  const deliveryDate = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const checkout = {
    customer: { fullName: "Prueba local", phone: "600000009" },
    items: checkoutItems, couponCode: "FIJO", discountAmount: 200,
    delivery: { type: "pickup", date: deliveryDate, slot: "12:00-14:00" }, paymentMethod: "cash"
  };
  const headers = { "idempotency-key": "integration_coupon_001" };
  const mismatchedQuote = await post("/orders", { ...checkout, couponQuote: { ...quoted, discountCents: 500 } }, headers);
  assert.equal(mismatchedQuote.status, 409);
  assert.equal((await mismatchedQuote.json()).code, "COUPON_QUOTE_CHANGED");
  assert.equal(await redemptions.countDocuments({ code: "FIJO" }), 0);
  await add("CADUCA", {});
  const expiring = await post("/coupons/validate", { code: "CADUCA", items: checkoutItems }).then(response => response.json());
  await catalog.updateOne({ _id: "CADUCA" }, { $set: { endsAt: "2000-01-01T00:00:00.000Z" } });
  const expiredDuringCheckout = await post("/orders", { ...checkout, couponCode: "CADUCA", couponQuote: expiring },
    { "idempotency-key": "integration_expiring_001" });
  assert.equal(expiredDuringCheckout.status, 400);
  assert.equal(await redemptions.countDocuments({ code: "CADUCA" }), 0);
  checkout.couponQuote = quoted;
  const placed = await post("/orders", checkout, headers);
  const placedBody = await placed.json();
  assert.ok(placed.status >= 200 && placed.status < 300, JSON.stringify(placedBody));
  assert.equal(placedBody.totals.total, 37);
  assert.equal(placedBody.coupon.snapshot.type, "fixed");
  assert.equal((await post("/orders", checkout, headers)).status, 200);
  assert.equal(await redemptions.countDocuments({ code: "FIJO" }), 1);
  assert.equal((await post("/orders", checkout, { "idempotency-key": "integration_coupon_002" })).status, 409);

  const authorized = (path, method = "GET", data) => fetch(base + path, {
    method, headers: { "content-type": "application/json", ...adminHeader }, body: data && JSON.stringify(data)
  });
  assert.equal((await fetch(base + "/admin/coupons/summary")).status, 401);
  assert.equal((await fetch(base + "/admin/coupons/FIJO/redemptions")).status, 401);
  assert.equal((await post("/admin/coupons", { ...coupon, code: "PRIMER10" }, adminHeader)).status, 409);
  assert.equal((await post("/admin/coupons", { ...coupon, code: "mal!" }, adminHeader)).status, 400);
  const updated = { ...coupon, value: 700, enabled: false, productIds: [String(productId)], categories: ["tartas"] };
  assert.equal((await authorized("/admin/coupons/FIJO", "PUT", updated)).status, 200);
  const filtered = await authorized("/admin/coupons?search=fi&status=disabled&type=fixed&validity=current").then((response) => response.json());
  assert.deepEqual(filtered.items.map((row) => row.code), ["FIJO"]);
  assert.deepEqual(filtered.items[0].productIds, [String(productId)]);
  assert.deepEqual(filtered.items[0].categories, ["tartas"]);
  assert.equal((await authorized("/admin/coupons/FIJO", "PUT", { ...updated, enabled: true })).status, 200);
  await confirmOrderPayment(placedBody.orderId, payment);
  const summary = await authorized("/admin/coupons/summary").then((response) => response.json());
  assert.ok(summary.consumed >= 1);
  assert.ok(summary.discountCents >= 300);
  const historical = await authorized("/admin/coupons/FIJO/redemptions").then((response) => response.json());
  assert.deepEqual(historical.usage, { reserved: 0, consumed: 1, released: 0, discountCents: 300 });
  assert.equal(historical.items[0].snapshot.value, 300);
  assert.equal(historical.items[0].aliases, undefined);

  await redemptions.insertMany(Array.from({ length: 31 }, (_, index) => ({
    _id: `synthetic-${String(index).padStart(2, "0")}`, code: "FIJO", state: "released", snapshot: historical.items[0].snapshot
  })));
  const pageOne = await authorized("/admin/coupons/FIJO/redemptions").then((response) => response.json());
  const pageTwo = await authorized("/admin/coupons/FIJO/redemptions?after=" + pageOne.nextCursor).then((response) => response.json());
  assert.equal(pageOne.items.length, 30);
  assert.equal(pageTwo.items.length, 2);
  assert.equal(pageOne.usage.released, 31);
  assert.equal(new Set([...pageOne.items, ...pageTwo.items].map((row) => row._id)).size, 32);

  const guest = { _id: new ObjectId(), email: "loyal@example.test", phone: "600000111" };
  await db.collection("customers").insertOne(guest);
  const userA = new ObjectId();
  await db.collection("users").insertOne({ _id: userA, email: guest.email, role: "customer" });
  const userAHeader = { authorization: `Bearer ${signToken({ role: "customer", sub: String(userA), email: guest.email })}` };
  const automatic = { code: "VOLVER5", type: "percent", value: 500, enabled: true, eligibility: "second",
    assignmentMode: "automatic", assignmentDays: 14, maxUsesPerCustomer: 1 };
  assert.equal((await post("/admin/coupons", automatic, adminHeader)).status, 201);
  const manual = { ...automatic, code: "EXCLUSIVO", eligibility: "specific", assignmentMode: "manual" };
  assert.equal((await post("/admin/coupons", manual, adminHeader)).status, 201);
  assert.equal((await post("/admin/coupons/EXCLUSIVO/assignments", { customerId: String(guest._id) })).status, 401);
  const assignManual = () => post("/admin/coupons/EXCLUSIVO/assignments", { customerId: String(guest._id) }, adminHeader).then(r => r.json());
  const assignments = await Promise.all([assignManual(), assignManual()]);
  assert.equal(assignments[0]._id, assignments[1]._id);
  assert.equal(assignments[0].claimToken, undefined);
  assert.equal(await db.collection("coupon_assignments").countDocuments({ code: "EXCLUSIVO" }), 1);
  assert.equal(await redemptions.countDocuments({ code: "EXCLUSIVO" }), 0);
  assert.equal((await authorized("/admin/coupons/EXCLUSIVO", "PUT", { ...manual, eligibility: "all", assignmentMode: "general", assignmentDays: null })).status, 409);
  const guestB = { _id: new ObjectId(), fullName: "Cliente B", email: "customer-b-f014@example.test", phone: "34600000841" };
  await db.collection("customers").insertOne(guestB);
  const userB = new ObjectId();
  await db.collection("users").insertOne({ _id: userB, email: guestB.email, role: "customer" });
  const userBHeader = { authorization: `Bearer ${signToken({ role: "customer", sub: String(userB), email: guestB.email })}` };
  const firstOnly = { ...manual, code: "PRIMERA14", eligibility: "first" };
  const returning = { ...manual, code: "RECURRENTE14", eligibility: "returning" };
  assert.equal((await post("/admin/coupons", firstOnly, adminHeader)).status, 201);
  assert.equal((await post("/admin/coupons", returning, adminHeader)).status, 201);
  await add("MANUALOFF14", { assignmentMode: "manual", enabled: false });
  const choicesA = await authorized("/admin/customers/" + guest._id + "/coupons/options").then(r => r.json());
  const choicesB = await authorized("/admin/customers/" + guestB._id + "/coupons/options").then(r => r.json());
  const reason = (choices, code) => choices.items.find(row => row.code === code).reason;
  assert.match(reason(choicesA, "EXCLUSIVO"), /ya tiene/);
  assert.equal(reason(choicesB, "EXCLUSIVO"), null);
  assert.equal(reason(choicesB, "PRIMERA14"), null);
  assert.match(reason(choicesB, "RECURRENTE14"), /historial/);
  assert.match(reason(choicesB, "MANUALOFF14"), /desactivado/);
  assert.equal((await post("/admin/coupons/RECURRENTE14/assignments", { customerId: String(guestB._id) }, adminHeader)).status, 409);
  const assignedB = await post("/admin/coupons/EXCLUSIVO/assignments", { customerId: String(guestB._id) }, adminHeader).then(r => r.json());
  assert.equal(assignedB.customerId, String(guestB._id));
  assert.notEqual(assignedB._id, assignments[0]._id);
  const readB = await authorized("/admin/customers/" + guestB._id + "/coupons").then(r => r.json());
  assert.deepEqual(readB.items.map(row => [row.code, row.status]), [["EXCLUSIVO", "available"]]);
  assert.equal(readB.items[0].claimToken, undefined);
  const placedB = await post("/orders", {
    ...checkout, couponCode: "EXCLUSIVO", couponQuote: { ...quoted, discountCents: 200 },
    customer: { fullName: guestB.fullName, email: guestB.email, phone: guestB.phone }
  }, { ...userBHeader, "idempotency-key": "integration_private_B01" });
  assert.equal(placedB.status, 201);
  await confirmOrderPayment((await placedB.json()).orderId, payment);
  const usedB = await authorized("/admin/customers/" + guestB._id + "/coupons").then(r => r.json());
  assert.equal(usedB.items[0].status, "used");

  const personal = { code: "EXCLUSIVO", items, aliases: [`email:${guest.email}`] };
  await assert.rejects(quoteManagedCoupon(personal), { status: 403 });
  await assert.rejects(quoteManagedCoupon({ ...personal, aliases: first, userId: String(userB) + "-wrong" }), { status: 403 });
  assert.equal((await quoteManagedCoupon({ ...personal, userId: String(userA) })).discountCents, 100);
  await add("VENCIDO", { endsAt: "2000-01-01T00:00:00.000Z" });
  await assert.rejects(quoteManagedCoupon({ code: "VENCIDO", items, aliases: first }), /no disponible/);
  const privateBody = { code: "EXCLUSIVO", email: guest.email, phone: guest.phone, items: checkoutItems };
  const missingClaim = await post("/coupons/validate", privateBody);
  assert.equal((await missingClaim.json()).code, "COUPON_ACCOUNT_REQUIRED");
  const privateQuote = await post("/coupons/validate", privateBody, userAHeader).then(r => r.json());
  assert.equal(privateQuote.discountCents, 200);
  assert.equal(privateQuote.assignmentId, undefined);
  const privateCheckout = { ...checkout, customer: { fullName: "Prueba", email: guest.email, phone: guest.phone },
    couponCode: "EXCLUSIVO", couponQuote: privateQuote };
  const privateHeaders = { ...userAHeader, "idempotency-key": "integration_private_001" };
  const privatePlaced = await post("/orders", privateCheckout, privateHeaders);
  assert.equal(privatePlaced.status, 201);
  const privateOrder = await privatePlaced.json();
  const storedPrivate = await orders.findOne({ orderId: privateOrder.orderId });
  const readAReserved = await authorized("/admin/customers/" + guest._id + "/coupons").then(r => r.json());
  assert.equal(readAReserved.items.find(row => row.code === "EXCLUSIVO").status, "reserved");
  assert.equal(storedPrivate.couponClaimToken, undefined);
  assert.equal(storedPrivate.couponQuote, undefined);
  assert.equal(storedPrivate.couponSnapshot.discountCents, 200);
  assert.equal((await post("/orders", privateCheckout, privateHeaders)).status, 200);
  await cancel(privateOrder.orderId);
  await db.collection("coupon_assignments").updateOne({ _id: assignments[0]._id }, { $set: { expiresAt: "2000-01-01T00:00:00.000Z" } });
  await assert.rejects(quoteManagedCoupon({ ...personal, userId: String(userA) }), { status: 403 });
  const visibility = await authorized("/admin/coupons/EXCLUSIVO/assignments").then(r => r.json());
  assert.equal(visibility.items[0].aliases, undefined);
  const readAExpired = await authorized("/admin/customers/" + guest._id + "/coupons").then(r => r.json());
  assert.equal(readAExpired.items.find(row => row.code === "EXCLUSIVO").status, "expired");

  const firstLoyal = {
    orderId: "loyal-first", customerId: String(guest._id), userId: "loyal-user", customer: guest,
    status: "nuevo", paymentStatus: "pending", payment: { status: "pending" }, inventoryReleasedAt: null
  };
  await orders.insertOne(firstLoyal);
  await add("SEGUNDA", { eligibility: "second" });
  await add("FIEL", { eligibility: "returning" });
  const loyalAliases = [`email:${guest.email}`, "user:loyal-user"];
  await assert.rejects(quoteManagedCoupon({ code: "SEGUNDA", items, aliases: loyalAliases }), /historial/);
  const transition = (id) => updateOrderStatus(id, "entregado", {}, {
    collectionProvider: async () => orders, prepare: async () => {}, notificationWriter: async () => {}
  });
  await orders.insertOne({ ...firstLoyal, _id: new ObjectId(), orderId: "loyal-cancelled", status: "nuevo" });
  await cancel("loyal-cancelled");
  await transition("loyal-cancelled");
  await transition("loyal-first");
  assert.equal(await db.collection("coupon_assignments").countDocuments({ code: "VOLVER5" }), 0);
  await confirmOrderPayment("loyal-first", payment);
  await transition("loyal-first");
  const autoRows = await db.collection("coupon_assignments").find({ code: "VOLVER5" }).toArray();
  assert.equal(autoRows.length, 1);
  const offer = { code: "VOLVER5", items, aliases: loyalAliases };
  assert.equal((await quoteManagedCoupon({ ...offer, userId: "loyal-user" })).discountCents, 100);
  await assert.rejects(quoteManagedCoupon({ ...offer, userId: "other-user" }), { status: 403 });
  await assert.rejects(quoteManagedCoupon(offer), { code: "COUPON_ACCOUNT_REQUIRED" });
  await reserve("SEGUNDA", "loyal-second", loyalAliases);
  await confirmOrderPayment("loyal-second", payment);
  await assert.rejects(quoteManagedCoupon({ code: "SEGUNDA", items, aliases: loyalAliases }), /historial/);
  assert.equal((await quoteManagedCoupon({ code: "FIEL", items, aliases: loyalAliases })).discountCents, 200);
  await cancel("loyal-first");
  assert.ok((await db.collection("coupon_assignments").findOne({ _id: autoRows[0]._id })).revokedAt);
  await assert.rejects(quoteManagedCoupon({ ...offer, userId: "loyal-user" }), { status: 403 });
  await assert.rejects(quoteManagedCoupon({ code: "PRIMER10", items, aliases: loyalAliases }), /finalizado/);
  assert.deepEqual(await fetch(base + "/newsletter/offer").then(r => r.json()), { engineEnabled: true, acceptsNew: true, legacyCoupon: false });
  assert.deepEqual(await fetch(base + "/coupons/capabilities").then(r => r.json()), { engineEnabled: true, acceptsNew: true });

  process.env.COUPON_ACCEPT_NEW = "false";
  await assert.rejects(quoteManagedCoupon({ code: "FIEL", items, aliases: loyalAliases }), { code: "COUPON_PAUSED" });
  assert.equal((await post("/orders", checkout, headers)).status, 200);
  assert.deepEqual(await fetch(base + "/newsletter/offer").then(r => r.json()), { engineEnabled: true, acceptsNew: false, legacyCoupon: false });
  assert.deepEqual(await fetch(base + "/coupons/capabilities").then(r => r.json()), { engineEnabled: true, acceptsNew: false });
  delete process.env.COUPON_ACCEPT_NEW;
  process.env.COUPON_ENGINE_ENABLED = "false";
  assert.deepEqual(await fetch(base + "/newsletter/offer").then(r => r.json()), { engineEnabled: false, acceptsNew: false, legacyCoupon: false });
  assert.deepEqual(await fetch(base + "/coupons/capabilities").then(r => r.json()), { engineEnabled: false, acceptsNew: false });
  const historicalCoupon = await authorized("/admin/coupons/PRIMER10/redemptions").then(r => r.json());
  assert.equal(historicalCoupon.usage.consumed, 1);
  assert.equal(historicalCoupon.usage.discountCents, 200);
  const oldPromotion = await post("/orders", { ...checkout, couponCode: "PRIMER10" }, { "idempotency-key": "retired_offer_test_01" });
  assert.equal(oldPromotion.status, 400);
  assert.match((await oldPromotion.json()).message, /finalizado/);
  const closedQuote = await post("/coupons/validate", { code: "FIJO", items: checkoutItems });
  assert.equal((await closedQuote.json()).code, "COUPON_ENGINE_DISABLED");
  const subscribed = await post("/newsletter", { email: "subscription-f014@example.test", consent: true });
  assert.equal((await subscribed.json()).discount, undefined);
  const justSubscribed = await db.collection("customers").findOne({ email: "subscription-f014@example.test" });
  assert.equal(justSubscribed.firstOrderDiscount, undefined);
  assert.equal((await authorized("/admin/coupons/PRIMER10", "PUT", { ...updated, code: "PRIMER10" })).status, 409);
  assert.equal((await authorized("/admin/coupons/PRIMER10", "DELETE")).status, 409);
  assert.equal((await authorized("/admin/coupons/FIJO", "DELETE")).status, 204);
  assert.equal((await authorized("/admin/coupons/FIJO", "PUT", updated)).status, 404);
  assert.deepEqual((await authorized("/admin/coupons?status=archived").then((response) => response.json())).items.map((row) => row.code), ["FIJO", "PRIMER10"]);



  await t.test("F03: suplemento validado, cupones y conservación histórica", async () => {
    assert.equal(new URL(uri).hostname, "127.0.0.1");
    assert.equal(db.databaseName, "mixsabor_coupon_test");
    assert.equal((await admin.command({ hello: 1 })).setName, "couponTest");
    process.env.COUPON_ENGINE_ENABLED = "true";
    const products = db.collection("products");
    const cakeId = new ObjectId();
    const cake = {
      _id: cakeId, slug: "f03-tarta", name: "Tarta F03", category: "tartas", published: true,
      available: true, trackStock: true, stock: 30, price: 20,
      customizationOptions: {
        sizes: [{ id: "s", name: "Pequeña" }, { id: "m", name: "Mediana", priceModifier: 4 }],
        fillings: [{ id: "crema", name: "Crema" }, { id: "cacao", name: "Cacao" }, { id: "fruta", name: "Fruta" }],
        groupSettings: { sizes: { required: true }, fillings: { required: true } }
      }
    };
    await products.insertOne(cake);
    await db.collection("payment_settings").updateOne({ _id: "payment" }, { $set: { bizum: { enabled: true, phone: "600000001" } } }, { upsert: true });
    invalidatePaymentSettingsCache();
    const selection = (groupKey, optionId, priceModifier) => ({ groupKey, optionId, priceModifier });
    const primary = selection("fillings", "crema");
    const line = (size = "s", filling = "crema", modifier = 2.35, unitPrice = 22.35) => ({
      productId: String(cakeId), quantity: 3, unitPrice,
      customization: [selection("sizes", size), primary, selection("extraFilling", filling, modifier)]
    });
    const item = line();
    const basePayload = {
      customer: { fullName: "Prueba F03", phone: "600000031" },
      delivery: { type: "pickup", date: deliveryDate, slot: "12:00-14:00" }, paymentMethod: "bizum"
    };
    const create = (items, suffix, other = {}) => post("/orders", { ...basePayload, items, ...other }, {
      "idempotency-key": "f03_integration_" + suffix
    });
    const archived = await create([item], "disabled");
    const disabled = await archived.json();
    assert.equal(disabled.code, "EXTRA_FILLING_UNAVAILABLE", JSON.stringify(disabled));
    const enable = (extraFilling) => authorized("/admin/products/" + cakeId, "PUT", {
      customizationOptions: { ...cake.customizationOptions, extraFilling }
    });
    assert.equal((await enable({ fillingIds: ["crema"], pricesBySize: { s: 235 } })).status, 400);
    assert.equal((await enable({ fillingIds: ["no-existe"], priceCents: 235 })).status, 400);
    assert.equal((await enable({ fillingIds: ["crema", "cacao"], priceCents: 235 })).status, 200);
    await add("F03FIJO", { type: "fixed", value: 500 });
    await add("F03PORCENTAJE", { type: "percent", value: 1000 });
    const getQuote = (code, items) => post("/coupons/validate", { code, items, phone: basePayload.customer.phone }).then(response => response.json());
    const fixed = await getQuote("F03FIJO", [line("m", "cacao", 2.35, 26.35)]);
    assert.equal(fixed.eligibleCents, 7905);
    assert.equal(fixed.discountCents, 500);
    assert.equal((await enable({ fillingIds: ["crema", "cacao"], pricesBySize: { s: 235, m: 410 } })).status, 200);
    const badFilling = await create([line("m", "fruta", 4.1, 28.1)], "badfilling");
    assert.equal((await badFilling.json()).code, "EXTRA_FILLING_UNAVAILABLE");
    const manipulated = await create([line("m", "cacao", 0.01, 28.1)], "badprice");
    assert.equal((await manipulated.json()).code, "EXTRA_FILLING_PRICE_CHANGED");
    const stale = await create([line("m", "cacao", 2.35, 26.35)], "stale");
    assert.equal((await stale.json()).code, "EXTRA_FILLING_PRICE_CHANGED");

    const items = [item, line("s", "cacao"), line("m", "cacao", 4.1, 28.1)];
    const percent = await getQuote("F03PORCENTAJE", items);
    assert.equal(percent.eligibleCents, 21840);
    assert.equal(percent.discountCents, 2184);
    const couponFields = { couponCode: "F03PORCENTAJE", couponQuote: percent };
    const response = await create(items, "placed", couponFields);
    const placed = await response.json();
    assert.equal(response.status, 201, JSON.stringify(placed));
    assert.equal(placed.extraFillings.length, 3);
    const stored = await orders.findOne({ orderId: placed.orderId });
    assert.equal(new Set(stored.items.map(entry => entry.productId)).size, 3);
    assert.equal(stored.items[0].customization.find(option => option.groupKey === "extraFilling").totalPriceModifier, 7.05);
    assert.equal(stored.items[2].unitPrice, 28.1);
    assert.match(buildCustomerOrderEmail(stored).text, /Relleno extra: Cacao/);
    const replay = await create(items, "placed", couponFields);
    assert.equal(replay.status, 200);
    assert.deepEqual((await replay.json()).extraFillings, placed.extraFillings);

    const expiry = new Date(Date.parse(stored.paymentExpiresAt) + 60_000);
    await expirePaymentReservation(stored.orderId, { now: expiry });
    const cancelled = await orders.findOne({ orderId: placed.orderId });
    assert.equal(cancelled.status, "cancelado");
    assert.equal((await enable(null)).status, 200);
    const recovered = await recoverOrder(stored.orderId, {
      mode: "paid", epoch: cancelled.inventoryReleasedAt, reason: "Pago original verificado",
      reference: "F03-RECOVERY", paymentVerified: true, alreadyDelivered: true
    }, { key: "f03-integration-recovery", actor: "admin:test", now: expiry });
    assert.ok(recovered.event);
    const historical = await orders.findOne({ orderId: stored.orderId });
    assert.deepEqual(historical.items, stored.items);
    assert.equal(historical.total, stored.total);
    assert.equal(historical.deliveryDate, stored.deliveryDate);
    assert.equal(historical.couponSnapshot.discountCents, 2184);
  });

  await t.test("F02: recuperación y auditoría con el motor activo y desactivado", async () => {
    await db.collection("payment_settings").updateOne({ _id: "payment" }, { $set: { bizum: { enabled: true, phone: "600000001" } } }, { upsert: true });
    const products = db.collection("products");
    const customerId = new ObjectId();
    await db.collection("customers").insertOne({ _id: customerId, email: "recovery@example.test", orderCount: 0, orderIds: [], totalSpent: 0 });
    const recoveryProduct = new ObjectId();
    await products.insertOne({
      _id: recoveryProduct, slug: "f02-tarta", name: "Tarta F02", category: "tartas", published: true, available: true, trackStock: true, stock: 30, price: 99
    });
    const now = new Date();
    const at = now.toISOString();
    const future = new Date(now.getTime() + 7 * 86400000).toISOString().slice(0, 10);
    const previous = new Date(now.getTime() - 3 * 86400000).toISOString();
    const past = previous.slice(0, 10);
    const createExpired = async (orderId, fields = {}) => {
      const row = {
        orderId, accountMode: "registered", userId: "recovery-user", customerId: String(customerId),
        status: "cancelado", paymentStatus: "cancelled", paymentMethod: "bizum", payment: { method: "bizum", status: "cancelled" },
        customer: { fullName: "Prueba", email: "recovery@example.test" }, customerEmailNormalized: "recovery@example.test",
        items: [{ productId: String(recoveryProduct), quantity: 2, unitPrice: 20 }],
        deliveryType: "pickup", deliveryDate: future, deliverySlot: "12:00-14:00",
        delivery: { type: "pickup", date: future, slot: "12:00-14:00", address: "Dirección original" },
        paymentExpiresAt: previous, paymentExpiredAt: at, inventoryReleasedAt: at,
        cancellationReason: "payment_expired", inventoryReleaseReason: "payment_expired",
        subtotal: 40, shippingCost: 0, discountAmount: 0, total: 40,
        statusHistory: [{ status: "cancelado", at, note: "pago no recibido dentro del plazo" }],
        ...fields
      };
      await orders.insertOne(row);
      return row;
    };
    const byId = (id) => orders.findOne({ orderId: id });
    const productStock = async () => (await products.findOne({ _id: recoveryProduct })).stock;
    const runRecovery = (id, fields = {}, sequence = 1, moment = now) => recoverOrder(id, {
      mode: "paid", epoch: at, reason: "Validado por administración", reference: id + "-PAY",
      paymentVerified: true, ...fields
    }, { key: `recovery-${id}-${sequence}-key`, actor: "admin:test", now: moment });
    const shape = ["items", "subtotal", "shippingCost", "discountAmount", "total"];
    await createExpired("f02-manual", { cancellationReason: "admin_cancelled" });
    await createExpired("f02-ambiguous", { cancellationReason: null, updatedBy: "admin" });
    await createExpired("f02-historical", { cancellationReason: null, updatedBy: "scheduler" });
    assert.equal((await previewOrderRecovery("f02-manual", now)).eligible, false);
    assert.equal((await previewOrderRecovery("f02-ambiguous", now)).eligible, false);
    assert.equal((await previewOrderRecovery("f02-historical", now)).evidence, "historical");
    assert.equal((await fetch(base + "/admin/orders/f02-historical/recovery")).status, 401);
    assert.equal((await fetch(base + "/admin/orders/f02-historical/recovery", {
      headers: { authorization: `Bearer ${signToken({ role: "customer", sub: "buyer" })}` }
    })).status, 403);
    assert.equal((await authorized("/admin/orders/f02-historical/recovery")).status, 200);
    await assert.rejects(runRecovery("f02-manual"), { code: "RECOVERY_STALE" });
    await assert.rejects(runRecovery("f02-ambiguous"), { code: "RECOVERY_STALE" });

    const historic = new Date(now.getTime() - 150 * 86400000).toISOString();
    await createExpired("f02-past", {
      deliveryDate: historic.slice(0, 10), preparationNoticeHours: 72,
      paymentExpiresAt: new Date(Date.parse(historic) - 3600000).toISOString(),
      paymentExpiredAt: historic, inventoryReleasedAt: historic
    });
    await assert.rejects(runRecovery("f02-past", { mode: "pending", epoch: historic }), /franja original ya comenzó/);
    await assert.rejects(runRecovery("f02-past", { epoch: historic, date: future }), { code: "RECOVERY_DELIVERY_IMMUTABLE" });
    const historicalRecovery = await runRecovery("f02-past", { epoch: historic });
    assert.equal(historicalRecovery.event.next.status, "confirmado");
    assert.equal((await byId("f02-past")).deliveryDate, historic.slice(0, 10));
    assert.equal((await byId("f02-past")).total, 40);
    await createExpired("f02-slot-started");
    const slotStarted = instantInBusinessTimezone(future, 12, 5);
    await assert.rejects(runRecovery("f02-slot-started", { mode: "pending" }, 1, slotStarted), /franja original ya comenzó/);
    assert.equal((await runRecovery("f02-slot-started", {}, 2, slotStarted)).event.next.status, "confirmado");
    const early = new Date(now.getTime() + 86400000).toISOString().slice(0, 10);
    const original = await createExpired("f02-paid", { deliveryDate: early, preparationNoticeHours: 72 });
    await assert.rejects(runRecovery(original.orderId, { slot: "14:00-16:00" }), { code: "RECOVERY_DELIVERY_IMMUTABLE" });
    const startingStock = await productStock();
    const paidResults = await Promise.all([runRecovery(original.orderId), runRecovery(original.orderId)]);
    assert.deepEqual(paidResults.map(r => r.replayed).sort(), [false, true]);
    assert.equal(await productStock(), startingStock - 2);
    const paid = await byId(original.orderId);
    assert.equal(paid.status, "confirmado");
    assert.equal(paid.paymentStatus, "paid");
    assert.equal(paid.deliveryDate, early);
    assert.deepEqual(paid.delivery, original.delivery);
    assert.equal(paid.delivery.address, original.delivery.address);
    for (const field of shape) assert.deepEqual(paid[field], original[field]);
    assert.equal((await db.collection("customers").findOne({ _id: customerId })).orderCount, 3);
    let notifications = 0;
    let sent = 0;
    const fakeDelivery = { notify: async () => { notifications++; }, send: async () => { sent++; } };
    await Promise.all(paidResults.map(result => deliverOrderRecovery(result.event, fakeDelivery)));
    assert.equal(notifications, 1);
    assert.equal(sent, 1);
    await assert.rejects(runRecovery(original.orderId, { reason: "otro motivo" }), { code: "RECOVERY_IDEMPOTENCY_CONFLICT" });

    await createExpired("f02-duplicate-ref");
    await assert.rejects(runRecovery("f02-duplicate-ref", { reference: "f02-paid-PAY" }), { code: "RECOVERY_PAYMENT_DUPLICATE" });
    await createExpired("f02-pending");
    const pending = await runRecovery("f02-pending", { mode: "pending" });
    assert.equal(pending.event.next.status, "nuevo");
    const expires = new Date(pending.event.next.paymentExpiresAt);
    assert.ok(expires > now);
    const isLate = new Date(expires.getTime() + 1000);
    const [notPaid, reexpired] = await Promise.all([
      confirmOrderPayment("f02-pending", payment, {}, { now: isLate }),
      expirePaymentReservation("f02-pending", { now: isLate })
    ]);
    assert.equal(notPaid, null);
    assert.equal(reexpired.cancellationReason, "payment_expired");
    await assert.rejects(runRecovery("f02-pending", { mode: "pending" }, 2, isLate), { code: "RECOVERY_STALE" });
    await runRecovery("f02-pending", { mode: "pending", epoch: reexpired.inventoryReleasedAt }, 3, isLate);
    assert.equal((await byId("f02-pending")).status, "nuevo");

    await createExpired("f02-blocked");
    await products.updateOne({ _id: recoveryProduct }, { $set: { stock: 0, available: false } });
    await assert.rejects(runRecovery("f02-blocked", { mode: "pending" }), /disponibilidad/);
    const incident = await runRecovery("f02-blocked", { mode: "incident" }, 2);
    assert.ok(incident.event.blockingReasons.length);
    assert.equal((await byId("f02-blocked")).status, "cancelado");
    assert.equal((await byId("f02-blocked")).paymentStatus, "cancelled");
    assert.equal(await productStock(), 0);
    await createExpired("f02-delivered", { deliveryDate: past });
    const statsBeforeDelivery = (await db.collection("customers").findOne({ _id: customerId })).orderCount;
    const delivered = await Promise.all([
      runRecovery("f02-delivered", { alreadyDelivered: true }), runRecovery("f02-delivered", { alreadyDelivered: true })
    ]);
    assert.deepEqual(delivered.map(r => r.replayed).sort(), [false, true]);
    const deliveryRecord = await byId("f02-delivered");
    assert.equal(deliveryRecord.status, "entregado");
    assert.equal(deliveryRecord.paymentStatus, "paid");
    assert.equal(deliveryRecord.deliveryDate, past);
    assert.equal(await productStock(), 0);
    assert.equal((await db.collection("customers").findOne({ _id: customerId })).orderCount, statsBeforeDelivery + 1);
    assert.match(delivered[0].event.inventory.discrepancy, /disponibilidad/);
    assert.equal(delivered[0].event.inventory.action, "no_adjustment");
    assert.deepEqual(await deliverOrderRecovery(delivered[0].event, fakeDelivery), { deliveryState: "not_required" });
    assert.equal(notifications, 1);
    assert.equal(sent, 1);

    await createExpired("f02-paid-shortage", { deliveryDate: past });
    const stockless = await runRecovery("f02-paid-shortage");
    assert.equal(stockless.event.next.status, "confirmado");
    assert.match(stockless.event.inventory.discrepancy, /disponibilidad/);
    await cancel("f02-paid-shortage");
    assert.equal(await productStock(), 0);
    await products.updateOne({ _id: recoveryProduct }, { $set: { stock: 20, available: true } });
    await runRecovery("f02-blocked", {}, 3); // Reuse the reference recorded on this order.
    assert.equal(await productStock(), 18);

    const makeGeneral = async (id, code, options = {}) => {
      await add(code, options);
      const snapshot = { code, type: "percent", value: 1000, discountCents: 400, eligibleCents: 4000, eligibility: "all" };
      await createExpired(id, { couponSnapshot: snapshot, couponCode: code, discountAmount: 4, total: 36 });
      await redemptions.insertOne({ _id: id, code, snapshot, state: "released", aliases: [`customer:${customerId}`] });
    };
    await makeGeneral("f02-valid-coupon", "F02VALID");
    await runRecovery("f02-valid-coupon", { mode: "pending" });
    assert.equal((await redemptions.findOne({ _id: "f02-valid-coupon" })).state, "reserved");
    await confirmOrderPayment("f02-valid-coupon", payment);
    assert.equal((await redemptions.findOne({ _id: "f02-valid-coupon" })).state, "consumed");

    await makeGeneral("f02-expired-coupon", "F02VIEJO", { endsAt: "2000-01-01T00:00:00.000Z" });
    const stockBeforeCoupon = await productStock();
    await assert.rejects(runRecovery("f02-expired-coupon", { mode: "pending" }), /disponible/);
    await orders.updateOne({ orderId: "f02-expired-coupon" }, { $set: { deliveryDate: past } });
    await assert.rejects(runRecovery("f02-expired-coupon"), /disponible/);
    assert.equal(await productStock(), stockBeforeCoupon);
    const exception = await runRecovery("f02-expired-coupon", { allowCouponException: true }, 2);
    assert.equal(exception.event.couponException.code, "F02VIEJO");
    assert.equal((await redemptions.findOne({ _id: "f02-expired-coupon" })).state, "consumed");
    assert.equal((await byId("f02-expired-coupon")).total, 36);

    await makeGeneral("f02-exhausted", "F02MAX", { maxUses: 1 });
    await redemptions.insertOne({ _id: "f02-original-user", code: "F02MAX", state: "consumed", aliases: ["email:another@example.test"] });
    await assert.rejects(runRecovery("f02-exhausted", { mode: "pending" }), /límite global/);
    await runRecovery("f02-exhausted", { allowCouponException: true }, 2);
    assert.equal((await redemptions.findOne({ _id: "f02-original-user" })).state, "consumed");

    await makeGeneral("f02-rollback", "F02ROLLBACK");
    const brokenCustomer = new ObjectId();
    await db.collection("customers").insertOne({ _id: brokenCustomer, orderIds: "invalid legacy data" });
    await orders.updateOne({ orderId: "f02-rollback" }, { $set: { customerId: String(brokenCustomer) } });
    await redemptions.updateOne({ _id: "f02-rollback" }, { $set: { aliases: [`customer:${brokenCustomer}`] } });
    const rollbackStock = await productStock();
    await assert.rejects(runRecovery("f02-rollback"), /addToSet/);
    assert.equal(await productStock(), rollbackStock);
    assert.equal((await byId("f02-rollback")).status, "cancelado");
    assert.equal((await redemptions.findOne({ _id: "f02-rollback" })).state, "released");
    assert.equal(await db.collection("order_recovery_payment_refs").countDocuments({ orderId: "f02-rollback" }), 0);

    await makeGeneral("f02-private", "F02PRIVATE", { assignmentMode: "manual", eligibility: "specific", maxUsesPerCustomer: 1 });
    const assignmentId = "F02PRIVATE:" + customerId;
    await orders.updateOne({ orderId: "f02-private" }, { $set: { "couponSnapshot.assignmentId": assignmentId } });
    await redemptions.updateOne({ _id: "f02-private" }, { $set: { "snapshot.assignmentId": assignmentId } });
    await db.collection("coupon_assignments").insertOne({ _id: assignmentId, code: "F02PRIVATE", aliases: [`customer:${customerId}`], expiresAt: future + "T23:59:00Z" });
    await runRecovery("f02-private", { mode: "pending" });
    assert.equal((await redemptions.findOne({ _id: "f02-private" })).snapshot.assignmentId, assignmentId);

    process.env.COUPON_ENGINE_ENABLED = "false";
    const oldBuyer = new ObjectId();
    await db.collection("customers").insertOne({
      _id: oldBuyer, email: "legacy-f02@example.test", orderCount: 1, totalSpent: 40, orderIds: ["another-order"],
      firstOrderCoupon: { status: "used", orderId: "another-order" }
    });
    await createExpired("f02-primer10", {
      userId: null, customerId: String(oldBuyer), customerEmailNormalized: "legacy-f02@example.test",
      customer: { email: "legacy-f02@example.test" }, couponCode: "PRIMER10", discountAmount: 4, total: 36
    });
    await assert.rejects(runRecovery("f02-primer10", { mode: "pending" }), /ya utilizó/);
    await runRecovery("f02-primer10", { allowCouponException: true }, 2);
    assert.equal((await byId("f02-primer10")).total, 36);
    assert.equal((await db.collection("customers").findOne({ _id: oldBuyer })).firstOrderCoupon.orderId, "another-order");
  });
});
