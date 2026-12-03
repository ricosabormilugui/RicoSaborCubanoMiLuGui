import { createHash } from "node:crypto";
import { getCollection, runMongoTransaction } from "../lib/mongo.js";
import { applyOrderStockAdjustments, findProductById, groupOrderStockRequirements, OrderStockError } from "../repositories/products.repository.js";
import { restoreCustomerOrderCounters } from "../repositories/customers.repository.js";
import { lockCouponLifecycle } from "../repositories/coupons.repository.js";
import { couponEngineEnabled, rememberPaidOrder } from "./coupons.service.js";
import { inspectRecoveryCoupon, reacquireRecoveryCoupon } from "./order-recovery-coupons.service.js";
import { wasOrderPaid } from "./order-inventory.service.js";
import { findPaymentSettingsDocument } from "../repositories/payment-settings.repository.js";
import { buildPaymentSettingsFromEnv, getEnabledPaymentMethods } from "./payment-settings.service.js";
import { paymentExpiresAtForOrder, requiresPaymentDeadline } from "./order-payment-reservation.service.js";
import { noticeHoursMessage, validateOrderFulfillment } from "./order-rules.service.js";
import { notifyOrderOwner } from "./user-notification.service.js";
import { sendOrderStatusEmail } from "./email.service.js";
import { logger } from "../lib/logger.js";

const ordersCollection = () => getCollection(process.env.MONGODB_ORDERS_COLLECTION ?? process.env.ORDERS_COLLECTION ?? "orders");
const recoveryEvents = () => getCollection("order_recovery_events");
const expiryReason = "payment_expired";
const expiryNote = "pago no recibido dentro del plazo";

