import { Injectable, inject } from '@angular/core';
import { resolveApiBaseUrl } from '../config/api.config';
import { CouponCapabilities } from './coupon-capabilities.service';
import { CustomerCouponSummary } from '../models/admin-customer.model';
import { AdminAuthService } from './admin-auth.service';

export type CouponEligibility = 'all' | 'first' | 'second' | 'returning' | 'specific';
export type CouponAssignmentMode = 'general' | 'manual' | 'automatic';

export interface CouponAssignment {
  _id: string;
  code: string;
  customerId: string;
  customerName?: string | null;
  createdAt: string;
  expiresAt: string | null;
  revokedAt?: string;
  sourceOrderId?: string;
  usage?: Partial<Record<'reserved' | 'consumed' | 'released', number>>;
}

export interface CouponDefinition {
  code: string;
  type: 'percent' | 'fixed';
  value: number;
  enabled: boolean;
  startsAt: string | null;
  endsAt: string | null;
  minimumSubtotalCents: number;
  maxUses: number | null;
  maxUsesPerCustomer: number | null;
  firstOrderOnly: boolean;
  eligibility?: CouponEligibility;
  assignmentMode?: CouponAssignmentMode;
  assignmentDays?: number | null;
  allowSaleItems: boolean;
  productIds: string[];
  categories: string[];
}

export interface AdminCoupon extends CouponDefinition {
  archivedAt: string | null;
  readOnly?: boolean;
}

export interface CouponUsage {
  reserved: number;
  consumed: number;
  released: number;
  discountCents: number;
}

export interface CouponSummary extends CouponUsage, CouponCapabilities {
  enabledInWindow: number;
}

export interface CustomerCouponOption {
  code: string;
  type: CouponDefinition['type'];
  value: number;
  assignmentDays?: number | null;
  reason: string | null;
}

export function formatCouponValue(type: CouponDefinition['type'], value: number): string {
  return type === 'percent' ? (value / 100).toLocaleString('es-ES') + ' %'
    : (value / 100).toLocaleString('es-ES', { style: 'currency', currency: 'EUR' });
}

export function couponAssignmentMessage(row: CouponAssignment, name?: string | null): string {
  const greeting = name?.trim() ? `Hola, ${name.trim()}.` : 'Hola.';
  const expiry = row.expiresAt ? ' Caduca el ' + new Date(row.expiresAt).toLocaleDateString('es-ES') + '.' : '';
  return `${greeting} Tu cupón de MIXSABOR es ${row.code}. Úsalo al hacer el pedido con tu cuenta.${expiry}`;
}

export interface CouponRedemption {
  _id: string;
  state: 'reserved' | 'consumed' | 'released';
  createdAt?: string | null;
  updatedAt?: string | null;
  snapshot: Pick<CouponDefinition, 'code' | 'type' | 'value'> & { eligibleCents: number; discountCents: number };
}

interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

@Injectable({ providedIn: 'root' })
export class AdminCouponService {
  private readonly auth = inject(AdminAuthService);
  private readonly url = resolveApiBaseUrl() + '/admin';

  list(filters: Record<string, string>, after = '') {
    return this.request<Page<AdminCoupon> & CouponCapabilities>('/coupons?' + new URLSearchParams({ ...filters, after, limit: "30" }));
  }

  summary() {
    return this.request<CouponSummary>('/coupons/summary');
  }

  history(code: string, after = '') {
    return this.request<Page<CouponRedemption> & { usage: CouponUsage }>(
      '/coupons/' + encodeURIComponent(code) + '/redemptions?' + new URLSearchParams({ after })
    );
  }

  save(definition: CouponDefinition, code?: string) {
    return this.request<AdminCoupon>(code ? '/coupons/' + encodeURIComponent(code) : '/coupons', code ? 'PUT' : 'POST', definition);
  }

  assignments(code: string, after = '') {
    return this.request<Page<CouponAssignment>>('/coupons/' + encodeURIComponent(code) + '/assignments?' + new URLSearchParams({ after }));
  }

  assign(code: string, customerId: string) {
    return this.request<CouponAssignment>('/coupons/' + encodeURIComponent(code) + '/assignments', 'POST', { customerId });
  }

  archive(code: string) {
    return this.request<void>('/coupons/' + encodeURIComponent(code), 'DELETE');
  }

  customerOptions(customerId: string) {
    return this.request<{ items: CustomerCouponOption[] }>('/customers/' + encodeURIComponent(customerId) + '/coupons/options');
  }

  customerSummary(customerId: string) {
    return this.request<{ items: CustomerCouponSummary[] }>('/customers/' + encodeURIComponent(customerId) + '/coupons');
  }

  private async request<T>(path: string, method = 'GET', body?: CouponDefinition | { customerId: string }): Promise<T> {
    const response = await fetch(this.url + path, {
      method,
      cache: 'no-store',
      headers: {
        Authorization: 'Bearer ' + this.auth.token(),
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body && JSON.stringify(body)
    });
    if (response.status === 401 || response.status === 403) throw new Error('Necesitas una sesión de administración válida.');
    const data = response.status === 204 ? undefined : await response.json().catch(() => undefined);
    if (!response.ok) throw new Error(data?.message ?? 'No se pudo completar la operación de cupones.');
    return data as T;
  }
}
