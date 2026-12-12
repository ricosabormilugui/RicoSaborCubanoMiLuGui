export const BIZUM_RECEIPT_NOTICE = "Una vez realizado el pago por Bizum, envíanos el justificante por correo electrónico o WhatsApp, indicando tu número de pedido. Tu pedido quedará pendiente de confirmación hasta que verifiquemos el pago";

export function isPendingBizum(order) {
  return (order.payment?.method ?? order.paymentMethod) === "bizum"
    && (order.payment?.status ?? order.paymentStatus) === "pending"
    && order.status !== "cancelado"
    && order.status !== "anulado"
    && order.status !== "entregado";
}

export function buildBizumReceiptLinks({ salesEmail, whatsappPhone }, orderId) {
  const number = String(orderId ?? "").trim().replace(/^#+/, "");
  const reference = number ? ` correspondiente al pedido #${number}` : "";
  const subject = number ? `Justificante de pago Bizum — Pedido #${number}` : "Justificante de pago Bizum";
  const body = `Hola,\r\n\r\nAdjunto el justificante del pago por Bizum${reference}.\r\n\r\nGracias.`;
  const message = `Hola, adjunto el justificante del pago por Bizum${reference}`;
  const phone = String(whatsappPhone ?? "").replace(/\D/g, "");
  const email = String(salesEmail ?? "").trim();

  return {
    email: email ? `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}` : "",
    whatsapp: phone ? `https://wa.me/${phone}?text=${encodeURIComponent(message)}` : ""
  };
}