export class OrderRecoveryError extends Error {
  constructor(message, code = "RECOVERY_UNAVAILABLE", status = 409) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function classifyOrderExpiry(order) {
  if (order?.status !== "cancelado" || wasOrderPaid(order)) return null;
  if (order.cancellationReason && order.cancellationReason !== expiryReason) return null;
  if (order.inventoryReleaseReason && order.inventoryReleaseReason !== expiryReason) return null;
  const evidence = [order.paymentExpiresAt, order.paymentExpiredAt, order.inventoryReleasedAt];
  if (evidence.some(value => typeof value !== "string" || !Number.isFinite(Date.parse(value)))) return null;
  if (Date.parse(order.paymentExpiredAt) < Date.parse(order.paymentExpiresAt) ||
      Date.parse(order.inventoryReleasedAt) !== Date.parse(order.paymentExpiredAt)) return null;
  if (order.paymentStatus !== "cancelled" || (order.payment?.status && order.payment.status !== "cancelled")) return null;
  if (order.cancellationReason === expiryReason && order.inventoryReleaseReason === expiryReason) return "explicit";
  const history = order.statusHistory?.at(-1);
  if (!order.cancellationReason && order.updatedBy === "scheduler" && history?.status === "cancelado" &&
      history.note === expiryNote && Date.parse(history.at) === Date.parse(order.inventoryReleasedAt)) return "historical";
  return null;
}

function readDelivery(order) {
  return {
    type: order.deliveryType ?? order.delivery?.type,
    date: order.deliveryDate ?? order.delivery?.date,
    slot: order.deliverySlot ?? order.delivery?.slot
  };
}

async function inspectProducts(order, session) {
  const saved = Array.isArray(order.items) ? order.items : [];
  let inventoryError = !saved.length || saved.some(item => !item || !Number.isSafeInteger(item.quantity) || item.quantity <= 0 ||
    !/^[a-f\d]{24}$/i.test(String(item.baseProductId ?? item.productId ?? "").split("::")[0]))
    ? "Las líneas históricas no permiten verificar el inventario." : null;
  const products = new Map();
  const tracked = Array.isArray(order.inventoryReleaseItems) ? new Map(order.inventoryReleaseItems.map(row => [row.productId, row.quantity])) : null;
  for (const { productId, quantity } of groupOrderStockRequirements(saved)) {
    const product = await findProductById(productId, { session });
    if (!product || product.published === false || product.available === false ||
        (product.trackStock === true && (!Number.isFinite(product.stock) || product.stock < quantity))) {
      inventoryError ??= `Sin disponibilidad para ${product?.name ?? "un producto original"}.`;
    }
    if (product && tracked && (product.trackStock === true ? tracked.get(productId) !== quantity : tracked.has(productId))) {
      inventoryError ??= "El control de stock cambió desde la liberación. Revisa las reservas originales.";
    }
    products.set(productId, product);
  }
  if (tracked && [...tracked.keys()].some(id => !products.has(id))) {
    inventoryError ??= "La liberación de inventario no coincide con las líneas del pedido.";
  }
  const items = saved.filter(Boolean).map(item => {
    const baseProductId = String(item.baseProductId ?? item.productId).split("::")[0];
    const product = products.get(baseProductId);
    return { ...item, baseProductId, category: product?.category ?? item.category, onSale: product?.onSale ?? item.onSale };
  });
  return { items, inventoryError };
}

async function assess(order, { session, now, paid = false }) {
  const delivery = readDelivery(order);
  const { items, inventoryError } = await inspectProducts(order, session);
  let couponError = null;
  let coupon = null;
  try {
    coupon = await inspectRecoveryCoupon(order, items, { session, now });
  } catch (error) {
    if (error.code !== "RECOVERY_COUPON_INCONSISTENT") throw error;
    couponError = error.message;
  }
  const deliveryError = paid ? null : validateOrderFulfillment(delivery, { advanceNoticeHours: 0, now });
  const method = order.paymentMethod ?? order.payment?.method;
  const pendingAllowed = !paid && requiresPaymentDeadline(method) && getEnabledPaymentMethods(
    await findPaymentSettingsDocument({ session }) ?? buildPaymentSettingsFromEnv()
  ).includes(method);
  return {
    delivery, inventoryError, couponError, coupon,
    deliveryError: deliveryError === noticeHoursMessage(0) ? "La franja original ya comenzó. Registra la incidencia si se recibió el pago." : deliveryError,
    pendingAllowed, pendingDeadline: pendingAllowed ? paymentExpiresAtForOrder(method, now) : null
  };
}

export async function previewOrderRecovery(orderId, now = new Date()) {
  const orders = await ordersCollection();
  const order = await orders.findOne({ orderId });
  if (!order) throw new OrderRecoveryError("Pedido no encontrado.", "ORDER_NOT_FOUND", 404);
  const events = await recoveryEvents();
  const recent = await events.find({ _id: { $gte: orderId + ":", $lt: orderId + ";" } }, {
    projection: { _id: 0, mode: 1, at: 1, actor: 1, reason: 1, reference: 1, blockingReasons: 1, couponException: 1, deliveryState: 1, inventory: 1 }
  }).sort({ at: -1 }).limit(10).toArray();
  const evidence = classifyOrderExpiry(order);
  if (!evidence) return { eligible: false, reason: "La cancelación no acredita una expiración recuperable.", recent };
  const result = await assess(order, { now });
  return {
    eligible: true, evidence, epoch: order.inventoryReleasedAt, reason: expiryReason, ...result,
    coupon: result.coupon ? { code: result.coupon.code, restriction: result.coupon.reason } : null,
    recent
  };
}

function normalizeRequest(input) {
  const { mode, epoch } = input ?? {};
  const reason = typeof input?.reason === "string" ? input.reason.trim() : "";
  const reference = typeof input?.reference === "string" ? input.reference.normalize("NFKC").toUpperCase().replace(/\s+/g, "") : "";
  const date = input?.date || null;
  const slot = input?.slot || null;
  if (!["paid", "pending", "incident"].includes(mode) || typeof epoch !== "string" || epoch.length > 40 ||
      reason.length < 5 || reason.length > 500 || (date !== null && (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date))) ||
      (slot !== null && (typeof slot !== "string" || !/^\d{2}:\d{2}-\d{2}:\d{2}$/.test(slot)))) {
    throw new OrderRecoveryError("Indica modalidad, fecha válida y un motivo de 5 a 500 caracteres.", "RECOVERY_INVALID_INPUT", 400);
  }
  if (mode !== "pending" && (input.paymentVerified !== true || !/^[A-Z0-9._:/-]{4,100}$/.test(reference))) {
    throw new OrderRecoveryError("Confirma el pago verificado e indica su referencia (de 4 a 100 caracteres).", "RECOVERY_PAYMENT_REQUIRED", 400);
  }
  if (input.alreadyDelivered === true && mode !== "paid") {
    throw new OrderRecoveryError("Solo se puede regularizar una entrega con pago verificado.", "RECOVERY_INVALID_INPUT", 400);
  }
  return { mode, epoch, reason, ...(input.alreadyDelivered === true ? { alreadyDelivered: true } : {}), reference: mode === "pending" ? null : reference, date, slot, allowCouponException: mode === "paid" && input.allowCouponException === true };
}

async function claimPaymentReference(order, reference, session) {
  const claims = await getCollection("order_recovery_payment_refs");
  const method = order.paymentMethod ?? order.payment?.method ?? "unknown";
  const _id = `${method}:${reference}`;
  const existing = await claims.findOne({ _id }, { session });
  if (existing?.orderId === order.orderId) return;
  if (existing) throw new OrderRecoveryError("La referencia de pago ya está vinculada a otro pedido.", "RECOVERY_PAYMENT_DUPLICATE");
  await claims.insertOne({ _id, orderId: order.orderId }, { session });
}

