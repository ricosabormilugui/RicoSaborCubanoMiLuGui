import { LEGACY_COUPON_CODE } from "../config/coupons.config.js";
import { findCustomerForCoupon, markFirstOrderCouponUsed } from "../repositories/customers.repository.js";
import { couponCatalog, couponRedemptions } from "../repositories/coupons.repository.js";
import {
  acceptsPaidCount, calculateCouponDiscount, countPaidOrders, couponAssignments,
  couponEligibility, normalizeCoupon, resolveCouponIdentity
} from "./coupons.service.js";

export class RecoveryCouponError extends Error {
  constructor(message) {
    super(message);
    this.status = 409;
    this.code = "RECOVERY_COUPON_INCONSISTENT";
  }
}

export async function inspectRecoveryCoupon(order, items, { session, now }) {
  const discount = Number(order.couponSnapshot?.discountCents ?? Math.round(Number(
    order.discountAmount ?? order.promotions?.firstOrderDiscount?.discountAmount ?? 0
  ) * 100));
  const code = normalizeCoupon(order.couponSnapshot?.code ?? order.couponCode ?? order.promotions?.firstOrderDiscount?.code);
  if (!Number.isSafeInteger(discount) || discount < 0 || (!code && discount > 0)) {
    throw new RecoveryCouponError("El descuento histórico no se puede identificar de forma inequívoca.");
  }
  if (!discount && !order.couponSnapshot) return null;
  if (items.some(item => item.unitPrice == null || !Number.isFinite(Number(item.unitPrice)) || Number(item.unitPrice) < 0)) {
    throw new RecoveryCouponError("Los precios históricos no permiten revisar el cupón original.");
  }
  const redemptions = await couponRedemptions();
  const redemption = await redemptions.findOne({ _id: order.orderId }, { session });
  if (redemption && (redemption.code !== code || redemption.state !== "released" || redemption.snapshot?.discountCents !== discount ||
      (order.couponSnapshot && (redemption.snapshot?.value !== order.couponSnapshot.value ||
        redemption.snapshot?.eligibleCents !== order.couponSnapshot.eligibleCents ||
        redemption.snapshot?.type !== order.couponSnapshot.type ||
        couponEligibility(redemption.snapshot) !== couponEligibility(order.couponSnapshot) ||
        redemption.snapshot?.assignmentId !== order.couponSnapshot.assignmentId)))) {
    throw new RecoveryCouponError("La redención original no coincide con la liberación y el descuento del pedido.");
  }
  if (!redemption && (order.couponSnapshot || code !== LEGACY_COUPON_CODE)) {
    throw new RecoveryCouponError("No se encontró la redención original liberada.");
  }
  const currentAliases = [...await resolveCouponIdentity({
    userId: order.userId,
    email: order.customerEmailNormalized ?? order.customer?.email,
    phone: order.customer?.phone
  }, session), ...(order.customerId ? [`customer:${order.customerId}`] : [])];
  if (redemption?.aliases?.length && !redemption.aliases.some(alias => currentAliases.includes(alias))) {
    throw new RecoveryCouponError("La identidad de la redención original no coincide con el pedido.");
  }
  const aliases = [...new Set([...currentAliases, ...(redemption?.aliases ?? [])])];

  if (code === LEGACY_COUPON_CODE) {
    const customer = await findCustomerForCoupon({ customerId: order.customerId }, { session });
    if (!customer) throw new RecoveryCouponError("No se pudo identificar al cliente del cupón histórico.");
    const occupied = [customer.firstOrderCoupon, customer.firstOrderDiscount].some(marker => marker?.status === "used");
    const catalog = await couponCatalog();
    const archived = (await catalog.findOne({ _id: code }, { session }))?.archivedAt;
    const previouslyPaid = await countPaidOrders(aliases, session, order.orderId);
    return {
      code, redemption, aliases, legacy: true, reason: occupied || previouslyPaid
        ? "El cliente ya utilizó la promoción o confirmó otro pago."
        : archived ? "La promoción histórica está archivada." : null
    };
  }

  const catalog = await couponCatalog();
  const coupon = await catalog.findOne({ _id: code }, { session });
  if (!coupon) throw new RecoveryCouponError("La definición histórica del cupón no está disponible.");
  let reason = null;
  try {
    calculateCouponDiscount(coupon, items, now);
  } catch (error) {
    if (error.code !== "COUPON_INVALID") throw error;
    reason = error.message;
  }
  const eligibility = couponEligibility(coupon);
  const scope = {
    code,
    state: { $in: ["reserved", "consumed"] },
    ...(redemption.snapshot.assignmentId ? { $or: [{ aliases: { $in: aliases } }, { "snapshot.assignmentId": redemption.snapshot.assignmentId }] }
      : { aliases: { $in: aliases } })
  };
  if (redemption.snapshot.assignmentId || ["manual", "automatic"].includes(coupon.assignmentMode)) {
    const assignments = await couponAssignments();
    const assignment = await assignments.findOne({
      _id: redemption.snapshot.assignmentId, code, aliases: { $in: aliases }
    }, { session });
    if (!assignment) throw new RecoveryCouponError("La asignación original no coincide con el cliente.");
    if (assignment.revokedAt || (assignment.expiresAt && assignment.expiresAt <= now.toISOString())) reason ??= "La asignación original ya no está vigente.";
  }
  if (coupon.maxUses != null && await redemptions.countDocuments({ code, state: scope.state }, { session }) >= coupon.maxUses) {
    reason ??= "El cupón ha agotado su límite global.";
  }
  if (coupon.maxUsesPerCustomer != null && await redemptions.countDocuments(scope, { session }) >= coupon.maxUsesPerCustomer) {
    reason ??= "El cliente ya alcanzó el límite del cupón.";
  }
  const eligibilities = [...new Set([eligibility, couponEligibility(redemption.snapshot)])];
  if (eligibilities.some(value => ["first", "second", "returning"].includes(value))) {
    const paidOrders = await countPaidOrders(aliases, session, order.orderId);
    if (eligibilities.some(value => !acceptsPaidCount(value, paidOrders))) {
      reason ??= "El cliente ya no cumple el historial de compras requerido.";
    }
  }
  const ordinals = eligibilities.filter(value => ["first", "second"].includes(value));
  if (ordinals.length && await redemptions.findOne({ state: "reserved", aliases: { $in: aliases }, $or: [
    { "snapshot.eligibility": { $in: ordinals } }, ...(ordinals.includes("first") ? [{ "snapshot.firstOrderOnly": true }] : [])
  ] }, { session })) reason ??= "El cliente tiene otra reserva para esa compra.";
  return { code, redemption, aliases, reason };
}

export async function reacquireRecoveryCoupon(order, coupon, { session, mode, eventId, now }) {
  if (!coupon) return;
  if (coupon.legacy && !coupon.reason) {
    const marker = await markFirstOrderCouponUsed(order.customerId, {
      orderId: order.orderId, code: coupon.code, percent: order.discountPercent || 10
    }, { session });
    if (!marker) throw new RecoveryCouponError("El uso de la promoción histórica cambió durante la operación.");
  }
  if (!coupon.redemption) return;
  if (!coupon.legacy) {
    const catalog = await couponCatalog();
    await catalog.updateOne({ _id: coupon.code }, { $inc: { reservationVersion: 1 } }, { session });
  }
  const redemptions = await couponRedemptions();
  const result = await redemptions.updateOne({ _id: order.orderId, state: "released" }, {
    $set: {
      state: mode === "paid" ? "consumed" : "reserved",
      aliases: coupon.aliases,
      updatedAt: now.toISOString(),
      recoveryEventId: eventId,
      ...(coupon.reason ? { recoveryException: { eventId, reason: coupon.reason } } : {})
    }
  }, { session });
  if (!result.modifiedCount) throw new RecoveryCouponError("La redención cambió durante la recuperación.");
}
