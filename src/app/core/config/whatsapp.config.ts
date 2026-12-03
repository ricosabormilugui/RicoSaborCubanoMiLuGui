import contactConfig from '../../../../shared/contact.config.json';
import { BRAND_CONFIG } from './brand.config';

const BUSINESS_PHONE = contactConfig.whatsappPhone;
const DEFAULT_CONTACT_MESSAGE = `Hola, quiero hacer una consulta a ${BRAND_CONFIG.name} sobre un producto o pedido.`;

export function buildWhatsAppContactUrl(message = DEFAULT_CONTACT_MESSAGE): string {
  const text = String(message ?? '').trim();
  return `https://wa.me/${BUSINESS_PHONE}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
}

export function buildWhatsAppCustomerUrl(phone?: string | null): string | null {
  const digits = String(phone ?? '').replace(/\D/g, '');
  return /^[1-9]\d{9,14}$/.test(digits) ? `https://wa.me/${digits}` : null;
}
