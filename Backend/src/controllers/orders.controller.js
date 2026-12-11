import { emailDeliveryService, emailResult } from "../services/email-delivery.service.js";
import { LEGACY_COUPON_CODE } from "../config/coupons.config.js";
import { randomUUID } from "crypto";
import { prepareNotifications } from "../repositories/notifications.repository.js";
import { sendOrderEmail } from "../services/email.service.js";
import { getCanonicalPaymentSettings, getEnabledPaymentMethods } from "../services/payment-settings.service.js";
import {
  appendOrderNotifications,
  deleteOrderById,
  findOrderById,
  findOrderByIdempotencyKey,
  listOrders,
  listOrdersForCustomer,
  PaymentNotConfirmableError,
  saveOrder,
  updateOrderPayment,
  updateOrderStatus
} from "../repositories/orders.repository.js";
import { findProductById, OrderStockError } from "../repositories/products.repository.js";
import { DELIVERY_RULES, normalizePostalCode } from "../config/shipping.config.js";
import { calculateShippingQuote } from "../services/shipping.service.js";
import { RoutingProviderError } from "../services/openrouteservice.provider.js";
import { sendOperationalEmail } from "../services/email.service.js";
import { validateOrderFulfillment } from "../services/order-rules.service.js";
import { calculateCanonicalOrderItems, OrderPricingError } from "../services/order-pricing.service.js";
import { getOrderPreparationNoticeHours } from "../services/order-preparation.service.js";
import { logger } from "../lib/logger.js";
import { runMongoTransaction } from "../lib/mongo.js";
import {
  buildOrderRequestFingerprint,
  executeIdempotentOrderCreation,
  IdempotencyConflictError,
  InvalidIdempotencyKeyError,
  safeIdempotencyReference,
  validateIdempotencyKey
} from "../services/order-idempotency.service.js";
import { commitOrderUnitOfWork } from "../services/order-unit-of-work.service.js";
import {
  isPaymentReservationExpired,
  paymentExpiresAtForOrder
} from "../services/order-payment-reservation.service.js";
import { VOID_ORDER_STATUSES } from "../services/order-inventory.service.js";

import { lockCouponLifecycle } from "../repositories/coupons.repository.js";
import { CouponError, couponEngineEnabled, quoteManagedCoupon, reserveManagedCoupon, resolveCouponIdentity, rememberPaidOrder } from "../services/coupons.service.js";

const allowedStatuses = new Set(["nuevo", "confirmado", "preparando", "listo", "enviado", "entregado", "cancelado", "anulado"]);

function normalizeCouponCode(value) {
  const code = String(value ?? "").trim().toUpperCase().replace(/\s+/g, "");
  return code || null;
}

function getRequestedCouponCode(payload) {
  return normalizeCouponCode(
    payload?.couponCode
      ?? payload?.coupon?.code
      ?? payload?.promotions?.firstOrderDiscount?.code
  );
}

function normalizeDelivery(payload) {
  const date = payload?.deliveryDate ?? payload?.delivery?.date ?? null;
  const slot = payload?.deliverySlot ?? payload?.delivery?.slot ?? null;
  const type = payload?.deliveryType ?? payload?.delivery?.type ?? "delivery";

  return {
    date,
    slot,
    type,
    postalCode: normalizePostalCode(payload?.delivery?.postalCode ?? payload?.postalCode),
    city: String(payload?.delivery?.city ?? payload?.delivery?.locality ?? "").trim(),
    province: String(payload?.delivery?.province ?? payload?.delivery?.region ?? "").trim(),
    country: String(payload?.delivery?.country ?? "España").trim() || "España"
  };
}

function calculateItemsSubtotal(items = []) {
  return Number(
    items
      .reduce((sum, item) => sum + Number(item?.unitPrice ?? 0) * Number(item?.quantity ?? 0), 0)
      .toFixed(2)
  );
}

