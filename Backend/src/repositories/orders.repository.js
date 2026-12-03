import { sendOperationalEmail, sendOrderStatusEmail } from "../services/email.service.js";
import { hasLegacyCoupon } from "../config/coupons.config.js";
import { changeRedemption, couponRedemptions, lockCouponLifecycle } from "./coupons.repository.js";
import { acceptsPaidCount, countPaidOrders, couponEligibility, couponEngineEnabled, rememberPaidOrder, revokeOrderRewards, rewardCompletedOrder } from "../services/coupons.service.js";
import { ensureIndexes, getCollection, runMongoTransaction } from "../lib/mongo.js";
import { prepareNotifications } from "./notifications.repository.js";
import { notifyOrderOwner } from "../services/user-notification.service.js";
import { VOID_ORDER_STATUSES, voidOrderAndReleaseInventory, wasOrderPaid } from "../services/order-inventory.service.js";
import { logger } from "../lib/logger.js";

function getOrdersCollectionName() {
  return process.env.MONGODB_ORDERS_COLLECTION ?? process.env.ORDERS_COLLECTION ?? "orders";
}

let ensureOrderIndexesPromise;

async function getOrdersCollection() {
  const collectionName = getOrdersCollectionName();
  const collection = await getCollection(collectionName);

  if (!ensureOrderIndexesPromise) {
    ensureOrderIndexesPromise = (async () => {
      await ensureIndexes(collection, [
        { keys: { orderId: 1 }, options: { name: "orderId_unique", unique: true } },
        {
          keys: { idempotencyKey: 1 },
          options: {
            name: "orders_idempotencyKey_unique",
            unique: true,
            partialFilterExpression: { idempotencyKey: { $type: "string" } }
          }
        },
        { keys: { createdAt: -1 }, options: { name: "orders_createdAt" } },
        { keys: { status: 1, createdAt: -1 }, options: { name: "orders_status_createdAt" } },
        { keys: { paymentStatus: 1, createdAt: -1 }, options: { name: "orders_paymentStatus_createdAt" } },
        {
          keys: { paymentStatus: 1, paymentExpiresAt: 1 },
          options: {
            name: "orders_pending_payment_expiry",
            partialFilterExpression: {
              paymentStatus: "pending",
              paymentExpiresAt: { $type: "string" }
            }
          }
        }
      ], { collectionName });

      const indexes = await collection.indexes();
      const idempotencyIndex = indexes.find((index) => index.name === "orders_idempotencyKey_unique");
      if (
        idempotencyIndex?.unique !== true
        || idempotencyIndex?.key?.idempotencyKey !== 1
        || idempotencyIndex?.partialFilterExpression?.idempotencyKey?.$type !== "string"
      ) {
        throw new Error("Required unique partial idempotency index is not active on orders");
      }
    })();
  }

  await ensureOrderIndexesPromise;
  return collection;
}

export async function saveOrder(order, { session } = {}) {
  const collection = await getOrdersCollection();
  await collection.insertOne(order, { session });
}

export async function findOrderByIdempotencyKey(idempotencyKey, { session } = {}) {
  const collection = await getOrdersCollection();
  return collection.findOne({ idempotencyKey }, { session });
}

export async function listOrders({ status, limit = 100 } = {}) {
  const collection = await getOrdersCollection();
  const query = status ? { status } : {};

  return collection
    .find(query)
    .sort({ createdAt: -1 })
    .limit(limit)
    .toArray();
}

export async function listOrdersForCustomer({ userId, email, limit = 100 } = {}) {
  const collection = await getOrdersCollection();
  const normalizedEmail = String(email ?? "").trim().toLowerCase();
  const clauses = [];

  if (userId) clauses.push({ userId });
  if (normalizedEmail) clauses.push({ customerEmailNormalized: normalizedEmail });

  if (!clauses.length) return [];

  return collection
    .find({ $or: clauses })
    .sort({ createdAt: -1 })
    .limit(limit)
    .toArray();
}

export async function findOrderById(orderId) {
  const collection = await getOrdersCollection();
  return collection.findOne({ orderId });
}

