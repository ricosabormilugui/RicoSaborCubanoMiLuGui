import { couponCatalog, couponRedemptions } from "../repositories/coupons.repository.js";
import { findCustomerForCoupon } from "../repositories/customers.repository.js";
import { findUserByEmail, findUserById } from "../repositories/users.repository.js";
import { getCollection } from "../lib/mongo.js";

import { couponAdmissionEnabled, LEGACY_COUPON_CODE } from "../config/coupons.config.js";
export { couponEngineEnabled } from "../config/coupons.config.js";
export const normalizeCoupon = (value) => String(value ?? "").toUpperCase().replace(/\s+/g, "");

export class CouponError extends Error {
  constructor(message, status = 400, code = "COUPON_INVALID") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function integer(value, min, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new CouponError("Valor numérico de cupón inválido.");
  return value;
}

function instant(value) {
  if (value == null) return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new CouponError("La vigencia requiere fecha ISO con zona horaria.");
  }
  return new Date(value).toISOString();
}

export const couponAssignments = () => getCollection("coupon_assignments");

export const couponEligibility = (coupon) => coupon.eligibility ?? (coupon.firstOrderOnly ? "first" : "all");

function scope(value = []) {
  if (!Array.isArray(value) || value.length > 200 || value.some((entry) => typeof entry !== "string" || !entry.trim() || entry.length > 100)) {
    throw new CouponError("Restricciones de cupón inválidas.");
  }
  return [...new Set(value.map((entry) => entry.trim()))];
}

export function normalizeCouponDefinition(input = {}) {
  if (!input || typeof input.code !== "string") throw new CouponError("Código de cupón inválido.");
  const code = normalizeCoupon(input.code);
  if (!/^[A-Z0-9_-]{1,48}$/.test(code)) throw new CouponError("Código de cupón inválido.");
  if (!["percent", "fixed"].includes(input.type)) throw new CouponError("Tipo de cupón inválido.");
  const startsAt = instant(input.startsAt);
  const endsAt = instant(input.endsAt);
  if (startsAt && endsAt && startsAt >= endsAt) throw new CouponError("Intervalo de vigencia inválido.");
  for (const key of ["enabled", "firstOrderOnly", "allowSaleItems"]) {
    if (input[key] !== undefined && typeof input[key] !== "boolean") throw new CouponError("Configuración de cupón inválida.");
  }
  const eligibility = couponEligibility(input);
  const assignmentMode = input.assignmentMode ?? "general";
  const assignmentDays = input.assignmentDays == null ? null : integer(input.assignmentDays, 1, 3650);
  if (!["all", "first", "second", "returning", "specific"].includes(eligibility) ||
      !["general", "manual", "automatic"].includes(assignmentMode) ||
      (eligibility === "specific" && assignmentMode !== "manual") ||
      (assignmentMode === "automatic" && eligibility === "first") ||
      (assignmentMode === "general" && assignmentDays !== null)) {
    throw new CouponError("Combinación de elegibilidad, asignación o caducidad inválida.");
  }
  return {
    code,
    type: input.type,
    value: integer(input.value, 1, input.type === "percent" ? 10000 : 100000000),
    enabled: input.enabled ?? false,
    startsAt,
    endsAt,
    minimumSubtotalCents: integer(input.minimumSubtotalCents ?? 0, 0),
    maxUses: input.maxUses == null ? null : integer(input.maxUses, 1),
    maxUsesPerCustomer: input.maxUsesPerCustomer == null ? null : integer(input.maxUsesPerCustomer, 1),
    firstOrderOnly: eligibility === "first",
    eligibility, assignmentMode, assignmentDays,
    allowSaleItems: input.allowSaleItems ?? true,
    productIds: scope(input.productIds),
    categories: scope(input.categories)
  };
}