async function normalizeShipping(payload, delivery, quoteService = calculateShippingQuote) {
  const subtotal = calculateItemsSubtotal(payload?.items);
  const quote = await quoteService({
    deliveryType: delivery.type,
    address: payload?.delivery?.address,
    postalCode: delivery.postalCode,
    city: delivery.city,
    province: delivery.province,
    country: delivery.country,
    subtotal
  });

  return {
    quote,
    details: {
      zoneId: quote.zone,
      zoneName: quote.zone,
      postalCode: delivery.postalCode,
      distanceKm: quote.distanceKm,
      deliveryAddress: quote.deliveryAddress,
      cost: Number(Number(quote.deliveryFee ?? 0).toFixed(2)),
      minimumOrder: quote.minimumOrder,
      freeShippingFrom: quote.freeShippingThreshold,
      freeShippingApplied: quote.deliveryFee === 0
    }
  };
}

function parseLimit(value, { fallback, max }) {
  const parsed = Number(value);

  if (!Number.isFinite(parsed) || parsed < 1) {
    return fallback;
  }

  return Math.min(Math.floor(parsed), max);
}

function buildNotificationHistory(notifications) {
  const now = new Date().toISOString();
  return ["email"].map((type) => ({
    type,
    status: notifications?.[type]?.state ?? (notifications?.[type]?.sent ? "sent" : "failed"),
    date: now,
    error: notifications?.[type]?.warning ?? null,
    ...(notifications?.[type]?.event ? { event: notifications[type].event } : {}),
    ...(notifications?.[type]?.recipients ? { recipients: notifications[type].recipients } : {})
  }));
}

function normalizeCustomerEmail(payload, auth) {
  const fromPayload = String(payload?.customer?.email ?? "")
    .trim()
    .toLowerCase();

  const fromAuth =
    auth?.role === "customer"
      ? String(auth?.email ?? "").trim().toLowerCase()
      : "";

  return fromPayload || fromAuth || null;
}

function normalizeMarketingConsent(payload) {
  return Boolean(payload?.marketingConsent ?? payload?.customer?.marketingConsent ?? false);
}

function normalizePhone(phone) {
  let clean = String(phone ?? "")
    .replace(/[^0-9]/g, "")
    .replace(/^0+/, "");

  if (clean.length === 9) {
    clean = `34${clean}`;
  }

  return clean;
}

const PAYMENT_UNAVAILABLE_MESSAGE = "Ahora mismo no hay métodos de pago disponibles. Contacta con nosotros para completar tu pedido.";
const PAYMENT_METHOD_UNAVAILABLE_MESSAGE = "El método de pago seleccionado no está disponible.";

function requiresAdvancePaymentForItems(items = []) {
  return items.some((item) => Boolean(item?.requiresAdvancePayment));
}

export function buildOrderIdentity(payload, auth) {
  if (["customer", "admin"].includes(auth?.role) && typeof auth?.sub === "string" && auth.sub) {
    return {
      accountMode: "registered",
      userId: auth.sub
    };
  }

  return {
    accountMode: "guest",
    userId: null
  };
}

export async function persistOrderAndNotify(order, {
  persist = saveOrder,
  afterPersist = async () => undefined,
  emailSender = sendOrderEmail,
  notificationAppender = appendOrderNotifications,
  requestId
} = {}) {
  await persist(order);
  await afterPersist(order);
  return notifyPersistedOrder(order, { emailSender, notificationAppender, requestId });
}

export async function notifyPersistedOrder(order, {
  emailSender = sendOrderEmail,
  notificationAppender = appendOrderNotifications,
  requestId
} = {}) {
  let email;
  try {
    email = summarizeOrderEmail(await emailSender(order));
  } catch (error) {
    logger.exception("order.notification.email_failed", error, { requestId, orderId: order.orderId });
    email = emailResult("failed", "email-not-sent");
  }

  const notifications = { email: { ...email, event: "order.created" } };
  try {
    await notificationAppender(order.orderId, buildNotificationHistory(notifications));
  } catch (error) {
    logger.exception("order.notification.audit_failed", error, { requestId, orderId: order.orderId });
  }

  return {
    notifications,
    warnings: email.warning ? ["email-not-sent"] : []
  };
}

