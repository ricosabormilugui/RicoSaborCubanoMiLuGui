import { runMongoTransaction } from "../lib/mongo.js";
import { createHash, randomUUID } from "node:crypto";
import { emailResult } from "../services/email-delivery.service.js";
import { logger } from "../lib/logger.js";
import {
  addContactReply,
  appendContactNotifications,
  findContactById,
  listContacts,
  markContactAsRead
} from "../repositories/contacts.repository.js";
import { sendDirectEmail } from "../services/email.service.js";
import { BRAND_CONFIG } from "../config/brand.config.js";

function serializeContact(contact) {
  if (!contact) return null;

  return {
    ...contact,
    id: String(contact._id),
    _id: undefined
  };
}

export async function listContactsForAdmin(req, res) {
  try {
    const status = String(req.query.status ?? "").trim();
    const search = String(req.query.search ?? "").trim();
    const limit = req.query.limit ? Number(req.query.limit) : 100;

    const contacts = await listContacts({
      status: status || undefined,
      search: search || undefined,
      limit: Number.isFinite(limit) ? Math.min(limit, 300) : 100
    });

    return res.status(200).json({ contacts: contacts.map(serializeContact) });
  } catch (error) {
    logger.error("contacts.admin.list.failed", { error: error.message ?? "Unexpected error" });
    return res.status(500).json({ error: error.message ?? "Unexpected error" });
  }
}

export async function getContactForAdmin(req, res) {
  try {
    const { id } = req.params;
    let contact = await markContactAsRead(id);

    if (!contact) {
      contact = await findContactById(id);
    }

    if (!contact) {
      return res.status(404).json({ error: "Contact not found" });
    }

    return res.status(200).json({ contact: serializeContact(contact) });
  } catch (error) {
    return res.status(500).json({ error: error.message ?? "Unexpected error" });
  }
}

export async function replyContactForAdmin(req, res) {
  try {
    const { id } = req.params;
    const { message, sendEmail } = req.body ?? {};
    const replyText = String(message ?? "").trim();

    if (!replyText) {
      return res.status(400).json({ error: "message is required" });
    }

    const existing = await findContactById(id);
    if (!existing) {
      return res.status(404).json({ error: "Contact not found" });
    }

    const key = String(req.get("Idempotency-Key") ?? "").trim();
    if (key.length > 200) return res.status(400).json({ error: "Invalid idempotency key" });
    const date = new Date();
    const sendCopy = Boolean(sendEmail);
    const occurrence = key ? createHash("sha256").update(key).digest("hex") : randomUUID();
    const cutoff = new Date(date.getTime() - 120_000).toISOString();
    const messageToSave = { from: "admin", text: replyText, date: date.toISOString(), emailEventId: occurrence, sendCopy };
    const duplicate = key
      ? { emailEventId: occurrence }
      : { from: "admin", emailEventId: { $exists: true }, text: replyText, sendCopy, date: { $gte: cutoff } };
    const replyEmail = (contact, message, options) => sendDirectEmail({
      to: contact.email,
      subject: `Respuesta a tu solicitud · ${BRAND_CONFIG.name}`,
      text: message.text,
      event: "contact.reply",
      entityId: String(contact._id),
      occurrence: message.emailEventId
    }, options);
    const updated = await runMongoTransaction(async session => {
      const saved = await addContactReply(id, messageToSave, duplicate, { session });
      if (saved && sendCopy) await replyEmail(saved, messageToSave, { session });
      return saved;
    });
    const savedContact = updated ?? await findContactById(id);
    if (!savedContact) return res.status(404).json({ error: "Contact not found" });
    const messageSaved = updated ? messageToSave : [...(savedContact.messages ?? [])].reverse().find(item =>
      key ? item.emailEventId === occurrence
        : item.emailEventId && item.from === "admin" && item.text === replyText && item.sendCopy === sendCopy && item.date >= cutoff
    );
    if (!messageSaved || messageSaved.text !== replyText || messageSaved.sendCopy !== sendCopy) {
      return res.status(409).json({ error: "Idempotency key already used for a different reply" });
    }

    const email = sendCopy
      ? await replyEmail(savedContact, messageSaved)
      : emailResult("skipped", "disabled");
    if (updated) {
      await appendContactNotifications(id, [{
        type: "email", event: "contact.reply", status: email.state, error: email.warning,
        deliveryId: email.deliveryId, date: new Date().toISOString()
      }]).catch(error => logger.exception("contact.reply.email_audit_failed", error, { contactId: id }));
    }

    const refreshed = updated ? await findContactById(id) : savedContact;
    return res.status(200).json({
      ok: true,
      contact: serializeContact(refreshed ?? savedContact),
      notifications: { email }
    });
  } catch (error) {
    return res.status(500).json({ error: error.message ?? "Unexpected error" });
  }
}
