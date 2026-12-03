import { upsertCustomerFromOrder } from "../repositories/customers.repository.js";
import { saveOrder } from "../repositories/orders.repository.js";
import { applyOrderStockAdjustments } from "../repositories/products.repository.js";
import { notifyOrderOwner } from "./user-notification.service.js";

export async function commitOrderUnitOfWork(order, {
  session,
  marketingConsent = false,
  customerUpserter = upsertCustomerFromOrder,
  stockAdjuster = applyOrderStockAdjustments,
  orderSaver = saveOrder,
  notificationWriter = notifyOrderOwner,
  emailWriter
} = {}) {
  const linkedCustomer = await customerUpserter(order, { marketingConsent, session });
  if (linkedCustomer?._id) order.customerId = String(linkedCustomer._id);

  await stockAdjuster(order.items, { session });
  await orderSaver(order, { session });
  await notificationWriter(order, { session });
  await emailWriter?.(order, { session });
  return order;
}