class OrderCreationBusinessError extends Error {
  constructor(message, status = 400, details = undefined) {
    super(message);
    this.name = "OrderCreationBusinessError";
    this.status = status;
    this.details = details;
  }
}

export async function resolveOrderPayment(payload, { loadSettings = getCanonicalPaymentSettings } = {}) {
  const method = String(payload?.payment?.method ?? payload?.paymentMethod ?? "").trim();
  const settings = await loadSettings();
  const enabled = getEnabledPaymentMethods(settings);
  if (!enabled.length) {
    throw new OrderCreationBusinessError(PAYMENT_UNAVAILABLE_MESSAGE);
  }
  if (!method || !enabled.includes(method)) {
    throw new OrderCreationBusinessError(PAYMENT_METHOD_UNAVAILABLE_MESSAGE);
  }
  return {
    method,
    status: "pending",
    instructions: ""
  };
}

function summarizeOrderEmail(recipients) {
  if (!Array.isArray(recipients) || !recipients.length) return emailResult("failed", "email-not-sent");
  const customer = recipients.find(result => result.role === "customer");
  const relevant = customer && customer.warning !== "email-no-recipient" ? customer : recipients.find(result => result.role === "admin");
  return { ...(relevant ?? emailResult("pending", "notification-pending")), recipients };
}

async function getStoredNotifications(order) {
  try {
    const results = await emailDeliveryService.findResults("order.created", order.orderId);
    if (results.length) return { email: summarizeOrderEmail(results) };
  } catch {
    // Older orders and temporary audit outages still have the original history.
  }
  const history = Array.isArray(order?.notifications) ? order.notifications : [];
  const email = history.find((entry) => entry?.event === "order.created") ??
    history.find((entry) => entry?.type === "email" && !entry.event);
  if (!email) return { email: emailResult("pending", "notification-pending") };
  const state = email.status === "sent" ? "accepted" : email.status;
  return { email: emailResult(state, email.error ?? null, { ...(email.recipients ? { recipients: email.recipients } : {}) }) };
}

function buildCreateOrderResponse(order, { notifications, warnings = [], replay = false } = {}) {
  return {
    ok: true,
    orderId: order.orderId,
    accountMode: order.accountMode,
    idempotentReplay: replay,
    notifications,
    coupon: {
      code: order.couponCode,
      valid: Boolean(order.couponCode),
      discountAmount: order.discountAmount,
      discountPercent: order.discountPercent,
      ...(order.couponSnapshot ? { snapshot: order.couponSnapshot } : {}),
      reason: null
    },
    extraFillings: (order.items ?? []).flatMap((item) => {
      const extra = item.customization?.find((option) => option.groupKey === "extraFilling");
      return extra ? [{ name: item.name, quantity: item.quantity, extra }] : [];
    }),
    orderStatus: order.status,
    paymentStatus: order.paymentStatus ?? order.payment?.status ?? "pending",
    paymentExpiresAt: order.paymentExpiresAt ?? null,
    totals: {
      subtotal: order.subtotal,
      discountAmount: order.discountAmount,
      shippingCost: order.shippingCost,
      total: order.total
    },
    warnings: warnings.length ? warnings : undefined
  };
}

