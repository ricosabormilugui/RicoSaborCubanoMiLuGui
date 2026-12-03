import { findUserByEmail } from "../repositories/users.repository.js";
import { LEGACY_COUPON_CODE } from "../config/coupons.config.js";
import { findCustomerForCoupon } from "../repositories/customers.repository.js";
import { couponCatalog, couponRedemptions } from "../repositories/coupons.repository.js";
import { CouponError, couponAssignments, couponCustomerIssue, couponWindowIssue, resolveCouponIdentity } from "./coupons.service.js";

export async function customerCouponIdentity(customerId, session) {
  const customer = await findCustomerForCoupon({ customerId }, { session });
  if (!customer) throw new CouponError("Cliente no encontrado.", 404);
  const id = String(customer._id);
  const resolved = await resolveCouponIdentity({ email: customer.email, phone: customer.phone }, session);
  const account = await findUserByEmail(customer.email, { session });
  const userId = account ? String(account._id) : null;
  return { customer, id, userId, aliases: [...new Set([`customer:${id}`, ...resolved, ...(userId ? [`user:${userId}`] : [])])] };
}

export async function existingCustomerAssignment(code, identity, session) {
  const assignments = await couponAssignments();
  const filter = { code, $or: [{ customerId: identity.id }, { aliases: { $in: identity.aliases } }] };
  return await assignments.findOne({ code, customerId: identity.id }, { session }) ?? assignments.findOne(filter, { session });
}

export async function manualAssignmentIssue(coupon, identity, session) {
  if (!identity.userId) return "El cliente necesita una cuenta con el email de la ficha.";
  return couponWindowIssue(coupon) ?? couponCustomerIssue(coupon, identity.aliases, { session });
}

export async function customerAssignmentOptions(customerId) {
  const identity = await customerCouponIdentity(customerId);
  const catalog = await couponCatalog();
  const coupons = await catalog.find({
    _id: { $ne: LEGACY_COUPON_CODE }, assignmentMode: "manual", archivedAt: null
  }).sort({ _id: 1 }).toArray();
  const assignments = await couponAssignments();
  const assignedCodes = new Set((await assignments.find({
    $or: [{ customerId: identity.id }, { aliases: { $in: identity.aliases } }]
  }, { projection: { code: 1, userId: 1, customerId: 1 } }).toArray()).filter(row => row.userId || row.customerId !== identity.id).map(row => row.code));
  const result = [];
  for (const coupon of coupons) {
    const reason = assignedCodes.has(coupon.code) ? "Este cliente ya tiene una asignación." : await manualAssignmentIssue(coupon, identity);
    result.push({ code: coupon.code, type: coupon.type, value: coupon.value, assignmentDays: coupon.assignmentDays, reason });
  }
  return result;
}

export async function customerCouponSummaries(customerIds, now = new Date()) {
  const assignments = await couponAssignments();
  const rows = await assignments.find({ customerId: { $in: customerIds } }, {
    projection: { code: 1, customerId: 1, expiresAt: 1, revokedAt: 1, userId: 1 }
  }).sort({ code: 1 }).toArray();
  if (!rows.length) return new Map();
  const catalog = await couponCatalog();
  const redemptions = await couponRedemptions();
  const [coupons, usages] = await Promise.all([
    catalog.find({ _id: { $in: [...new Set(rows.map(row => row.code))] } }).toArray(),
    redemptions.aggregate([
      { $match: { "snapshot.assignmentId": { $in: rows.map(row => row._id) }, state: { $in: ["reserved", "consumed"] } } },
      { $group: { _id: { assignmentId: "$snapshot.assignmentId", state: "$state" }, count: { $sum: 1 } } }
    ]).toArray()
  ]);
  const definitions = new Map(coupons.map(coupon => [coupon.code, coupon]));
  const usage = new Map(usages.map(row => [`${row._id.assignmentId}:${row._id.state}`, row.count]));
  const result = new Map();
  const timestamp = now.toISOString();
  for (const row of rows) {
    const coupon = definitions.get(row.code);
    const reserved = usage.get(`${row._id}:reserved`) ?? 0;
    const consumed = usage.get(`${row._id}:consumed`) ?? 0;
    const expired = [row.expiresAt, coupon?.endsAt].some(value => value && value <= timestamp);
    const status = reserved ? "reserved" : consumed ? "used" : expired ? "expired"
      : !row.userId || row.revokedAt || couponWindowIssue(coupon, now) ? "unavailable" : "available";
    if (!result.has(row.customerId)) result.set(row.customerId, []);
    result.get(row.customerId).push({ code: row.code, status, reserved, consumed, expiresAt: row.expiresAt });
  }
  return result;
}
