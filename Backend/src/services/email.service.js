import { BRAND_CONFIG } from "../config/brand.config.js";
import { getSalesReplyTo } from "../config/contact.config.js";
import { emailDeliveryService } from "./email-delivery.service.js";
import { findPaymentSettingsDocument } from "../repositories/payment-settings.repository.js";
import { buildPaymentSettingsFromEnv, getCanonicalPaymentSettings } from "./payment-settings.service.js";
import {
  buildAdminOrderEmail,
  buildCustomerOrderEmail,
  buildOrderStatusEmail,
  buildPasswordResetEmail,
  buildOperationalEmail,
  escapeHtml
} from "./order-email.templates.js";

export function applyStagingEmailSafety(payload, env = process.env) {
  if (String(env.APP_ENV ?? "").trim().toLowerCase() !== "staging") {
    return payload;
  }

  const qaRecipient = String(env.STAGING_EMAIL_TO ?? "").trim();
  if (!qaRecipient) {
    throw new Error("Missing environment variable: STAGING_EMAIL_TO");
  }

  const subject = String(payload?.subject ?? "Mensaje");
  return {
    ...payload,
    to: [qaRecipient],
    cc: undefined,
    bcc: undefined,
    reply_to: qaRecipient,
    subject: subject.startsWith("[STAGING]") ? subject : `[STAGING] ${subject}`
  };
}

async function dispatchEmail(event, recipient, message, { delivery = emailDeliveryService, env = process.env, skip, singleAttempt, session } = {}) {
  const submit = descriptor => session ? delivery.enqueue(descriptor, session) : delivery.deliver(descriptor);
  const from = String(env.NOTIFY_EMAIL_FROM ?? "").trim();
  const staging = env.APP_ENV?.trim().toLowerCase() === "staging";
  const canRender = Boolean(recipient && from && env.RESEND_API_KEY?.trim() && (!staging || env.STAGING_EMAIL_TO?.trim()));
  let payload;
  if (!skip && canRender) {
    try {
      payload = applyStagingEmailSafety({ from, to: [recipient], ...await message() }, env);
    } catch {
      return submit({ ...event, recipient, failure: "email-content-unavailable" });
    }
  }
  return submit({ ...event, recipient, payload, skip, singleAttempt });
}

export async function sendOrderEmail(order, options = {}) {
  const env = options.env ?? process.env;
  const adminEmail = String(env.NOTIFY_EMAIL_TO ?? "").trim();
  const customerEmail = String(order.customer?.email ?? "").trim();
  let settings;
  const paymentSettings = () => settings ??= options.session
    ? findPaymentSettingsDocument({ session: options.session }).then(value => value ?? buildPaymentSettingsFromEnv(env))
    : (options.loadPaymentSettings ?? getCanonicalPaymentSettings)();
  const event = { event: "order.created", entityId: order.orderId };

  const sendAdmin = () => dispatchEmail({ ...event, role: "admin" }, adminEmail, async () => ({
      ...buildAdminOrderEmail(order, { paymentSettings: await paymentSettings() }),
      reply_to: customerEmail || undefined
    }), { ...options, skip: adminEmail ? undefined : "email-configuration" });
  const sendCustomer = () => dispatchEmail({ ...event, role: "customer" }, customerEmail, async () => ({
      ...buildCustomerOrderEmail(order, { paymentSettings: await paymentSettings() }),
      reply_to: getSalesReplyTo()
    }), options);
  return options.session ? [await sendAdmin(), await sendCustomer()] : Promise.all([sendAdmin(), sendCustomer()]);
}

function buildContactHtml({ name, phone, email, message }) {
  return `
    <h2>📩 Nueva solicitud web</h2>
    <p><b>Nombre:</b> ${escapeHtml(name)}</p>
    <p><b>Teléfono:</b> ${escapeHtml(phone || "—")}</p>
    <p><b>Email:</b> ${escapeHtml(email || "—")}</p>
    <hr/>
    <p><b>Mensaje:</b></p>
    <p>${escapeHtml(message).replaceAll("\n", "<br/>")}</p>
  `;
}

function buildContactText({ name, phone, email, message }) {
  return `📩 NUEVA SOLICITUD WEB

👤 Nombre: ${name}
📞 Teléfono: ${phone || "—"}
📧 Email: ${email || "—"}

📝 Mensaje:
${message}`;
}

export async function sendContactEmail({ subject, details, contactId } = {}, options = {}) {
  const env = options.env ?? process.env;
  const target = String(env.NOTIFY_EMAIL_TO ?? "").trim();
  const normalizedDetails = {
    name: String(details?.name ?? "No indicado"),
    phone: String(details?.phone ?? "").trim(),
    email: String(details?.email ?? "").trim(),
    message: String(details?.message ?? "")
  };
  return dispatchEmail({ event: "contact.received", entityId: contactId, role: "admin" }, target, () => ({
    subject: subject || "Nueva solicitud de contacto",
    text: buildContactText(normalizedDetails),
    html: buildContactHtml(normalizedDetails),
    reply_to: normalizedDetails.email || undefined
  }), { ...options, skip: target ? undefined : "email-configuration" });
}

export async function sendDirectEmail({ to, subject, text, html, replyTo, event, entityId, occurrence }, options = {}) {
  return dispatchEmail({ event, entityId, occurrence, role: "customer" }, String(to ?? "").trim(), () => ({
    reply_to: replyTo || undefined,
    subject: subject || `Mensaje · ${BRAND_CONFIG.name}`,
    text: String(text ?? ""),
    html: html || undefined
  }), options);
}

export async function sendPasswordResetEmail({ to, fullName, resetUrl, expiresInMinutes, userId, tokenHash } = {}) {
  const result = await sendDirectEmail({
    to,
    ...buildPasswordResetEmail({ fullName, resetUrl, expiresInMinutes }),
    replyTo: getSalesReplyTo(),
    event: "account.password_reset",
    entityId: userId,
    occurrence: tokenHash
  }, { singleAttempt: true });
  if (!result.sent) throw new Error(result.warning ?? "email-not-accepted");
  return result;
}

export async function sendOrderStatusEmail(order, { status, statusNote, event, occurrence } = {}, options = {}) {
  return dispatchEmail({
    event: event ?? "order.status", entityId: order.orderId,
    occurrence: occurrence ?? order.statusHistory?.length ?? 0, role: "customer"
  }, String(order?.customer?.email ?? "").trim(), () => ({
    ...buildOrderStatusEmail(order, { status, statusNote }),
    reply_to: getSalesReplyTo()
  }), options);
}

export function sendOperationalEmail(kind, entity, options = {}) {
  const recipient = String(entity.customer?.email ?? entity.email ?? "").trim();
  return dispatchEmail({
    event: kind, entityId: entity.orderId ?? entity._id, occurrence: options.occurrence, role: "customer"
  }, recipient, () => ({
    ...buildOperationalEmail(kind, entity),
    reply_to: getSalesReplyTo()
  }), options);
}
