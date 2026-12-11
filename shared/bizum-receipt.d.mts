export const BIZUM_RECEIPT_NOTICE: string;

export function isPendingBizum(order: {
  payment?: { method?: string; status?: string };
  paymentMethod?: string;
  paymentStatus?: string;
  status?: string;
}): boolean;

export function buildBizumReceiptLinks(
  contact: { salesEmail: string; whatsappPhone: string },
  orderId?: string
): { email: string; whatsapp: string };