export async function recoverOrder(orderId, raw, { key, actor, now = new Date() }) {
  if (typeof key !== "string" || !/^[a-zA-Z0-9_-]{16,100}$/.test(key)) {
    throw new OrderRecoveryError("Falta una clave de idempotencia válida.", "RECOVERY_INVALID_KEY", 400);
  }
  const input = normalizeRequest(raw);
  const eventId = `${orderId}:${key}`;
  const hash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const orders = await ordersCollection();
  const events = await recoveryEvents();
  const replay = (event) => {
    if (event.fingerprint !== hash || event.actor !== actor) {
      throw new OrderRecoveryError("La clave ya se utilizó con otra solicitud.", "RECOVERY_IDEMPOTENCY_CONFLICT");
    }
    return { event, replayed: true };
  };
  try {
    return await runMongoTransaction(async session => {
      const existing = await events.findOne({ _id: eventId }, { session });
      if (existing) return replay(existing);
      const managed = couponEngineEnabled();
      if (managed && input.mode !== "incident") await lockCouponLifecycle(session);
      const order = await orders.findOne({ orderId }, { session });
      if (!order) throw new OrderRecoveryError("Pedido no encontrado.", "ORDER_NOT_FOUND", 404);
      if (!classifyOrderExpiry(order) || order.inventoryReleasedAt !== input.epoch) {
        throw new OrderRecoveryError("El pedido ya no coincide con la cancelación consultada.", "RECOVERY_STALE");
      }
      if (!managed && order.couponSnapshot && input.mode !== "incident") await lockCouponLifecycle(session);
      const delivery = readDelivery(order);
      if ((input.date && input.date !== delivery.date) || (input.slot && input.slot !== delivery.slot)) {
        throw new OrderRecoveryError("La recuperación conserva la fecha y franja originales.", "RECOVERY_DELIVERY_IMMUTABLE");
      }
      const { mode, reason, reference, alreadyDelivered } = input;
      const paid = mode === "paid";
      const plan = await assess(order, { session, now, paid });
      const at = now.toISOString();
      const blockingReasons = [!paid && plan.inventoryError, plan.deliveryError, plan.couponError, plan.coupon?.reason].filter(Boolean);
      const event = {
        _id: eventId, fingerprint: hash, actor, orderId, mode, reason, reference, at,
        blockingReasons,
        previous: {
          status: order.status, paymentStatus: order.paymentStatus, paymentExpiresAt: order.paymentExpiresAt,
          paymentExpiredAt: order.paymentExpiredAt, inventoryReleasedAt: order.inventoryReleasedAt,
          cancellationReason: order.cancellationReason ?? null, inventoryReleaseReason: order.inventoryReleaseReason ?? null,
          inventoryReleaseItems: order.inventoryReleaseItems ?? null,
          delivery: readDelivery(order)
        }
      };
      if (reference) await claimPaymentReference(order, reference, session);
      if (mode === "incident") {
        if (await events.findOne({ orderId, mode, reference, "previous.inventoryReleasedAt": input.epoch }, { session })) {
          throw new OrderRecoveryError("Ya existe una incidencia para este pago y esta expiración.");
        }
        const fence = await orders.updateOne({ orderId, status: "cancelado", inventoryReleasedAt: input.epoch },
          { $inc: { recoveryEvidenceVersion: 1 } }, { session });
        if (!fence.matchedCount) throw new OrderRecoveryError("El pedido cambió durante la operación.", "RECOVERY_STALE");
        await events.insertOne(event, { session });
        return { event, replayed: false };
      }
      const blocker = (!paid && plan.inventoryError) || plan.deliveryError || plan.couponError ||
        (plan.coupon?.reason && !input.allowCouponException ? plan.coupon.reason : null);
      if (blocker) throw new OrderRecoveryError(blocker);
      if (mode === "pending" && !plan.pendingAllowed) throw new OrderRecoveryError("El medio de pago original no está disponible para un nuevo plazo.");
      if (!Number.isFinite(Number(order.total)) || order.total == null || Number(order.total) < 0) {
        throw new OrderRecoveryError("El importe original no se puede verificar.");
      }

      const status = alreadyDelivered ? "entregado" : paid ? "confirmado" : "nuevo";
      const paymentStatus = paid ? "paid" : "pending";
      const paymentExpiresAt = paid ? null : paymentExpiresAtForOrder(order.paymentMethod ?? order.payment?.method, now);
      await reacquireRecoveryCoupon(order, plan.coupon, { session, mode, eventId, now });
      const inventoryReserved = !alreadyDelivered && !plan.inventoryError;
      if (inventoryReserved) await applyOrderStockAdjustments(order.items, { session });
      event.inventory = {
        action: inventoryReserved ? "reserved" : "no_adjustment",
        reason: alreadyDelivered ? "already_delivered" : plan.inventoryError ? "review_required" : null,
        discrepancy: plan.inventoryError
      };
      if (order.customerId) await restoreCustomerOrderCounters(order.customerId, orderId, { session, total: order.total });

      const updated = await orders.findOneAndUpdate({
        orderId, status: "cancelado", paymentStatus: "cancelled", inventoryReleasedAt: input.epoch
      }, {
        $set: {
          status, paymentStatus, paymentExpiresAt, paymentExpiredAt: null, cancellationReason: null,
          inventoryReleasedAt: null, inventoryReleaseReason: null, inventoryReleaseItems: null, updatedAt: at, updatedBy: actor,
          payment: { ...order.payment, method: order.payment?.method ?? order.paymentMethod,
            status: paymentStatus, confirmedAt: paid ? at : null },
          paymentConfirmedAt: paid ? at : null,
          lastRecovery: { at, mode, inventoryReserved, ...(alreadyDelivered ? { alreadyDelivered } : {}), couponRedemption: Boolean(plan.coupon?.redemption) },
          ...(plan.coupon?.reason ? { couponRecoveryException: { eventId, reason: plan.coupon.reason } } : {})
        },
        $push: { statusHistory: { status, at, note: alreadyDelivered ? "Pedido ya entregado y regularizado con pago verificado" : paid ? "Pedido recuperado con pago verificado" : "Pedido recuperado con nuevo plazo de pago", recoveryEventId: eventId } }
      }, { session, returnDocument: "after" });
      if (!updated) throw new OrderRecoveryError("El pedido cambió durante la operación.", "RECOVERY_STALE");
      if (paid) await rememberPaidOrder(updated, session);
      event.next = { status, paymentStatus, paymentExpiresAt, delivery: plan.delivery };
      if (plan.coupon?.reason) event.couponException = { code: plan.coupon.code, reason: plan.coupon.reason };
      // Persist only the information needed for the post-commit communications.
      if (alreadyDelivered) event.deliveryState = "not_required";
      else event.message = {
        orderId, status, paymentStatus, paymentExpiresAt, paymentMethod: updated.paymentMethod, payment: updated.payment,
        userId: updated.userId, accountMode: updated.accountMode, customer: { email: updated.customer?.email, fullName: updated.customer?.fullName },
        deliveryType: updated.deliveryType, deliveryDate: updated.deliveryDate, deliverySlot: updated.deliverySlot,
        total: updated.total
      };
      await events.insertOne(event, { session });
      return { event, replayed: false };
    });
  } catch (error) {
    if (error.code === 11000) {
      const committed = await events.findOne({ _id: eventId });
      if (committed) return replay(committed);
      if (error.keyValue?._id && error.keyValue._id !== eventId) {
        throw new OrderRecoveryError("La referencia de pago ya está vinculada a otro pedido.", "RECOVERY_PAYMENT_DUPLICATE");
      }
    }
    throw error;
  }
}

