import { Injectable, signal } from '@angular/core';
import { resolveApiBaseUrl } from '../config/api.config';
import { requestJson } from '../utils/api-client';

export interface CouponCapabilities {
  engineEnabled: boolean;
  acceptsNew: boolean;
}

export function couponCapabilityNotice(status: CouponCapabilities | null): string {
  if (!status) return '';
  if (!status.engineEnabled) return 'El motor general de cupones está desactivado.';
  return status.acceptsNew ? '' : 'El motor de cupones está operativo, pero las nuevas reservas están en pausa.';
}

@Injectable({ providedIn: 'root' })
export class CouponCapabilitiesService {
  readonly status = signal<CouponCapabilities | null>(null);
  readonly error = signal(false);
  private pending?: Promise<void>;

  refresh(): Promise<void> {
    return this.pending ??= requestJson<CouponCapabilities>(resolveApiBaseUrl() + '/coupons/capabilities', { cache: 'no-store' })
      .then(data => {
        if (typeof data.engineEnabled !== 'boolean' || typeof data.acceptsNew !== 'boolean') throw new Error('Capacidades incompletas');
        this.status.set(data);
        this.error.set(false);
      })
      .catch(() => {
        this.status.set(null);
        this.error.set(true);
      })
      .finally(() => { this.pending = undefined; });
  }
}
