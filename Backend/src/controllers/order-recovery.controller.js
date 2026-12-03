import { deliverOrderRecovery, OrderRecoveryError, previewOrderRecovery, recoverOrder } from "../services/order-recovery.service.js";
import { logger } from "../lib/logger.js";

function failure(res, error) {
  if (error instanceof OrderRecoveryError || ["ORDER_STOCK_CONFLICT", "RECOVERY_COUPON_INCONSISTENT"].includes(error.code)) {
    return res.status(error.status ?? 409).json({ code: error.code, message: error.message });
  }
  logger.exception("order.recovery.failed", error);
  return res.status(503).json({ message: "No se pudo completar la operación de recuperación." });
}

export async function previewRecoveryForAdmin(req, res) {
  try {
    res.set("Cache-Control", "no-store").json(await previewOrderRecovery(req.params.orderId));
  } catch (error) {
    return failure(res, error);
  }
}

export async function recoverOrderForAdmin(req, res) {
  try {
    const { event, replayed } = await recoverOrder(req.params.orderId, req.body, {
      key: req.get("Idempotency-Key"), actor: req.auth.sub
    });
    let communications = {};
    try {
      communications = await deliverOrderRecovery(event);
    } catch (error) {
      communications = { deliveryState: "review" };
      logger.exception("order.recovery.delivery_audit_failed", error, { orderId: event.orderId });
    }
    return res.status(replayed ? 200 : 201).json({
      orderId: event.orderId, mode: event.mode, state: event.next, couponException: event.couponException,
      blockingReasons: event.blockingReasons, replayed, ...communications
    });
  } catch (error) {
    return failure(res, error);
  }
}
