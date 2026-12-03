import { sendContactEmail } from "./email.service.js";

export async function notifyContact(contact, { send = sendContactEmail } = {}) {
  const email = await send({
    contactId: String(contact._id),
    subject: "Nueva solicitud de contacto",
    details: contact
  });
  return {
    notifications: { email },
    notificationsAudit: [{
      type: "email", event: "contact.received", status: email.state, error: email.warning,
      deliveryId: email.deliveryId, date: new Date().toISOString()
    }]
  };
}