export function couponWindowIssue(coupon, now = new Date()) {
  const timestamp = now.toISOString();
  if (!coupon || coupon.archivedAt) return "Cupón archivado o inexistente.";
  if (!coupon.enabled) return "Cupón desactivado.";
  if (coupon.startsAt && coupon.startsAt > timestamp) return "El cupón todavía no está vigente.";
  if (coupon.endsAt && coupon.endsAt <= timestamp) return "El cupón ha caducado.";
  return null;
}

export function calculateCouponDiscount(coupon, items, now = new Date()) {
  if (couponWindowIssue(coupon, now)) throw new CouponError("Cupón no disponible.");
  const eligible = items.filter((item) =>
    (coupon.allowSaleItems || !item.onSale) &&
    (!coupon.productIds.length || coupon.productIds.includes(item.baseProductId)) &&
    (!coupon.categories.length || coupon.categories.includes(item.category))
  );
  const eligibleCents = eligible.reduce((sum, item) => sum + Math.round(item.unitPrice * 100) * item.quantity, 0);
  if (eligibleCents <= 0 || eligibleCents < coupon.minimumSubtotalCents) throw new CouponError("No se alcanza el subtotal elegible.");
  const requested = coupon.type === "fixed" ? coupon.value : Number((BigInt(eligibleCents) * BigInt(coupon.value) + 5000n) / 10000n);
  return { code: coupon.code, type: coupon.type, value: coupon.value, eligibleCents, discountCents: Math.min(eligibleCents, requested), firstOrderOnly: couponEligibility(coupon) === "first", eligibility: couponEligibility(coupon) };
}

export async function resolveCouponIdentity({ email, accountEmail, phone, userId }, session) {
  const normalizedEmail = String(email ?? "").trim().toLowerCase();
  const normalizedPhone = String(phone ?? "").replace(/\D/g, "");
  const customer = await findCustomerForCoupon({ email: normalizedEmail, phone: normalizedPhone }, { session });
  const aliases = [
    userId && `user:${userId}`,
    customer?._id && `customer:${customer._id}`,
    ...[normalizedEmail, String(accountEmail ?? "").trim().toLowerCase(), customer?.email].filter(Boolean).map((value) => `email:${value}`),
    ...[normalizedPhone, customer?.phone].filter(Boolean).map((value) => `phone:${value}`)
  ].filter(Boolean);
  return [...new Set(aliases)];
}

export async function countPaidOrders(aliases, session, excludedOrderId) {
  if (!aliases.length) return 0;
  const fields = { user: ["userId"], customer: ["customerId"], email: ["customerEmailNormalized", "customer.email"], phone: ["customer.phone"] };
  const clauses = aliases.flatMap((alias) => {
    const split = alias.indexOf(":");
    return fields[alias.slice(0, split)].map((field) => ({ [field]: alias.slice(split + 1) }));
  });
  const orders = await getCollection(process.env.MONGODB_ORDERS_COLLECTION ?? process.env.ORDERS_COLLECTION ?? "orders");
  const history = await getCollection("coupon_paid_history");
  const recorded = await history.find({ aliases: { $in: aliases }, _id: { $ne: excludedOrderId } }, { projection: { _id: 1 }, session }).limit(2).toArray();
  if (recorded.length === 2) return 2;
  const live = await orders.find({
    orderId: { $nin: [...recorded.map(order => order._id), excludedOrderId].filter(Boolean) },
    $and: [{ $or: clauses }, { $or: [{ paymentStatus: "paid" }, { "payment.status": "paid" }, { paymentConfirmedAt: { $type: "string" } }, { "payment.confirmedAt": { $type: "string" } }] }]
  }, { projection: { orderId: 1 }, session }).limit(2 - recorded.length).toArray();
  return recorded.length + live.length;
}

export function acceptsPaidCount(eligibility, count) {
  return eligibility === "first" ? count === 0 : eligibility === "second" ? count === 1 : eligibility === "returning" ? count >= 1 : true;
}