export async function linkGuestOrdersByEmailToUser(email, userId) {
  const collection = await getOrdersCollection();
  const normalizedEmail = String(email ?? "").trim().toLowerCase();
  if (!normalizedEmail) return 0;

  const result = await collection.updateMany(
    {
      customerEmailNormalized: normalizedEmail,
      accountMode: "guest",
      $or: [{ userId: { $exists: false } }, { userId: null }, { userId: "" }]
    },
    {
      $set: {
        accountMode: "registered",
        userId,
        updatedAt: new Date().toISOString(),
        linkedByEmailAt: new Date().toISOString()
      }
    }
  );

  return result.modifiedCount;
}

export async function updateOrderStatus(orderId, nextStatus, metadata = {}, {
  collectionProvider = getOrdersCollection,
  prepare = prepareNotifications,
  runTransaction = runMongoTransaction,
  notificationWriter = notifyOrderOwner,
  emailWriter
} = {}) {
  const collection = await collectionProvider();
  await prepare();

  if (VOID_ORDER_STATUSES.includes(nextStatus)) {
    const released = await voidOrderAndReleaseInventory(orderId, {
      reason: metadata.releaseReason ?? "admin_cancelled",
      nextStatus,
      statusNote: metadata.statusNote ?? null,
      updatedBy: metadata.updatedBy ?? "admin",
      extraSet: {
        ...(metadata.statusNote ? { statusNote: metadata.statusNote } : {}),
        ...(metadata.deliverySignature ? { deliverySignature: metadata.deliverySignature } : {}),
        updatedBy: metadata.updatedBy ?? "admin"
      },
      collection,
      runTransaction,
      emailWriter
    });
    if (released) {
      await notificationWriter(released, { session: undefined });
      return released;
    }
  }

  return runTransaction(async session => {
    const reward = couponEngineEnabled() && nextStatus === "entregado";
    if (reward) await lockCouponLifecycle(session);
    const now = new Date().toISOString();
    const result = await collection.findOneAndUpdate(
      {
        orderId, status: { $ne: nextStatus },
        $nor: [{ status: "cancelado", $or: [{ cancellationReason: "payment_expired" }, { inventoryReleaseReason: "payment_expired" }, { updatedBy: "scheduler", paymentExpiredAt: { $type: "string" } }] }]
      },
      {
        $set: {
          status: nextStatus,
          ...metadata,
          updatedAt: now
        },
        $push: {
          statusHistory: {
            status: nextStatus,
            at: now,
            note: metadata?.statusNote ?? null,
            signature: metadata?.deliverySignature ?? null
          }
        }
      },
      { returnDocument: "after", session }
    );

    if (result && reward) await rewardCompletedOrder(result, session);
    if (result) {
      await notificationWriter(result, { session });
      await emailWriter?.(result, { session });
    }
    return result;
  });
}

export async function appendOrderNotifications(orderId, notifications = []) {
  if (!Array.isArray(notifications) || !notifications.length) {
    return;
  }

  const collection = await getOrdersCollection();
  await collection.updateOne(
    { orderId },
    {
      $push: {
        notifications: {
          $each: notifications
        }
      },
      $set: {
        updatedAt: new Date().toISOString()
      }
    }
  );
}

export async function deleteOrderById(orderId) {
  const collection = await getOrdersCollection();
  await voidOrderAndReleaseInventory(orderId, {
    reason: "admin_deleted",
    nextStatus: "cancelado",
    collection,
    runTransaction: runMongoTransaction,
    updatedBy: "admin"
  });
  if (couponEngineEnabled()) {
    return runMongoTransaction(async (session) => {
      await lockCouponLifecycle(session);
      const existing = await collection.findOne({ orderId }, { session });
      if (wasOrderPaid(existing)) await rememberPaidOrder(existing, session);
      const deleted = await collection.deleteOne({ orderId }, { session });
      return deleted.deletedCount > 0;
    });
  }
  const result = await collection.deleteOne({ orderId });
  return result.deletedCount > 0;
}

export class PaymentNotConfirmableError extends Error {
  constructor(message, code = "PAYMENT_NOT_CONFIRMABLE") {
    super(message);
    this.name = "PaymentNotConfirmableError";
    this.status = 409;
    this.code = code;
  }
}

