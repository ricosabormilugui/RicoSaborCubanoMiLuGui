import { Injectable, OnDestroy, computed, linkedSignal, signal } from '@angular/core';
import { CartItem } from '../models/order.model';
import { resolveApiBaseUrl } from '../config/api.config';
import { ApiRequestError, requestJson } from '../utils/api-client';
import { CouponCapabilitiesService } from './coupon-capabilities.service';
import { ActiveIdentityService, GUEST_IDENTITY, StorageIdentity, getStorageKey } from './active-identity.service';

export function couponErrorMessage(code?: string): string | undefined {
  switch (code) {
    case 'COUPON_ACCOUNT_REQUIRED': return 'Inicia sesión con la cuenta a la que se asignó el cupón.';
    case 'COUPON_ACCOUNT_MISMATCH': return 'Este cupón no está disponible para tu cuenta.';
    case 'COUPON_IDENTITY_REQUIRED': return 'Indica email o teléfono para validar el cupón.';
    case 'COUPON_ENGINE_DISABLED': return 'El motor general de cupones está desactivado.';
    case 'COUPON_PAUSED': return 'Los cupones están en pausa. Puedes continuar sin cupón.';
    case 'COUPON_QUOTE_CHANGED': return 'El descuento ha cambiado. Revisa el resumen del pedido.';
    default: return undefined;
  }
}

export interface CouponQuote {
  code: string;
  type: 'percent' | 'fixed';
  value: number;
  subtotalCents: number;
  eligibleCents: number;
  discountCents: number;
}

export interface CouponContext {
  items: CartItem[];
  email: string;
  phone: string;
  token: string;
}

interface QuoteState {
  key: string;
  pending?: boolean;
  quote?: CouponQuote;
  message?: string;
  reason?: string;
}

interface CouponDraft {
  code: string;
  applied: boolean;
}

const EMPTY: CouponDraft = { code: '', applied: false };

@Injectable({ providedIn: 'root' })
export class CouponDraftService implements OnDestroy {
  private readonly state = linkedSignal<CouponDraft>(() => {
    this.identity.session();
    return this.restore();
  });
  private readonly onStorage = (event: StorageEvent): void => {
    if (event.key !== this.identity.storageKey('coupon') && event.key !== null) return;
    this.invalidate();
    this.state.set(this.restore());
  };

  private readonly result = signal<QuoteState | null>(null);
  private request?: { key: string; abort: AbortController; promise: Promise<void> };
  readonly accepting = computed(() => this.capabilities.status()?.acceptsNew === true);
  readonly requested = computed(() => this.state().applied);
  readonly code = computed(() => this.state().code);

  constructor(private readonly identity: ActiveIdentityService, private readonly capabilities: CouponCapabilitiesService) {
    globalThis.addEventListener?.('storage', this.onStorage);
  }

  ngOnDestroy(): void {
    globalThis.removeEventListener?.('storage', this.onStorage);
    this.invalidate();
  }

  setCode(value: string): void {
    const code = String(value ?? '').toUpperCase().replace(/\s+/g, '');
    if (code === this.state().code) return;
    this.invalidate();
    this.commit({ code, applied: false });
  }

  async applyManaged(context: CouponContext): Promise<void> {
    if (!this.accepting() || !this.code()) return;
    this.commit({ code: this.code(), applied: true });
    await this.refresh(context);
  }

  private key(context: CouponContext): string {
    return JSON.stringify([
      this.identity.session(), this.code(), context.email.trim().toLowerCase(), context.phone.replace(/\D/g, ''),
      context.items.map(item => [item.baseProductId ?? item.productId, item.quantity, item.unitPrice, item.customization])
    ]);
  }

  stateFor(context: CouponContext): QuoteState | null {
    if (!this.accepting() || !this.requested()) return null;
    const state = this.result();
    return state?.key === this.key(context) ? state : null;
  }

