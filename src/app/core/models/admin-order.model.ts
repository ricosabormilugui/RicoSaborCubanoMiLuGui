import { CouponSnapshot } from "./order.model";

export type AdminPaymentMethod = 'bizum' | 'bank_transfer' | 'cash';
export type AdminPaymentStatus = 'pending' | 'paid' | 'failed' | 'cancelled' | 'rejected' | 'refunded';

export type AdminOrderStatus = 'nuevo' | 'confirmado' | 'preparando' | 'listo' | 'enviado' | 'entregado' | 'cancelado' | 'anulado';

export interface AdminOrder {
  orderId: string;
  status: AdminOrderStatus;
  createdAt: string;
  updatedAt?: string;
  accountMode?: 'guest' | 'registered';
  customer?: {
    fullName?: string;
    phone?: string;
    email?: string;
  };
  items?: Array<{
    productId: string;
    name: string;
    description?: string;
    basePrice?: number;
    unitPrice: number;
    quantity: number;
    customization?: Array<{
      groupKey?: string;
      optionId?: string;
      label: string;
      value: string;
      priceModifier?: number;
      totalPriceModifier?: number;
    }>;
  }>;
  deliveryDate?: string;
  deliverySlot?: string;
  deliveryType?: "delivery" | "pickup";
  shipping?: {
    zoneId?: string;
    zoneName?: string;
    postalCode?: string;
    cost?: number;
    minimumOrder?: number;
    freeShippingFrom?: number;
    freeShippingApplied?: boolean;
  };
  shippingCost?: number;
  payment?: {
    method?: AdminPaymentMethod;
    status?: AdminPaymentStatus;
    instructions?: string;
  };
  paymentMethod?: AdminPaymentMethod;
  paymentStatus?: AdminPaymentStatus;
  requiresAdvancePayment?: boolean;
  paymentConfirmedAt?: string;
  paymentExpiresAt?: string | null;
  inventoryReleasedAt?: string | null;
  inventoryReleaseReason?: string | null;
  lastRecovery?: { at: string; mode: "paid" | "pending" };
  cancellationReason?: string | null;
  paymentExpiredAt?: string | null;
  notes?: string;
  subtotal?: number;
  couponCode?: string | null;
  couponSnapshot?: CouponSnapshot | null;
  promotions?: { firstOrderDiscount?: { code?: string; discountAmount?: number } };
  discountAmount?: number;
  discountType?: string | null;
  discountPercent?: number;
  taxAmount?: number;
  taxRate?: number;
  total?: number;
  statusHistory?: Array<{
    status: AdminOrderStatus;
    at: string;
    note?: string | null;
    signature?: string | null;
  }>;
  notifications?: Array<{
    type: 'email';
    status: 'sent' | 'failed';
    date: string;
    error?: string | null;
  }>;
}

export type OrderRecoveryMode = 'paid' | 'pending' | 'incident';

export interface OrderRecoveryInput {
  mode: OrderRecoveryMode;
  epoch: string;
  reason: string;
  paymentVerified: boolean;
  alreadyDelivered?: boolean;
  reference: string;
  allowCouponException: boolean;
}

export interface OrderRecoveryPreview {
  eligible: boolean;
  reason: string;
  evidence?: 'explicit' | 'historical';
  epoch?: string;
  delivery?: { type: 'pickup' | 'delivery'; date: string; slot: string };
  inventoryError?: string | null;
  deliveryError?: string | null;
  couponError?: string | null;
  coupon?: { code: string; restriction: string | null };
  pendingAllowed?: boolean;
  pendingDeadline?: string | null;
  recent?: Array<{ mode: OrderRecoveryMode; at: string; actor: string; reason: string; reference?: string; deliveryState?: string; inventory?: { action: string; reason?: string; discrepancy?: string } }>;
}

export interface OrderRecoveryResult {
  mode: OrderRecoveryMode;
  replayed: boolean;
  deliveryState?: 'sending' | 'processed' | 'review' | 'not_required';
}