export async function confirmOrderPayment(orderId, paymentUpdate = {}, metadata = {}, { now = new Date(), notifyCustomer = false, confirmOrder = false } = {}) {
  const collection = await getOrdersCollection();
  const nowIso = now.toISOString();
  return runMongoTransaction(async (session) => {
    const managedCoupons = couponEngineEnabled();
    if (managedCoupons) await lockCouponLifecycle(session);
    const previous = confirmOrder && paymentUpdate.status === "paid"
      ? await collection.findOne({ orderId, status: "nuevo" }, { session, projection: { _id: 1 } })
      : null;
    const combined = Boolean(previous);
    const confirmedAt = paymentUpdate.confirmedAt ?? nowIso;
    const result = await collection.findOneAndUpdate(
      {
        orderId,
        ...(combined ? { status: "nuevo" } : {}),
        inventoryReleasedAt: null,
        status: { $nin: VOID_ORDER_STATUSES },
        $and: [
          {
            $or: [
              { paymentExpiresAt: null },
              { paymentExpiresAt: { $gt: nowIso } }
            ]
          },
          {
            $or: [
              { paymentStatus: "pending" },
              { "payment.status": "pending" }
            ]
          }
        ]
      },
      {
        $set: {
          "payment.status": paymentUpdate.status,
          paymentStatus: paymentUpdate.status,
          ...(paymentUpdate.note ? { "payment.note": paymentUpdate.note } : {}),
          ...(paymentUpdate.confirmedAt ? { "payment.confirmedAt": paymentUpdate.confirmedAt, paymentConfirmedAt: paymentUpdate.confirmedAt } : {}),
          ...metadata,
          ...(combined ? { status: "confirmado", paymentOrderConfirmedAt: confirmedAt,
            paymentConfirmedAt: confirmedAt, "payment.confirmedAt": confirmedAt } : {}),
          updatedAt: nowIso
        },
        ...(combined ? { $push: { statusHistory: { status: "confirmado", at: confirmedAt, note: null, signature: null } } } : {})
      },
      { returnDocument: "after", session }
    );
    if (result && paymentUpdate.status === "paid") {
      if (managedCoupons || result.couponSnapshot || result.lastRecovery?.couponRedemption || hasLegacyCoupon(result)) {
        const redemptions = await couponRedemptions();
        const redemption = await redemptions.findOne({ _id: orderId, state: "reserved" }, { session });
        if ((!redemption && (result.couponSnapshot || result.lastRecovery?.couponRedemption)) || (redemption && !redemption.migration && ["first", "second"].includes(couponEligibility(redemption.snapshot)) &&
          !acceptsPaidCount(couponEligibility(redemption.snapshot), await countPaidOrders(redemption.aliases, session, orderId)))) {
          throw new PaymentNotConfirmableError("La reserva del cupón ya no permite confirmar el pago.");
        }
        if (redemption) await changeRedemption(orderId, "consumed", session);
      }
      if (managedCoupons || result.couponSnapshot || result.lastRecovery) await rememberPaidOrder(result, session);
      if (managedCoupons) await rewardCompletedOrder(result, session);
      if (combined) await notifyOrderOwner(result, { session });
      if (notifyCustomer) await sendOperationalEmail("order.payment_confirmed", result, {
        session, occurrence: result.paymentConfirmedAt ?? result.payment?.confirmedAt
      });
    }
    if (result) {
      logger.info("order.payment.confirmed", { orderId });
    }
    return result;
  });
}

export async function updateOrderPayment(orderId, paymentUpdate = {}, metadata = {}, options = {}) {
  if (paymentUpdate.status === "paid") {
    return confirmOrderPayment(orderId, paymentUpdate, metadata, options);
  }
  const collection = await getOrdersCollection();
  const now = new Date().toISOString();
  const update = (session) => collection.findOneAndUpdate(
    { orderId, $nor: [{ status: "cancelado", $or: [{ cancellationReason: "payment_expired" }, { inventoryReleaseReason: "payment_expired" }, { updatedBy: "scheduler", paymentExpiredAt: { $type: "string" } }] }] },
    {
      $set: {
        "payment.status": paymentUpdate.status,
        paymentStatus: paymentUpdate.status,
        ...(paymentUpdate.note ? { "payment.note": paymentUpdate.note } : {}),
        ...(paymentUpdate.confirmedAt ? { "payment.confirmedAt": paymentUpdate.confirmedAt, paymentConfirmedAt: paymentUpdate.confirmedAt } : {}),
        ...metadata,
        updatedAt: now
      }
    },
    { returnDocument: "after", session }
  );

  if (!couponEngineEnabled() || !["cancelled", "refunded"].includes(paymentUpdate.status)) return update();

  return runMongoTransaction(async (session) => {
    await lockCouponLifecycle(session);
    const order = await update(session);
    if (order) await revokeOrderRewards(orderId, now, session);
    return order;
  });
}