export async function assignCoupon(coupon, { customerId, aliases, userId, sourceOrderId, actor }, session, now = new Date()) {
  if (!session?.inTransaction()) throw new Error("Coupon assignment requires a transaction");
  const collection = await couponAssignments();
  const id = `${coupon.code}:${customerId}`;
  const existing = await collection.findOne({ code: coupon.code, $or: [{ _id: id }, { aliases: { $in: aliases } }] }, { session });
  if (existing) return existing;
  const catalog = await couponCatalog();
  await catalog.updateOne({ _id: coupon.code }, { $inc: { assignmentVersion: 1 } }, { session });
  const expiresAt = coupon.assignmentDays === null || coupon.assignmentDays === undefined
    ? null : new Date(now.getTime() + coupon.assignmentDays * 86400000).toISOString();
  const assignment = {
    _id: id, code: coupon.code, customerId, aliases, userId: userId ?? null,
    sourceOrderId: sourceOrderId ?? null, actor, createdAt: now.toISOString(), expiresAt
  };
  await collection.insertOne(assignment, { session });
  return assignment;
}

export async function revokeOrderRewards(orderId, revokedAt, session) {
  const assignments = await couponAssignments();
  await assignments.updateMany({ sourceOrderId: orderId, revokedAt: null }, { $set: { revokedAt } }, { session });
}

export async function rewardCompletedOrder(order, session, now = new Date()) {
  if (!couponAdmissionEnabled()) return;
  if (order.status !== "entregado" || (order.payment?.status ?? order.paymentStatus) !== "paid" ||
      order.inventoryReleasedAt || order.cancellationReason || !order.customerId) return;
  const aliases = await resolveCouponIdentity({
    userId: order.userId, email: order.customerEmailNormalized ?? order.customer?.email, phone: order.customer?.phone
  }, session);
  aliases.push(`customer:${order.customerId}`);
  const count = await countPaidOrders(aliases, session);
  const catalog = await couponCatalog();
  const timestamp = now.toISOString();
  const coupons = await catalog.find({
    assignmentMode: "automatic", enabled: true, archivedAt: null,
    $and: [
      { $or: [{ startsAt: null }, { startsAt: { $lte: timestamp } }] },
      { $or: [{ endsAt: null }, { endsAt: { $gt: timestamp } }] }
    ]
  }, { session }).toArray();
  if (!coupons.length) return;
  const account = order.userId ? null : await findUserByEmail(order.customerEmailNormalized ?? order.customer?.email, { session });
  const userId = order.userId || (account ? String(account._id) : null);
  for (const coupon of coupons) {
    if (acceptsPaidCount(couponEligibility(coupon), count)) {
      await assignCoupon(coupon, {
        customerId: order.customerId, aliases, userId, sourceOrderId: order.orderId, actor: "completion"
      }, session, now);
    }
  }
}

export async function couponCustomerIssue(coupon, aliases, { assignmentId, session } = {}) {
  const redemptions = await couponRedemptions();
  const active = { code: coupon.code, state: { $in: ["reserved", "consumed"] } };
  const identity = { aliases: { $in: aliases } };
  const customerScope = assignmentId ? { $or: [identity, { "snapshot.assignmentId": assignmentId }] } : identity;
  if ((coupon.maxUses != null && await redemptions.countDocuments(active, { session }) >= coupon.maxUses) ||
      (coupon.maxUsesPerCustomer != null && await redemptions.countDocuments({ ...active, ...customerScope }, { session }) >= coupon.maxUsesPerCustomer)) {
    return "Límite de usos alcanzado.";
  }
  const eligibility = couponEligibility(coupon);
  if (["first", "second", "returning"].includes(eligibility) &&
      !acceptsPaidCount(eligibility, await countPaidOrders(aliases, session))) {
    return eligibility === "first" ? "Cupón reservado para el primer pedido pagado." : "El historial de compras no cumple la elegibilidad del cupón.";
  }
  if (["first", "second"].includes(eligibility) &&
      await redemptions.findOne({ ...identity, state: "reserved", $or: [
        { "snapshot.eligibility": eligibility },
        ...(eligibility === "first" ? [{ "snapshot.firstOrderOnly": true }] : [])
      ] }, { session })) return "Ya existe una reserva de cupón para esta compra.";
  return null;
}

