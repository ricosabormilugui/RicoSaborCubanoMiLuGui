import { DOCUMENT } from '@angular/common';
import { Injectable, effect, inject, signal } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { environment } from '../../../environments/environment';
import { normalizeSearchValue } from '../models/product-filter';
import type { Product } from '../models/product.model';
import type { ProductCategoryRecord } from '../models/product-category.model';
import { CookieConsentService } from './cookie-consent.service';

type ClarityConsent = {
  analytics_Storage: 'granted' | 'denied';
  ad_Storage: 'denied';
};
type ClarityCommand = ['consentv2', ClarityConsent] | ['event', string] | ['set', string, string];

function publicSlug(value: string | undefined): string | undefined {
  return value && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) ? value : undefined;
}

export function searchClarityCommands(query: string, results: readonly Product[], categories: readonly ProductCategoryRecord[]): ClarityCommand[] {
  const normalized = normalizeSearchValue(query);
  if (!query.trim()) return [];
  const product = normalized && results.find(item => [item.name, item.slug].some(value => normalizeSearchValue(value) === normalized));
  const category = normalized && categories.find(item => [item.label, item.slug].some(value => normalizeSearchValue(value) === normalized));
  const commands: ClarityCommand[] = [['set', 'mixsabor_search_results', String(results.length)]];
  const productSlug = publicSlug(product ? product.slug : undefined);
  const categorySlug = publicSlug(category ? category.slug : undefined);
  if (productSlug) commands.push(['set', 'mixsabor_search_product', productSlug]);
  if (categorySlug) commands.push(['set', 'mixsabor_search_category', categorySlug]);
  commands.push(['event', 'mixsabor_search']);
  if (!results.length) commands.push(['event', 'mixsabor_search_no_results']);
  return commands;
}
type Clarity = ((...command: ClarityCommand) => void) & { q?: ClarityCommand[] };

export function isClarityPublicUrl(url: string): boolean {
  return /^\/(?:(?:productos|(?:categoria|producto)\/[a-z0-9]+(?:-[a-z0-9]+)*)\/?)?$/.test(url);
}

@Injectable({ providedIn: 'root' })
export class ClarityService {
  private readonly document = inject(DOCUMENT);
  private readonly router = inject(Router);
  private readonly cookies = inject(CookieConsentService);
  private readonly window = this.document.defaultView as (Window & { clarity?: Clarity }) | null;
  private readonly projectId = environment.clarityProjectId.trim();
  private readonly enabled = environment.clarityEnabled && /^[a-z0-9]{6,32}$/.test(this.projectId);
  private readonly publicDocument = isClarityPublicUrl(this.browserUrl());
  private readonly route = signal<string | null>(null);
  private script?: HTMLScriptElement;
  private attempted = false;
  private stopped = false;

  constructor() {
    if (!this.enabled || !this.window) return;
    this.router.events.pipe(takeUntilDestroyed()).subscribe(event => {
      if (event instanceof NavigationEnd) this.route.set(event.urlAfterRedirects);
    });

    this.window.addEventListener('pagehide', event => {
      if (event.persisted && this.script) this.stop();
    });
    this.window.addEventListener('pageshow', event => {
      if (!event.persisted) return;
      this.cookies.refreshFromStorage();
      if (this.stopped) this.window?.location.reload();
    });

    effect(() => {
      const allowed = this.canTrack();
      if (!allowed && this.script && !this.stopped) {
        this.stop();
        this.window?.location.reload();
      }
      if (!this.cookies.canUse('analytics') && !this.stopped) this.clearCookies();
      if (allowed && !this.attempted && !this.stopped) this.load();
    });
  }

  recordSearch(query: string, results: readonly Product[], categories: readonly ProductCategoryRecord[]): void {
    if (!this.script || this.stopped || !this.canTrack()) return;
    for (const command of searchClarityCommands(query, results, categories)) this.send(...command);
  }

  recordSearchSelection(product: Product): void {
    if (!this.script || this.stopped || !this.canTrack()) return;
    const slug = publicSlug(product.slug);
    if (slug) this.send('set', 'mixsabor_search_selection', slug);
    this.send('event', 'mixsabor_search_select');
  }

  allowNavigation(target: string): boolean {
    if (!this.enabled || !this.window || isClarityPublicUrl(target) === this.publicDocument) return true;
    const url = new URL(target, this.window.location.origin);
    if (url.origin !== this.window.location.origin) return false;

    // A fragment-only link would keep the existing document and its script alive.
    if (url.pathname === this.window.location.pathname && url.search === this.window.location.search) {
      const form = this.document.createElement('form');
      form.action = url.href;
      form.rel = 'noreferrer';
      form.hidden = true;
      for (const [name, value] of url.searchParams) {
        const input = this.document.createElement('input');
        input.type = 'hidden';
        input.name = name;
        input.value = value;
        form.appendChild(input);
      }
      this.document.body.appendChild(form);
      form.requestSubmit();
      form.remove();
      return false;
    }

    // Keep each history document within one policy. Suppress the sensitive page's referrer.
    const link = this.document.createElement('a');
    link.href = url.href;
    link.rel = 'noreferrer';
    link.referrerPolicy = 'no-referrer';
    link.click();
    return false;
  }

  private browserUrl(): string {
    const location = this.window?.location;
    return location ? location.pathname + location.search + location.hash : '';
  }

  private canTrack(): boolean {
    const route = this.route();
    return this.cookies.canUse('analytics') && this.publicDocument && route !== null &&
      isClarityPublicUrl(route) && isClarityPublicUrl(this.browserUrl()) && this.safeReferrer();
  }

  private safeReferrer(): boolean {
    if (!this.document.referrer || !this.window) return true;
    const referrer = new URL(this.document.referrer);
    return !referrer.search && !referrer.hash && (referrer.origin === this.window.location.origin
      ? isClarityPublicUrl(referrer.pathname) : referrer.pathname === '/');
  }

  private load(): void {
    const window = this.window;
    if (!window || window.clarity || !this.canTrack()) return;
    this.attempted = true;

    const queue: ClarityCommand[] = [];
    const clarity: Clarity = (...command) => { queue.push(command); };
    clarity.q = queue;
    window.clarity = clarity;
    this.sendConsent('granted');

    const script = this.document.createElement('script');
    script.async = true;
    script.src = 'https://www.clarity.ms/tag/' + this.projectId;
    script.referrerPolicy = 'no-referrer';
    script.addEventListener('load', () => {
      if (!this.stopped && !this.canTrack()) {
        this.stop();
        window.location.reload();
      }
    }, { once: true });
    script.addEventListener('error', () => {
      script.remove();
      this.script = undefined;
    }, { once: true });
    this.script = script;
    this.document.head.appendChild(script);
  }

  private sendConsent(analytics: ClarityConsent['analytics_Storage']): void {
    this.send('consentv2', { analytics_Storage: analytics, ad_Storage: 'denied' });
  }

  private send(...command: ClarityCommand): void {
    try { this.window?.clarity?.(...command); } catch {}
  }

  private stop(): void {
    this.stopped = true;
    this.sendConsent('denied');
    this.script?.remove();
    this.script = undefined;
    this.clearCookies();
  }

  private clearCookies(): void {
    const host = this.window?.location.hostname.split('.') ?? [];
    for (const name of ['_clck', '_clsk']) {
      const expired = name + '=; Max-Age=0; Path=/';
      this.document.cookie = expired;
      for (let index = 0; index < host.length - 1; index++) {
        this.document.cookie = expired + '; Domain=' + host.slice(index).join('.');
      }
    }
  }
}