export async function listExpiredPendingPaymentOrders({ now = new Date(), limit = 50 } = {}) {
  const collection = await getOrdersCollection();
  const nowIso = now.toISOString();
  return collection.find({
    paymentStatus: "pending",
    paymentExpiresAt: { $lte: nowIso, $type: "string" },
    status: { $nin: VOID_ORDER_STATUSES },
    inventoryReleasedAt: null
  }).project({ orderId: 1 }).limit(limit).toArray();
}

export async function expirePaymentReservation(orderId, { now = new Date(), queueEmails = false } = {}) {
  const collection = await getOrdersCollection();
  const nowIso = now.toISOString();
  const expired = await voidOrderAndReleaseInventory(orderId, {
    reason: "payment_expired",
    nextStatus: "cancelado",
    nextPaymentStatus: "cancelled",
    extraFilter: {
      paymentStatus: "pending",
      paymentExpiresAt: { $lte: nowIso }
    },
    extraSet: { paymentExpiredAt: nowIso },
    statusNote: "pago no recibido dentro del plazo",
    updatedBy: "scheduler",
    collection,
    runTransaction: runMongoTransaction,
    emailWriter: queueEmails ? async (order, { session }) => {
      const occurrence = order.inventoryReleasedAt;
      await sendOrderStatusEmail(order, { status: "cancelado", event: "order.expired", occurrence }, { session });
    } : undefined,
    now
  });
  if (expired) {
    logger.info("order.payment_reservation.expired", { orderId });
  }
  return expired;
}


const ACTIVE_ORDER_STATUSES = ["nuevo", "confirmado", "preparando", "listo", "enviado"];

function getStartOfMonthIso(date = new Date()) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)).toISOString();
}

function getDaysAgoIso(days, date = new Date()) {
  const start = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  start.setUTCDate(start.getUTCDate() - Math.max(0, Number(days) - 1));
  return start.toISOString();
}

function normalizeFacetArray(result, key) {
  return Array.isArray(result?.[key]) ? result[key] : [];
}