async function createOrderWithinTransaction({ payload, auth, idempotencyKey, requestFingerprint, session, quoteService }) {
  const managedCoupons = couponEngineEnabled();
  const orderIdentity = buildOrderIdentity(payload, auth);
  const customerEmailNormalized = normalizeCustomerEmail(payload, auth);
  const normalizedDelivery = normalizeDelivery(payload);
  const normalizedPayment = await resolveOrderPayment(payload);
  const marketingConsent = normalizeMarketingConsent(payload);
  const preliminaryDeliveryError = validateOrderFulfillment(normalizedDelivery, {
    advanceNoticeHours: DELIVERY_RULES.advanceNoticeHours
  });
  if (preliminaryDeliveryError) throw new OrderCreationBusinessError(preliminaryDeliveryError);

  const canonicalPhone = normalizePhone(payload?.customer?.phone);
  if (!canonicalPhone || canonicalPhone.length < 9) {
    throw new OrderCreationBusinessError("Invalid customer phone");
  }

  const canonicalItems = await calculateCanonicalOrderItems(payload.items, {
    productFinder: (id) => findProductById(id, { session }),
    verifyExtraFillingPrice: true
  });
  const requiresAdvancePayment = requiresAdvancePaymentForItems(canonicalItems);
  const preparationNoticeHours = getOrderPreparationNoticeHours(canonicalItems);
  const preparationDeliveryError = validateOrderFulfillment(normalizedDelivery, { advanceNoticeHours: preparationNoticeHours });
  if (preparationDeliveryError) throw new OrderCreationBusinessError(preparationDeliveryError);

  const canonicalPayload = { ...payload, items: canonicalItems };
  const normalizedShipping = await normalizeShipping(canonicalPayload, normalizedDelivery, quoteService);
  if (!normalizedShipping.quote.available) {
    throw new OrderCreationBusinessError(normalizedShipping.quote.message, 400, { code: normalizedShipping.quote.reason });
  }
  if (requiresAdvancePayment && normalizedPayment.method === "cash" && !DELIVERY_RULES.cashAllowedForAdvancePaymentOrders) {
    throw new OrderCreationBusinessError("Este pedido requiere pago anticipado y no permite pago en efectivo.");
  }

  if (managedCoupons) await lockCouponLifecycle(session);
  const subtotal = calculateItemsSubtotal(canonicalItems);
  const requestedCouponCode = getRequestedCouponCode(payload);
  if (requestedCouponCode === LEGACY_COUPON_CODE) throw new CouponError("Esta promoción ha finalizado.");
  if (requestedCouponCode && !managedCoupons) throw new CouponError("El motor de cupones está desactivado.", 409, "COUPON_ENGINE_DISABLED");
  const aliases = managedCoupons ? await resolveCouponIdentity({ email: customerEmailNormalized, accountEmail: auth?.email, phone: canonicalPhone, userId: orderIdentity.userId }, session) : [];
  const couponSnapshot = managedCoupons && requestedCouponCode
    ? await quoteManagedCoupon({ code: requestedCouponCode, items: canonicalItems, aliases, userId: orderIdentity.userId, session })
    : null;
  if (couponSnapshot && payload.couponQuote) {
    const { subtotalCents, eligibleCents, discountCents } = payload.couponQuote;
    if (subtotalCents !== Math.round(subtotal * 100) || eligibleCents !== couponSnapshot.eligibleCents || discountCents !== couponSnapshot.discountCents) {
      throw new CouponError("El descuento ha cambiado. Revisa el resumen del pedido.", 409, "COUPON_QUOTE_CHANGED");
    }
  }
  const discountAmount = (couponSnapshot?.discountCents ?? 0) / 100;
  const total = Number((subtotal - discountAmount + normalizedShipping.details.cost).toFixed(2));
  const orderId = `MLG-${randomUUID().slice(0, 8).toUpperCase()}`;
  const createdAt = new Date().toISOString();
  const paymentExpiresAt = paymentExpiresAtForOrder(normalizedPayment.method, createdAt);
  const { couponClaimToken, couponQuote, ...orderPayload } = payload;
  const order = {
    ...orderPayload,
    customer: { ...(payload.customer ?? {}), phone: canonicalPhone },
    ...orderIdentity,
    customerId: null,
    paymentConfirmedAt: null,
    customerEmailNormalized,
    items: canonicalItems,
    deliveryDate: normalizedDelivery.date,
    deliverySlot: normalizedDelivery.slot,
    deliveryType: normalizedDelivery.type,
    delivery: {
      ...(payload.delivery ?? {}),
      date: normalizedDelivery.date,
      slot: normalizedDelivery.slot,
      type: normalizedDelivery.type,
      postalCode: normalizedShipping.details.postalCode,
      city: normalizedDelivery.city,
      province: normalizedDelivery.province,
      country: normalizedDelivery.country,
      address: normalizedShipping.details.deliveryAddress ?? payload?.delivery?.address
    },
    payment: normalizedPayment,
    paymentMethod: normalizedPayment.method,
    paymentStatus: normalizedPayment.status,
    paymentExpiresAt,
    inventoryReleasedAt: null,
    cancellationReason: null,
    requiresAdvancePayment,
    preparationNoticeHours,
    shipping: normalizedShipping.details,
    shippingCost: normalizedShipping.details.cost,
    subtotal,
    couponCode: couponSnapshot?.code ?? null,
    couponSnapshot,
    discountAmount,
    discountType: couponSnapshot?.type ?? null,
    discountPercent: couponSnapshot?.type === "percent" ? couponSnapshot.value / 100 : 0,
    total,
    marketingConsent,
    promotions: undefined,
    orderId,
    idempotencyKey,
    requestFingerprint,
    createdAt,
    status: "nuevo",
    notifications: [],
    statusHistory: [{ status: "nuevo", at: createdAt, note: null, signature: null }]
  };

  await commitOrderUnitOfWork(order, { session, marketingConsent, emailWriter: sendOrderEmail });
  if (couponSnapshot) await reserveManagedCoupon(order, couponSnapshot, aliases, session);
  if (managedCoupons && order.paymentStatus === "paid") await rememberPaidOrder(order, session);
  return order;
}

