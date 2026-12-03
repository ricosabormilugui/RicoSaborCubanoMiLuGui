import { hasLegacyCoupon } from "../config/coupons.config.js";
import { restoreOrderStockAdjustments } from "../repositories/products.repository.js";
import { releaseFirstOrderCouponIfOwnedByOrder, revertCustomerOrderCounters } from "../repositories/customers.repository.js";
import { changeRedemption, lockCouponLifecycle } from "../repositories/coupons.repository.js";
import { couponEngineEnabled, rememberPaidOrder, revokeOrderRewards } from "./coupons.service.js";
import { logger } from "../lib/logger.js";

export const VOID_ORDER_STATUSES = ["cancelado", "anulado"];

export function wasOrderPaid(order) {
  return Boolean(order?.paymentConfirmedAt || order?.payment?.confirmedAt || order?.payment?.status === "paid" || order?.paymentStatus === "paid");
}

export async function voidOrderAndReleaseInventory(orderId, {
  reason,
  nextStatus = "cancelado",
  nextPaymentStatus = null,
  extraFilter = {},
  extraSet = {},
  statusNote = null,
  updatedBy = "system",
  collection,
  runTransaction,
  stockRestorer = restoreOrderStockAdjustments,
  couponReleaser = releaseFirstOrderCouponIfOwnedByOrder,
  customerCounterReverter = revertCustomerOrderCounters,
  emailWriter,
  now = new Date()
} = {}) {
  if (!orderId || !collection || !runTransaction) return null;
  const nowIso = now.toISOString();

  return runTransaction(async (session) => {
    const managedCoupons = couponEngineEnabled();
    if (managedCoupons) await lockCouponLifecycle(session);
    const previous = await collection.findOneAndUpdate(
      {
        orderId,
        inventoryReleasedAt: null,
        status: { $nin: VOID_ORDER_STATUSES },
        ...extraFilter
      },
      {
        $set: {
          status: nextStatus,
          ...(nextPaymentStatus ? {
            paymentStatus: nextPaymentStatus,
            "payment.status": nextPaymentStatus
          } : {}),
          cancellationReason: reason,
          inventoryReleasedAt: nowIso,
          inventoryReleaseReason: reason,
          updatedAt: nowIso,
          updatedBy,
          ...extraSet
        },
        $push: {
          statusHistory: {
            status: nextStatus,
            at: nowIso,
            note: statusNote,
            signature: null
          }
        }
      },
      { returnDocument: "before", session }
    );

    if (!previous) return null;

    const inventoryReleaseItems = previous.lastRecovery?.inventoryReserved === false
      ? [] : await stockRestorer(previous.items ?? [], { session });
    if (reason === "payment_expired" && Array.isArray(inventoryReleaseItems)) {
      await collection.updateOne({ orderId, inventoryReleasedAt: nowIso }, { $set: { inventoryReleaseItems } }, { session });
    }

    const wasPaid = managedCoupons || previous.couponSnapshot || previous.lastRecovery
      ? wasOrderPaid(previous)
      : (previous.payment?.status ?? previous.paymentStatus) === "paid";
    if (!wasPaid) {
      if (managedCoupons || previous.couponSnapshot || previous.lastRecovery?.couponRedemption || hasLegacyCoupon(previous)) await changeRedemption(previous.orderId, "released", session);
      if (!previous.couponSnapshot) await couponReleaser(previous.customerId, previous.orderId, { session });
      await customerCounterReverter(previous.customerId, previous.orderId, {
        session,
        total: previous.total
      });
    }

    if (wasPaid && managedCoupons) {
      await rememberPaidOrder(previous, session);
      await revokeOrderRewards(previous.orderId, nowIso, session);
    }

    logger.info("order.stock.released", {
      orderId: previous.orderId,
      reason
    });

    const updated = {
      ...previous,
      status: nextStatus,
      paymentStatus: nextPaymentStatus ?? previous.paymentStatus,
      payment: {
        ...(previous.payment ?? {}),
        ...(nextPaymentStatus ? { status: nextPaymentStatus } : {})
      },
      cancellationReason: reason,
      inventoryReleasedAt: nowIso,
      inventoryReleaseReason: reason,
      updatedAt: nowIso,
      ...extraSet
    };
    await emailWriter?.(updated, { session });
    return updated;
  });
}
