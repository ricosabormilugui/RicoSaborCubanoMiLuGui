import "dotenv/config";
import { getConfiguredDbName, getDb, closeMongoConnection, runMongoTransaction } from "../src/lib/mongo.js";
import { couponEngineEnabled } from "../src/config/coupons.config.js";
import { planPrimer10, prepareCouponIndexes, stagePrimer10 } from "../src/migrations/f011-primer10.js";

const expected = new Map([
  ["coupons", ["_id_"]],
  ["coupon_lifecycle", ["_id_"]],
  ["coupon_redemptions", ["_id_", "coupon_redemption_usage", "coupon_redemption_first_order"]],
  ["coupon_assignments", ["_id_", "coupon_assignment_identity", "coupon_assignment_source"]],
  ["coupon_paid_history", ["_id_", "coupon_paid_identity"]]
]);

export async function inspectCouponStorage(db) {
  const available = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map(row => row.name));
  const result = {};
  for (const [name, required] of expected) {
    const actual = available.has(name) ? (await db.collection(name).indexes()).map(index => index.name) : [];
    result[name] = { exists: available.has(name), missingIndexes: required.filter(index => !actual.includes(index)) };
  }
  return result;
}

export async function diagnosePrimer10(db, session) {
  const orders = db.collection(process.env.MONGODB_ORDERS_COLLECTION ?? process.env.ORDERS_COLLECTION ?? "orders");
  const customers = db.collection(process.env.MONGODB_CUSTOMERS_COLLECTION ?? process.env.CUSTOMERS_COLLECTION ?? "customers");
  // MongoDB operations within a transaction must be sequential.
  const legacyOrders = await orders.find({
    $or: [{ couponCode: { $type: "string" } }, { "promotions.firstOrderDiscount.status": "used" }]
  }, { session }).toArray();
  const legacyCustomers = await customers.find({
    $or: [{ "firstOrderCoupon.status": "used" }, { "firstOrderDiscount.status": "used" }]
  }, { session }).toArray();
  const catalog = await db.collection("coupons").find({}, { session }).toArray();
  const redemptions = await db.collection("coupon_redemptions").find({ code: "PRIMER10" }, { session }).toArray();
  return planPrimer10({ orders: legacyOrders, customers: legacyCustomers, catalog, redemptions });
}

function counts(items, key) {
  return Object.fromEntries(Object.entries(Object.groupBy(items, key)).map(([label, rows]) => [label, rows.length]));
}

async function main(args) {
  const dryRun = args.length === 0 || (args.length === 1 && args[0] === "--dry-run");
  const apply = args.length === 3 && args[0] === "--apply" && args[1] === "--database";
  if (!dryRun && !apply) throw new Error("Uso: --dry-run o --apply --database NOMBRE");
  if (apply && (couponEngineEnabled() || args[2] !== getConfiguredDbName())) {
    throw new Error("Apaga el motor y confirma el nombre exacto de la base configurada.");
  }
  const db = await getDb();
  const plan = await diagnosePrimer10(db);
  if (apply && !plan.issues.length) {
    const lifecycle = await db.collection("coupon_lifecycle").findOne({ _id: "checkout" });
    if (lifecycle?.version > 0) throw new Error("La transición ya procesó tráfico. No vuelvas a inicializarla.");
    await prepareCouponIndexes(db, plan);
    await runMongoTransaction(async (session) => stagePrimer10(db, await diagnosePrimer10(db, session), session));
  }
  console.log(JSON.stringify({
    dryRun, redemptions: counts(plan.redemptions, row => row.state), issues: counts(plan.issues, issue => issue),
    storage: await inspectCouponStorage(db)
  }));
  if (plan.issues.length) process.exitCode = 1;
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  // Avoid printing credentials, identifiers or documents from driver errors.
  console.error(error.name === "Error" ? error.message : "MongoDB: " + error.name + " " + (error.code ?? ""));
  process.exitCode = 1;
} finally {
  await closeMongoConnection();
}