  refresh(context: CouponContext, force = false): Promise<void> {
    if (!this.accepting() || !this.requested() || !this.code() || !context.items.length || !this.identity.identity()) return Promise.resolve();
    const key = this.key(context);
    if (this.request?.key === key) return this.request.promise;
    if (!force && this.result()?.key === key) return Promise.resolve();
    this.request?.abort.abort();
    const abort = new AbortController();
    const session = this.identity.session();
    this.result.set({ key, pending: true, quote: this.stateFor(context)?.quote });
    const promise = this.fetchQuote(context, abort.signal).then(quote => {
      if (!abort.signal.aborted && this.identity.isCurrent(session)) this.result.set({ key, quote });
    }).catch((error: unknown) => {
      if (abort.signal.aborted || !this.identity.isCurrent(session)) return;
      const reason = error instanceof ApiRequestError ? error.body.code : undefined;
      const message = couponErrorMessage(reason) ?? (error instanceof ApiRequestError && reason?.startsWith('COUPON_')
        ? error.message : 'No pudimos comprobar el cupón. Inténtalo de nuevo.');
      this.result.set({ key, reason, message });
    }).finally(() => {
      if (this.request?.abort === abort) this.request = undefined;
    });
    this.request = { key, abort, promise };
    return promise;
  }

  private fetchQuote(context: CouponContext, signal: AbortSignal): Promise<CouponQuote> {
    return requestJson<CouponQuote>(resolveApiBaseUrl() + '/coupons/validate', {
      method: 'POST', cache: 'no-store', signal,
      headers: { 'Content-Type': 'application/json', ...(context.token ? { Authorization: 'Bearer ' + context.token } : {}) },
      body: JSON.stringify({
        code: this.code(), email: context.email, phone: context.phone,
        items: context.items.map(item => ({
          baseProductId: item.baseProductId ?? item.productId, quantity: item.quantity,
          customization: item.customization?.map(({ groupKey, optionId, label, value }) => ({ groupKey, optionId, label, value }))
        }))
      })
    });
  }

  invalidate(): void {
    this.request?.abort.abort();
    this.request = undefined;
    this.result.set(null);
  }

  clear(): void {
    this.invalidate();
    this.commit(EMPTY);
  }

  discount(context: CouponContext): number {
    return (this.stateFor(context)?.quote?.discountCents ?? 0) / 100;
  }

  adoptGuestCoupon(): boolean {
    const identity = this.identity.identity();
    if (identity?.type !== 'user') return true;
    const guest = this.read(getStorageKey('coupon', GUEST_IDENTITY));
    if (!guest || (!guest.code && !guest.applied)) return true;
    if (!this.write(getStorageKey('coupon', identity), guest)) return false;
    this.state.set(guest);
    this.clearIdentity(GUEST_IDENTITY);
    return true;
  }

  private commit(next: CouponDraft): void {
    if (!this.identity.storageKey('coupon')) return;
    this.state.set(next);
    this.persist(next);
  }

  private restore(): CouponDraft {
    const key = this.identity.storageKey('coupon');
    return key ? this.read(key) ?? EMPTY : EMPTY;
  }

  private persist(draft: CouponDraft): boolean {
    const key = this.identity.storageKey('coupon');
    return key ? this.write(key, draft) : false;
  }

  private read(key: string): CouponDraft | null {
    try {
      const raw = globalThis.localStorage?.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<CouponDraft>;
      const code = String(parsed.code ?? '').trim().toUpperCase().replace(/\s+/g, '');
      return { code, applied: Boolean(parsed.applied) && Boolean(code) };
    } catch {
      return null;
    }
  }

  private write(key: string, draft: CouponDraft): boolean {
    try {
      globalThis.localStorage?.setItem(key, JSON.stringify(draft));
      return true;
    } catch {
      return false;
    }
  }

  private clearIdentity(identity: StorageIdentity): void {
    try {
      globalThis.localStorage?.removeItem(getStorageKey('coupon', identity));
    } catch { /* guest leftovers only after destination persist */ }
  }
}