export async function createOrder(req, res, { quoteService = calculateShippingQuote } = {}) {
  const payload = req.body;
  if (!payload?.customer?.fullName || !payload?.customer?.phone || !payload?.items?.length) {
    return res.status(400).json({ error: "Invalid order payload" });
  }

  const preliminaryDeliveryError = validateOrderFulfillment(normalizeDelivery(payload), {
    advanceNoticeHours: DELIVERY_RULES.advanceNoticeHours
  });
  if (preliminaryDeliveryError) {
    return res.status(400).json({ error: preliminaryDeliveryError });
  }

  let idempotencyKey;
  let requestFingerprint;
  let idempotencyRef;
  try {
    idempotencyKey = validateIdempotencyKey(
      req.get?.("Idempotency-Key") ?? req.headers?.["idempotency-key"]
    );
    requestFingerprint = buildOrderRequestFingerprint(payload, req.auth);
    idempotencyRef = safeIdempotencyReference(idempotencyKey);

    if (buildOrderIdentity(payload, req.auth).userId) await prepareNotifications();

    const result = await executeIdempotentOrderCreation({
      idempotencyKey,
      requestFingerprint,
      findExisting: findOrderByIdempotencyKey,
      runInTransaction: runMongoTransaction,
      createWithinTransaction: (session) => createOrderWithinTransaction({
        payload,
        auth: req.auth,
        idempotencyKey,
        requestFingerprint,
        session,
        quoteService
      })
    });

    if (result.replay) {
      res.setHeader?.("Idempotent-Replay", "true");
      const storedNotifications = await getStoredNotifications(result.order);
      const storedWarning = storedNotifications.email.warning;
      logger.info("order_idempotent_replay", {
        requestId: req.requestId,
        idempotencyRef,
        orderId: result.order.orderId,
        replay: true
      });
      return res.status(200).json(buildCreateOrderResponse(result.order, {
        notifications: storedNotifications,
        warnings: storedWarning && storedWarning !== "notification-pending" ? [storedWarning] : [],
        replay: true
      }));
    }

    logger.info("order_created", {
      requestId: req.requestId,
      idempotencyRef,
      orderId: result.order.orderId,
      replay: false
    });
    if (result.order.paymentExpiresAt) {
      logger.info("order.payment_reservation.created", {
        requestId: req.requestId,
        orderId: result.order.orderId,
        paymentExpiresAt: result.order.paymentExpiresAt,
        method: result.order.paymentMethod
      });
    }
    const { notifications, warnings } = await notifyPersistedOrder(result.order, {
      requestId: req.requestId
    });
    return res.status(201).json(buildCreateOrderResponse(result.order, {
      notifications,
      warnings,
      replay: false
    }));
  } catch (error) {
    if (error instanceof InvalidIdempotencyKeyError) {
      return res.status(400).json({ message: error.message, code: error.code });
    }
    if (error instanceof IdempotencyConflictError) {
      logger.warn("order_idempotency_conflict", {
        requestId: req.requestId,
        idempotencyRef,
        replay: false
      });
      return res.status(409).json({ message: error.message, code: error.code });
    }
    if (error instanceof RoutingProviderError) {
      return res.status(error.status).json({ message: error.message, code: error.code });
    }
    if (error instanceof OrderPricingError || error instanceof OrderStockError || error instanceof CouponError || error instanceof OrderCreationBusinessError) {
      const status = Number(error.status ?? (error instanceof OrderStockError ? 409 : 400));
      logger.warn("order_transaction_aborted", {
        requestId: req.requestId,
        idempotencyRef,
        reason: error.code ?? error.name,
        statusCode: status,
        replay: false
      });
      return res.status(status).json({
        message: error.message,
        code: error.code,
        ...(error.details ?? {})
      });
    }

    logger.exception("order_transaction_aborted", error, {
      requestId: req.requestId,
      idempotencyRef,
      replay: false
    });
    return res.status(503).json({ message: "No se pudo confirmar el pedido de forma atómica. Inténtalo de nuevo." });
  }
}

