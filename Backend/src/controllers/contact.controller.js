import { runMongoTransaction } from "../lib/mongo.js";
import { sendContactEmail } from "../services/email.service.js";
import { emailDeliveryService } from "../services/email-delivery.service.js";
import {
  appendContactNotifications,
  createContact,
  findContactByRequestId,
  findRecentDuplicateContact,
  updateContactLastNotifications
} from '../repositories/contacts.repository.js';
import { notifyContact } from '../services/contact-notification.service.js';
import { upsertCustomerFromContact } from '../repositories/customers.repository.js';
import { logger } from '../lib/logger.js';

export async function getContactEndpointStatus(_req, res) {
  return res.status(200).json({ ok: true, endpoint: "contact", methods: ["POST"] });
}

function normalizeText(value, fallback = 'No indicado') {
  const text = String(value ?? '').trim();
  return text || fallback;
}

function normalizePayload({ name, phone, email, message }) {
  return {
    name: normalizeText(name),
    phone: normalizeText(phone, ''),
    email: normalizeText(email, '').toLowerCase(),
    message: normalizeText(message, '(sin mensaje)')
  };
}

function normalizeNotificationShape(lastNotifications) {
  return {
    email: {
      sent: Boolean(lastNotifications?.email?.sent),
      warning: lastNotifications?.email?.warning ?? null,
      ...(lastNotifications?.email?.state ? { state: lastNotifications.email.state } : {})
    }
  };
}

async function duplicatedResponse(contact) {
  let notifications = normalizeNotificationShape(contact.lastNotifications);
  try {
    const [email] = await emailDeliveryService.findResults("contact.received", contact._id);
    if (email) notifications = { email };
  } catch {
    // Preserve the saved response when the email ledger is unavailable.
  }
  return {
    ok: true,
    duplicated: true,
    contactId: String(contact._id),
    notifications
  };
}

export async function sendContact(req, res) {
  try {
    const { name, phone, email, message, requestId, bypassContentDedup } = req.body ?? {};

    if (!String(name ?? '').trim() || !String(message ?? '').trim()) {
      return res.status(400).json({ ok: false, error: 'Datos incompletos' });
    }

    const normalizedRequestId = String(requestId ?? '').trim();
    if (!normalizedRequestId) {
      return res.status(400).json({ ok: false, error: 'requestId is required' });
    }

    const duplicatedByRequest = await findContactByRequestId(normalizedRequestId);
    if (duplicatedByRequest) {
      return res.status(200).json(await duplicatedResponse(duplicatedByRequest));
    }

    const normalized = normalizePayload({ name, phone, email, message });

    if (!bypassContentDedup) {
      const duplicatedByContent = await findRecentDuplicateContact({
        email: normalized.email,
        message: normalized.message
      });

      if (duplicatedByContent) {
        return res.status(200).json(await duplicatedResponse(duplicatedByContent));
      }
    }

    const now = new Date().toISOString();
    let contact;

    try {
      contact = await runMongoTransaction(async session => {
        const saved = await createContact({
          ...normalized,
          requestId: normalizedRequestId,
          status: 'nuevo',
          createdAt: now,
          updatedAt: now,
          messages: [
            {
              from: 'cliente',
              text: normalized.message,
              date: now
            }
          ],
          notifications: [],
          lastNotifications: null
        }, { session });
        await sendContactEmail({ contactId: String(saved._id), details: saved }, { session });
        return saved;
      });
    } catch (error) {
      if (error?.code === 11000) {
        const existing = await findContactByRequestId(normalizedRequestId);
        if (existing) {
          return res.status(200).json(await duplicatedResponse(existing));
        }
      }
      throw error;
    }

    await upsertCustomerFromContact(contact);

    const { notifications, notificationsAudit } = await notifyContact(contact);

    await appendContactNotifications(String(contact._id), notificationsAudit).catch(error =>
      logger.exception("contact.email_audit_failed", error, { contactId: String(contact._id) }));
    await updateContactLastNotifications(String(contact._id), notifications).catch(error =>
      logger.exception("contact.email_projection_failed", error, { contactId: String(contact._id) }));

    const anySent = notifications.email.sent;

    logger.info('contact.notify', {
      contactId: String(contact._id),
      channels: notifications,
      ok: anySent
    });

    return res.status(anySent ? 200 : 207).json({
      ok: anySent,
      contactId: String(contact._id),
      notifications
    });
  } catch (error) {
    logger.error('contact.submit.error', { error: error.message ?? 'Unexpected error' });
    return res.status(500).json({ ok: false, error: error.message ?? 'Unexpected error' });
  }
}
