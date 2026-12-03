import { normalizeCoupon, normalizeCouponDefinition } from "../services/coupons.service.js";

export const migration = "f011-primer10";
export const primer10 = {
  ...normalizeCouponDefinition({ code: "PRIMER10", type: "percent", value: 1000, enabled: false, firstOrderOnly: true, maxUsesPerCustomer: 1 }),
  _id: "PRIMER10", migration
};

function aliasSet({ userId, customerId, email, phone }) {
  return [
    userId && `user:${userId}`,
    customerId && `customer:${customerId}`,
    email && `email:${String(email).trim().toLowerCase()}`,
    phone && `phone:${String(phone).replace(/\D/g, "")}`
  ].filter(Boolean);
}

export function planPrimer10({ orders, customers, catalog = [], redemptions = [] }) {
  const issues = [];
  const rows = new Map();
  const normalized = new Set();
  for (const coupon of catalog) {
    const code = normalizeCoupon(coupon.code ?? coupon._id);
    if (!code || normalized.has(code) || coupon._id !== code) issues.push("catalog-code-conflict");
    if (code === "PRIMER10" && coupon.migration !== migration) issues.push("primer10-catalog-conflict");
    normalized.add(code);
  }

  for (const order of orders) {
    if (order.couponSnapshot || !(normalizeCoupon(order.couponCode) === "PRIMER10" ||
      (normalizeCoupon(order.promotions?.firstOrderDiscount?.code) === "PRIMER10" && order.promotions?.firstOrderDiscount?.status === "used"))) continue;
    if (!order.orderId || rows.has(order.orderId)) {
      issues.push("missing-or-duplicate-order-id");
      continue;
    }
    const aliases = aliasSet({
      userId: order.userId, customerId: order.customerId,
      email: order.customerEmailNormalized ?? order.customer?.email, phone: order.customer?.phone
    });
    const paid = [order.paymentStatus, order.payment?.status].includes("paid") || Boolean(order.paymentConfirmedAt ?? order.payment?.confirmedAt);
    const released = Boolean(order.inventoryReleasedAt);
    const voided = ["cancelado", "anulado"].includes(order.status);
    if (!aliases.length || (voided && !paid && !released)) issues.push("ambiguous-primer10-order");
    const discountCents = Math.round(Number(order.discountAmount ?? order.promotions?.firstOrderDiscount?.discountAmount) * 100);
    const eligibleCents = Math.round(Number(order.subtotal) * 100);
    if (!Number.isSafeInteger(discountCents) || !Number.isSafeInteger(eligibleCents) || discountCents < 0 || discountCents > eligibleCents) {
      issues.push("missing-or-invalid-primer10-amount");
    }
    rows.set(order.orderId, {
      _id: order.orderId, code: "PRIMER10", aliases, migration,
      state: paid ? "consumed" : released ? "released" : "reserved",
      snapshot: { code: "PRIMER10", type: "percent", value: 1000, discountCents, eligibleCents, firstOrderOnly: true },
      ...(order.couponRecoveryException ? { recoveryException: order.couponRecoveryException } : {}),
      createdAt: order.createdAt ?? null
    });
  }

  for (const customer of customers) {
    const markers = [customer.firstOrderCoupon, customer.firstOrderDiscount].filter((entry) => entry?.status === "used");
    for (const marker of markers) {
      const row = rows.get(marker.orderId);
      if (!row || row.state === "released" || (row.aliases.some((alias) => alias.startsWith("customer:")) && !row.aliases.includes(`customer:${customer._id}`))) {
        issues.push("unreconciled-customer-marker");
        continue;
      }
      row.aliases = [...new Set([...row.aliases, ...aliasSet({
        customerId: customer._id, email: customer.email, phone: customer.phone
      })])];
    }
  }

  const activeAliases = new Set();
  for (const row of rows.values()) {
    if (row.state === "released" || row.recoveryException) continue;
    if (row.aliases.some((alias) => activeAliases.has(alias))) issues.push("multiple-active-primer10-redemptions");
    row.aliases.forEach((alias) => activeAliases.add(alias));
  }
  for (const existing of redemptions) {
    const planned = rows.get(existing._id);
    if (!planned && existing.migration === migration) issues.push("orphaned-staged-redemption");
    if (planned && (existing.migration !== migration || existing.code !== planned.code ||
      existing.state !== planned.state || existing.snapshot?.discountCents !== planned.snapshot.discountCents ||
      existing.snapshot?.eligibleCents !== planned.snapshot.eligibleCents ||
      [...existing.aliases].sort().join("|") !== [...planned.aliases].sort().join("|"))) issues.push("redemption-conflict");
  }
  return { issues, redemptions: [...rows.values()] };
}

export async function stagePrimer10(db, plan, session) {
  if (!session?.inTransaction() || plan.issues.length) throw new Error("Primer10 requires a clean plan and an active transaction");
  const coupons = db.collection("coupons");
  const redemptions = db.collection("coupon_redemptions");
  const lifecycle = db.collection("coupon_lifecycle");

  const lifecycleState = await lifecycle.findOne({ _id: "checkout" }, { session });
  if (lifecycleState && lifecycleState.version !== 0) throw new Error("Cannot stage after checkout activity");
  const legacy = await coupons.findOne({ _id: "PRIMER10", migration }, { session });
  if (legacy || plan.redemptions.length) {
    const { enabled, ...insertFields } = primer10;
    await coupons.updateOne({ _id: "PRIMER10", migration }, {
      $setOnInsert: insertFields,
      $set: { enabled, archivedAt: legacy?.archivedAt ?? new Date().toISOString() }
    }, { upsert: true, session });
  }
  for (const row of plan.redemptions) {
    await redemptions.updateOne({
      _id: row._id, migration, code: row.code, state: row.state, aliases: row.aliases,
      "snapshot.discountCents": row.snapshot.discountCents, "snapshot.eligibleCents": row.snapshot.eligibleCents
    }, { $setOnInsert: row }, { upsert: true, session });
  }
  await lifecycle.updateOne({ _id: "checkout", migration }, { $setOnInsert: { version: 0 } }, { upsert: true, session });
}

export async function rollbackPrimer10Staging(db, session) {
  if (!session?.inTransaction()) throw new Error("Primer10 rollback requires an active transaction");
  const lifecycle = db.collection("coupon_lifecycle");
  const result = await lifecycle.deleteOne({ _id: "checkout", migration, version: 0 }, { session });
  if (!result.deletedCount) throw new Error("Primer10 staging is absent or has already processed requests");
  await db.collection("coupon_redemptions").deleteMany({ migration }, { session });
  await db.collection("coupons").deleteOne({ _id: "PRIMER10", migration }, { session });
}

export async function prepareCouponIndexes(db, plan) {
  if (plan.issues.length) throw new Error("Resolve coupon reconciliation issues before provisioning indexes");
  await db.collection("coupon_redemptions").createIndexes([
    { key: { code: 1, state: 1, aliases: 1 }, name: "coupon_redemption_usage" },
    { key: { aliases: 1, state: 1 }, name: "coupon_redemption_first_order" }
  ]);
  await db.collection("coupon_assignments").createIndexes([
    { key: { code: 1, aliases: 1 }, name: "coupon_assignment_identity" },
    { key: { sourceOrderId: 1 }, name: "coupon_assignment_source" }
  ]);
  await db.collection("coupon_paid_history").createIndex({ aliases: 1 }, { name: "coupon_paid_identity" });
}