export async function deliverOrderRecovery(event, { notify = notifyOrderOwner, send = sendOrderStatusEmail } = {}) {
  if (!event.message) return event.deliveryState ? { deliveryState: event.deliveryState } : {};
  const events = await recoveryEvents();
  const startedAt = new Date();
  const previous = await events.findOneAndUpdate({
    _id: event._id,
    $or: [{ deliveryState: null }, {
      deliveryState: "sending", deliveryStartedAt: { $lte: new Date(startedAt.getTime() - 120_000) }
    }]
  }, { $set: { deliveryState: "sending", deliveryStartedAt: startedAt } }, { returnDocument: "before" });
  if (!previous) return { deliveryState: (await events.findOne({ _id: event._id }))?.deliveryState };
  let notificationFailed = false;
  let email;
  const note = event.mode === "paid"
    ? "Hemos recuperado tu pedido y verificado el pago."
    : "Hemos recuperado tu pedido. Revísalo y completa el pago dentro del nuevo plazo.";
  try {
    await notify(event.message, { eventKey: `order:recovery:${event._id}`, recoveryNote: note });
  } catch (error) {
    notificationFailed = true;
    logger.exception("order.recovery.notification_failed", error, { orderId: event.orderId });
  }
  try {
    email = await send(event.message, {
      status: event.message.status, statusNote: note, recovery: true,
      event: "order.recovery", occurrence: String(event._id)
    });
  } catch (error) {
    logger.exception("order.recovery.email_failed", error, { orderId: event.orderId });
  }
  const emailOk = email?.sent || email?.warning === "email-no-recipient";
  const deliveryState = notificationFailed || !emailOk ? "review" : "processed";
  await events.updateOne({ _id: event._id, deliveryStartedAt: startedAt }, {
    $set: { deliveryState, ...(email ? { email } : {}) }
  });
  return { deliveryState, ...(email ? { email } : {}) };
}
