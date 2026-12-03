import { Injectable, OnDestroy, computed, signal } from '@angular/core';

export type CookieCategory = 'necessary' | 'analytics' | 'marketing';

export interface CookieConsentPreferences {
  necessary: true;
  analytics: boolean;
  marketing: boolean;
  decidedAt: string;
  version: 2;
}

const STORAGE_KEY = 'ricosabor-cookie-consent-v1';

function readStoredPreferences(): CookieConsentPreferences | null {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<CookieConsentPreferences>;
    if (value.version !== 2 || value.necessary !== true ||
        typeof value.analytics !== 'boolean' || typeof value.marketing !== 'boolean' ||
        typeof value.decidedAt !== 'string' || !Number.isFinite(Date.parse(value.decidedAt))) return null;
    return { necessary: true, analytics: value.analytics, marketing: value.marketing, decidedAt: value.decidedAt, version: 2 };
  } catch {
    return null;
  }
}

@Injectable({ providedIn: 'root' })
export class CookieConsentService implements OnDestroy {
  private readonly preferencesSignal = signal(readStoredPreferences());
  private readonly panelOpen = signal(false);
  private readonly sync = (event: StorageEvent): void => {
    if (event.storageArea === globalThis.localStorage && (event.key === STORAGE_KEY || event.key === null)) {
      this.refreshFromStorage();
    }
  };

  readonly preferences = this.preferencesSignal.asReadonly();
  readonly hasDecision = computed(() => this.preferences() !== null);
  readonly configuring = this.panelOpen.asReadonly();

  constructor() {
    globalThis.addEventListener?.('storage', this.sync);
  }

  ngOnDestroy(): void {
    globalThis.removeEventListener?.('storage', this.sync);
  }

  refreshFromStorage(): void {
    this.preferencesSignal.set(readStoredPreferences());
  }

  openPreferences(): void {
    this.panelOpen.set(true);
  }

  acceptAll(): void {
    this.save({ analytics: true, marketing: true });
  }

  rejectOptional(): void {
    this.save({ analytics: false, marketing: false });
  }

  save(options: { analytics: boolean; marketing: boolean }): void {
    const preferences: CookieConsentPreferences = {
      necessary: true,
      analytics: options.analytics,
      marketing: options.marketing,
      decidedAt: new Date().toISOString(),
      version: 2
    };

    try {
      globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
      this.preferencesSignal.set(preferences);
    } catch {
      try { globalThis.localStorage.removeItem(STORAGE_KEY); } catch {}
      this.preferencesSignal.set({ ...preferences, analytics: false });
    }
    this.panelOpen.set(false);
  }

  canUse(category: CookieCategory): boolean {
    return category === 'necessary' || this.preferences()?.[category] === true;
  }
}