export async function getAdminDashboardMetrics({ days = 14 } = {}) {
  const collection = await getOrdersCollection();
  const now = new Date();
  const monthStart = getStartOfMonthIso(now);
  const chartStart = getDaysAgoIso(days, now);

  const [result = {}] = await collection
    .aggregate([
      {
        $facet: {
          summary: [
            {
              $group: {
                _id: null,
                totalOrders: { $sum: 1 },
                pendingOrders: { $sum: { $cond: [{ $in: ["$status", ACTIVE_ORDER_STATUSES] }, 1, 0] } },
                pendingPaymentOrders: {
                  $sum: {
                    $cond: [
                      { $eq: [{ $ifNull: ["$payment.status", "$paymentStatus"] }, "pending"] },
                      1,
                      0
                    ]
                  }
                },
                totalSales: {
                  $sum: {
                    $cond: [
                      { $not: [{ $in: ["$status", VOID_ORDER_STATUSES] }] },
                      { $ifNull: ["$total", 0] },
                      0
                    ]
                  }
                },
                monthSales: {
                  $sum: {
                    $cond: [
                      {
                        $and: [
                          { $not: [{ $in: ["$status", VOID_ORDER_STATUSES] }] },
                          { $gte: ["$createdAt", monthStart] }
                        ]
                      },
                      { $ifNull: ["$total", 0] },
                      0
                    ]
                  }
                },
                validOrders: { $sum: { $cond: [{ $not: [{ $in: ["$status", VOID_ORDER_STATUSES] }] }, 1, 0] } }
              }
            },
            {
              $project: {
                _id: 0,
                totalOrders: 1,
                pendingOrders: 1,
                pendingPaymentOrders: 1,
                totalSales: { $round: ["$totalSales", 2] },
                monthSales: { $round: ["$monthSales", 2] },
                averageTicket: {
                  $round: [
                    { $cond: [{ $gt: ["$validOrders", 0] }, { $divide: ["$totalSales", "$validOrders"] }, 0] },
                    2
                  ]
                }
              }
            }
          ],
          ordersByStatus: [
            { $group: { _id: "$status", count: { $sum: 1 } } },
            { $project: { _id: 0, status: { $ifNull: ["$_id", "sin_estado"] }, count: 1 } },
            { $sort: { count: -1 } }
          ],
          paymentMethods: [
            { $match: { status: { $nin: VOID_ORDER_STATUSES } } },
            { $group: { _id: { $ifNull: ["$payment.method", "$paymentMethod"] }, count: { $sum: 1 }, sales: { $sum: { $ifNull: ["$total", 0] } } } },
            { $project: { _id: 0, method: { $ifNull: ["$_id", "sin_metodo"] }, count: 1, sales: { $round: ["$sales", 2] } } },
            { $sort: { count: -1 } }
          ],
          shippingZones: [
            { $match: { status: { $nin: VOID_ORDER_STATUSES } } },
            {
              $group: {
                _id: {
                  $cond: [
                    { $eq: ["$deliveryType", "pickup"] },
                    "Recogida",
                    { $ifNull: ["$shipping.zoneName", "Sin zona"] }
                  ]
                },
                count: { $sum: 1 },
                sales: { $sum: { $ifNull: ["$total", 0] } }
              }
            },
            { $project: { _id: 0, zone: "$_id", count: 1, sales: { $round: ["$sales", 2] } } },
            { $sort: { count: -1 } },
            { $limit: 8 }
          ],
          topProducts: [
            { $match: { status: { $nin: VOID_ORDER_STATUSES } } },
            { $unwind: "$items" },
            {
              $group: {
                _id: { $ifNull: ["$items.name", "$items.productId"] },
                quantity: { $sum: { $ifNull: ["$items.quantity", 0] } },
                sales: { $sum: { $multiply: [{ $ifNull: ["$items.unitPrice", 0] }, { $ifNull: ["$items.quantity", 0] }] } }
              }
            },
            { $match: { _id: { $ne: null } } },
            { $project: { _id: 0, name: "$_id", quantity: 1, sales: { $round: ["$sales", 2] } } },
            { $sort: { quantity: -1, sales: -1 } },
            { $limit: 6 }
          ],
          topCategories: [
            { $match: { status: { $nin: VOID_ORDER_STATUSES } } },
            { $unwind: "$items" },
            {
              $project: {
                category: { $ifNull: ["$items.categoryName", { $ifNull: ["$items.category", "$items.productCategory"] }] },
                quantity: { $ifNull: ["$items.quantity", 0] },
                lineSales: { $multiply: [{ $ifNull: ["$items.unitPrice", 0] }, { $ifNull: ["$items.quantity", 0] }] }
              }
            },
            { $match: { category: { $type: "string", $ne: "" } } },
            { $group: { _id: "$category", quantity: { $sum: "$quantity" }, sales: { $sum: "$lineSales" } } },
            { $project: { _id: 0, category: "$_id", quantity: 1, sales: { $round: ["$sales", 2] } } },
            { $sort: { quantity: -1, sales: -1 } },
            { $limit: 6 }
          ],
          salesByDay: [
            { $match: { status: { $nin: VOID_ORDER_STATUSES }, createdAt: { $gte: chartStart } } },
            { $project: { day: { $substr: ["$createdAt", 0, 10] }, total: { $ifNull: ["$total", 0] } } },
            { $group: { _id: "$day", sales: { $sum: "$total" }, orders: { $sum: 1 } } },
            { $project: { _id: 0, day: "$_id", sales: { $round: ["$sales", 2] }, orders: 1 } },
            { $sort: { day: 1 } }
          ]
        }
      }
    ])
    .toArray();

  return {
    summary: normalizeFacetArray(result, "summary")[0] ?? {
      totalOrders: 0,
      pendingOrders: 0,
      pendingPaymentOrders: 0,
      totalSales: 0,
      monthSales: 0,
      averageTicket: 0
    },
    ordersByStatus: normalizeFacetArray(result, "ordersByStatus"),
    paymentMethods: normalizeFacetArray(result, "paymentMethods"),
    shippingZones: normalizeFacetArray(result, "shippingZones"),
    topProducts: normalizeFacetArray(result, "topProducts"),
    topCategories: normalizeFacetArray(result, "topCategories"),
    salesByDay: normalizeFacetArray(result, "salesByDay")
  };
}