export async function quoteManagedCoupon({ code, items, aliases, userId, session }) {
  if (!couponAdmissionEnabled()) throw new CouponError("Temporalmente no se admiten cupones nuevos. Puedes continuar sin cupón.", 409, "COUPON_PAUSED");
  const catalog = await couponCatalog();
  const normalizedCode = typeof code === "string" ? normalizeCoupon(code) : "";
  if (!/^[A-Z0-9_-]{1,48}$/.test(normalizedCode)) throw new CouponError("Código de cupón inválido.");
  if (normalizedCode === LEGACY_COUPON_CODE) throw new CouponError("Esta promoción ha finalizado.");
  const coupon = await catalog.findOne({ _id: normalizedCode }, { session });
  const snapshot = calculateCouponDiscount(coupon, items);
  if (!aliases.length && (snapshot.eligibility !== "all" || coupon.maxUsesPerCustomer != null) && (!coupon.assignmentMode || coupon.assignmentMode === "general")) {
    throw new CouponError("Indica email o teléfono para validar el cupón.", 400, "COUPON_IDENTITY_REQUIRED");
  }
  if (coupon.assignmentMode && coupon.assignmentMode !== "general") {
    if (!userId) throw new CouponError("Inicia sesión con la cuenta a la que se asignó el cupón.", 403, "COUPON_ACCOUNT_REQUIRED");
    const assignments = await couponAssignments();
    const now = new Date().toISOString();
    const valid = { code: snapshot.code, revokedAt: null, $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] };
    let assignment = await assignments.findOne({ ...valid, userId }, { session });
    if (!assignment) {
      const account = await findUserById(userId, { session });
      const created = new Date(account?.createdAt ?? NaN);
      if (account?.email && Number.isFinite(created.getTime())) {
        assignment = await assignments.findOne({
          ...valid, userId: null, aliases: `email:${account.email}`, createdAt: { $gte: created.toISOString() }
        }, { session });
      }
    }
    if (!assignment) throw new CouponError("Este cupón no está disponible para tu cuenta.", 403, "COUPON_ACCOUNT_MISMATCH");
    snapshot.assignmentId = assignment._id;
  }
  const issue = await couponCustomerIssue(coupon, aliases, { assignmentId: snapshot.assignmentId, session });
  if (issue) throw new CouponError(issue, 409);
  return snapshot;
}

export async function reserveManagedCoupon(order, snapshot, aliases, session) {
  if (!session) throw new Error("Coupon reservation requires a transaction");
  const catalog = await couponCatalog();
  await catalog.updateOne({ _id: snapshot.code }, { $inc: { reservationVersion: 1 } }, { session });
  const linkedAliases = order.customerId ? [...new Set([...aliases, `customer:${order.customerId}`])] : aliases;
  const redemptions = await couponRedemptions();
  await redemptions.insertOne({
    _id: order.orderId, code: snapshot.code, snapshot, aliases: linkedAliases,
    state: order.paymentStatus === "paid" ? "consumed" : "reserved",
    createdAt: order.createdAt, updatedAt: order.createdAt
  }, { session });
}

export async function rememberPaidOrder(order, session) {
  const aliases = await resolveCouponIdentity({
    email: order.customerEmailNormalized ?? order.customer?.email,
    phone: order.customer?.phone,
    userId: order.userId
  }, session);
  if (order.customerId) aliases.push(`customer:${order.customerId}`);
  const history = await getCollection("coupon_paid_history");
  await history.updateOne({ _id: order.orderId }, { $addToSet: { aliases: { $each: aliases } } }, { upsert: true, session });
}