export async function listMyOrders(req, res) {
  try {
    const limit = parseLimit(req.query.limit, { fallback: 100, max: 200 });

    const orders = await listOrdersForCustomer({
      userId: req.auth?.sub,
      email: req.auth?.email,
      limit
    });

    return res.status(200).json({ orders });

  } catch (error) {
    return res.status(500).json({ error: error.message ?? "Unexpected error" });
  }
}

export async function listOrdersForAdmin(req, res) {
  try {
    const status = req.query.status;
    const limit = parseLimit(req.query.limit, { fallback: 100, max: 500 });

    const orders = await listOrders({
      status,
      limit
    });

    return res.status(200).json({ orders });

  } catch (error) {
    return res.status(500).json({ error: error.message ?? "Unexpected error" });
  }
}

export async function updateOrderStatusForAdmin(req, res) {
  try {
    const { orderId } = req.params;
    const { status, statusNote, deliverySignature } = req.body ?? {};

    if (!allowedStatuses.has(status)) {
      return res.status(400).json({ error: "Invalid status" });
    }

    if (status === "entregado" && (!deliverySignature || String(deliverySignature).trim().length < 3)) {
      return res.status(400).json({ error: "deliverySignature is required for delivered orders" });
    }

    const existing = await findOrderById(orderId);

    if (!existing) {
      return res.status(404).json({ error: "Order not found" });
    }

    if (existing.status === status) {
      return res.status(200).json({
        ok: true,
        order: existing,
        notifications: {
          email: emailResult("skipped", "status-unchanged")
        }
      });
    }

    const updated = await updateOrderStatus(orderId, status, {
      statusNote: statusNote ?? null,
      deliverySignature: status === "entregado"
        ? String(deliverySignature).trim()
        : null,
      updatedBy: req.auth?.email ?? "admin"
    }, {
      emailWriter: (order, options) => notifyCustomerOrderStatus(order, { status, statusNote }, options)
    });

    if (!updated) return res.status(409).json({ message: "El pedido cambió. Actualiza la lista antes de continuar." });

    const notifications = await notifyCustomerOrderStatus(updated, { status, statusNote });

    await appendOrderNotifications(orderId, buildNotificationHistory(notifications)).catch(error =>
      logger.exception("order.status.email_audit_failed", error, { orderId }));

    const refreshedOrder = await findOrderById(orderId);

    return res.status(200).json({
      ok: true,
      order: refreshedOrder ?? updated,
      notifications
    });

  } catch (error) {
    return res.status(500).json({ error: error.message ?? "Unexpected error" });
  }
}

