import { sendOrderStatusEmail } from "./email.service.js";
import { emailResult } from "./email-delivery.service.js";

const NOTIFY_STATUSES = new Set(["confirmado", "preparando", "listo", "enviado", "nuevo"]);

export async function notifyCustomerOrderStatus(order, { status, statusNote } = {}) {
  const nextStatus = status ?? order?.status;
  const email = NOTIFY_STATUSES.has(nextStatus)
    ? await sendOrderStatusEmail(order, { status: nextStatus, statusNote })
    : emailResult("skipped", "status-not-notified");
  return { email: { ...email, event: "order.status" } };
}
