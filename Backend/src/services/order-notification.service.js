import { sendOrderStatusEmail } from "./email.service.js";
import { emailResult } from "./email-delivery.service.js";

export async function notifyCustomerOrderStatus(order, { status = order.status, statusNote } = {}, options = {}) {
  const cancelled = status === "cancelado" || status === "anulado";
  const pickup = (order.deliveryType ?? order.delivery?.type) === "pickup";
  const shouldNotify = ["confirmado", "enviado"].includes(status) || cancelled || (status === "listo" && pickup);
  const note = cancelled && order.cancellationReason !== "payment_expired"
    ? String(statusNote ?? "").trim() || "El pedido fue cancelado por administración."
    : statusNote;
  const email = shouldNotify
    ? await sendOrderStatusEmail(order, {
      status, statusNote: note,
      ...(cancelled ? { occurrence: order.inventoryReleasedAt ?? order.statusHistory?.length } : {})
    }, options)
    : emailResult("skipped", "status-not-notified");
  return { email: { ...email, event: "order.status" } };
}