export async function deleteOrderForAdmin(req, res) {
  try {
    const { orderId } = req.params;
    if (!orderId || String(orderId).trim().length < 4) {
      return res.status(400).json({ error: "Invalid order id" });
    }
    const deleted = await deleteOrderById(orderId);
    if (!deleted) return res.status(404).json({ error: "Order not found" });
    return res.status(200).json({ ok: true, deleted: true, orderId });
  } catch (error) {
    return res.status(500).json({ error: error.message ?? "Unexpected error" });
  }
}

export async function updateOrderPaymentForAdmin(req, res) {
  try {
    const { orderId } = req.params;
    const paymentStatus = String(req.body?.paymentStatus ?? "").trim();
    const notifyCustomer = Boolean(req.body?.notifyCustomer ?? true);
    const confirmOrder = paymentStatus === "paid" && req.body?.confirmOrder === true;
    const note = String(req.body?.note ?? "").trim();
    const allowed = new Set(["pending", "paid", "rejected", "refunded", "failed", "cancelled"]);
    if (!allowed.has(paymentStatus)) return res.status(400).json({ error: "Invalid paymentStatus" });
    const existing = await findOrderById(orderId);
    if (!existing) return res.status(404).json({ error: "Order not found" });
    if (existing.paymentStatus === paymentStatus || existing?.payment?.status === paymentStatus) {
      return res.status(200).json({ ok: true, order: existing, notifications: { email: emailResult("skipped", "payment-unchanged") } });
    }
    if (paymentStatus === "paid") {
      if (VOID_ORDER_STATUSES.includes(existing.status) || existing.inventoryReleasedAt) {
        return res.status(409).json({
          error: "No se puede marcar como pagado un pedido cancelado o con la reserva ya liberada.",
          code: "PAYMENT_NOT_CONFIRMABLE"
        });
      }
      if (isPaymentReservationExpired(existing)) {
        return res.status(409).json({
          error: "El plazo de pago ha vencido. Requiere revisión.",
          code: "PAYMENT_EXPIRED"
        });
      }
    }
    const updated = await updateOrderPayment(orderId, {
      status: paymentStatus,
      note,
      confirmedAt: paymentStatus === "paid" ? new Date().toISOString() : null
    }, { paymentUpdatedBy: req.auth?.email ?? "admin" }, { notifyCustomer, confirmOrder });
    if (!updated) {
      return res.status(409).json({
        error: "No se puede cambiar el pago de este pedido. Comprueba su estado o usa la recuperación administrativa.",
        code: "PAYMENT_NOT_CONFIRMABLE"
      });
    }
    const email = notifyCustomer && paymentStatus === "paid"
      ? await sendOperationalEmail("order.payment_confirmed", updated, {
        occurrence: updated.paymentConfirmedAt ?? updated.payment?.confirmedAt
      })
      : emailResult("skipped", "payment-not-notified");
    email.event = "order.payment_confirmed";
    await appendOrderNotifications(orderId, buildNotificationHistory({ email })).catch(error =>
      logger.exception("order.payment.email_audit_failed", error, { orderId }));
    return res.status(200).json({ ok: true, order: updated, notifications: { email } });
  } catch (error) {
    if (error instanceof PaymentNotConfirmableError) return res.status(409).json({ error: error.message, code: error.code });
    return res.status(500).json({ error: error.message ?? "Unexpected error" });
  }
}
