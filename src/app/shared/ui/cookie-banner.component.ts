import { CommonModule } from '@angular/common';
import { Component, effect, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { IconComponent } from './icon.component';
import { CookieConsentService } from '../../core/services/cookie-consent.service';

@Component({
  selector: 'app-cookie-banner',
  standalone: true,
  imports: [CommonModule, RouterLink, IconComponent],
  template: `
    <section class="cookie-banner" *ngIf="!cookies.hasDecision() || cookies.configuring()" role="dialog" aria-modal="true" aria-live="polite" aria-labelledby="cookie-banner-title" aria-describedby="cookie-banner-description">
      <div class="cookie-card lg-panel lg-float">
        <div class="cookie-content">
          <div class="cookie-intro">
            <span class="cookie-mark" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                <path d="M20.9 13A9 9 0 1 1 11 3.1a4 4 0 0 0 5 5 4 4 0 0 0 4.9 4.9Z" />
                <path d="M8 11h.01M11 16h.01M15 12h.01M7 15h.01" stroke-width="2.6" />
              </svg>
            </span>
            <h2 id="cookie-banner-title">Tu privacidad, tu decisión</h2>
            <p id="cookie-banner-description">Las cookies necesarias permiten que la tienda funcione. Con tu permiso, podemos usar Microsoft Clarity para analizar interacciones mediante grabaciones y mapas de calor. El marketing es opcional.</p>
          </div>

          <div class="cookie-utilities">
            <a routerLink="/legal/cookies">Política de cookies</a>
            <button class="cookie-configure lg-plain" type="button" (click)="configuring.set(!configuring())"
              [attr.aria-expanded]="configuring()" [attr.aria-controls]="configuring() ? 'cookie-banner-settings' : null">
              <app-icon name="filters" [size]="15" /> Configurar
            </button>
          </div>

          <div class="cookie-settings" id="cookie-banner-settings" *ngIf="configuring()">
            <label><input type="checkbox" checked disabled /> Necesarias <small>Siempre activas</small></label>
            <label><input type="checkbox" [checked]="analytics()" (change)="analytics.set($any($event.target).checked)" /> Analíticas (Microsoft Clarity)</label>
            <label><input type="checkbox" [checked]="marketing()" (change)="marketing.set($any($event.target).checked)" /> Marketing</label>
          </div>
        </div>

        <div class="cookie-actions">
          <button class="cookie-button cookie-button--reject lg-button lg-outline" type="button" (click)="cookies.rejectOptional()">Rechazar todas</button>
          <button class="cookie-button lg-button lg-primary" type="button" *ngIf="!configuring()" (click)="cookies.acceptAll()">@if (liquidGlass()) { <app-icon name="close" crystal="check" [size]="16" /> } Aceptar todas</button>
          <button class="cookie-button lg-button lg-primary" type="button" *ngIf="configuring()" (click)="saveCustom()">@if (liquidGlass()) { <app-icon name="close" crystal="save" [size]="16" /> } Guardar selección</button>
        </div>
      </div>
    </section>
  `,
  styles: [`
    .cookie-banner {
      position: fixed;
      inset: 0 0 auto;
      z-index: 200;
      box-sizing: border-box;
      block-size: 100vh;
      block-size: 100dvh;
      display: grid;
      grid-template-rows: minmax(0, 1fr);
      align-items: end;
      padding: .75rem max(.75rem, env(safe-area-inset-right)) max(1.15rem, calc(env(safe-area-inset-bottom) + .5rem)) max(.75rem, env(safe-area-inset-left));
    }

    .cookie-card {
      --glass-edge: color-mix(in srgb, var(--accent-green) 28%, transparent);
      display: grid;
      grid-template-rows: minmax(0, 1fr) auto;
      gap: .45rem;
      width: min(100%, 1040px);
      max-block-size: 100%;
      margin-inline: auto;
      padding: clamp(.85rem, 2vw, 1.25rem);
      border: 1px solid var(--border-soft);
      border-color: var(--glass-edge);
      border-radius: var(--purchase-radius, 22px);
      background: var(--purchase-float, var(--surface-0));
      box-shadow: var(--purchase-float-shadow, 0 12px 36px var(--shadow-soft));
      color: var(--text-main);
    }

    @supports (backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)) {
      .cookie-card {
        -webkit-backdrop-filter: var(--purchase-float-filter, none);
        backdrop-filter: var(--purchase-float-filter, none);
      }
    }

    .cookie-content {
      display: grid;
      align-content: start;
      gap: .45rem;
      min-block-size: 0;
      min-inline-size: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
      padding: 5px;
      margin: -5px;
    }

    .cookie-intro {
      display: grid;
      grid-template: "mark title" auto "description description" auto / auto minmax(0, 1fr);
      gap: .4rem .65rem;
      align-items: center;
      min-width: 0;
    }

    .cookie-mark {
      grid-area: mark;
      display: grid;
      width: 36px;
      height: 36px;
      place-items: center;
      border: 1px solid var(--glass-edge);
      border-radius: 11px;
      background: color-mix(in srgb, var(--accent-green) 10%, transparent);
    }

    h2 {
      grid-area: title;
      margin: 0;
      font-size: clamp(1.13rem, 2vw, 1.53rem);
      line-height: 1.15;
      letter-spacing: -.025em;
    }

    #cookie-banner-description {
      grid-area: description;
      max-width: 72ch;
      margin: 0;
      font-size: .86rem;
      line-height: 1.43;
    }

    .cookie-utilities {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: .15rem 1rem;
    }

    a, .cookie-configure {
      display: inline-flex;
      align-items: center;
      gap: .35rem;
      min-height: 44px;
      color: inherit;
      font-size: .8rem;
      font-weight: 650;
    }

    a { text-decoration: underline; text-underline-offset: .2em; }
    .cookie-configure {
      border: 0;
      border-radius: 999px;
      padding: 0 .45rem;
      background: transparent;
      cursor: pointer;
    }

    .cookie-settings {
      display: grid;
      border-block-start: 1px solid var(--glass-edge);
    }

    .cookie-settings label {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: .45rem;
      min-height: 36px;
      font-size: .85rem;
      font-weight: 650;
    }

    .cookie-settings input { flex: 0 0 auto; margin: 0; accent-color: var(--accent-green); }
    .cookie-settings small { font-weight: 500; }

    .cookie-actions {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: .45rem;
      padding-top: .6rem;
      border-block-start: 1px solid var(--glass-edge);
    }

    .cookie-button {
      --action-color: var(--accent-red);
      min-width: 0;
      min-height: 44px;
      padding: .45rem .45rem;
      border: 1px solid var(--action-color);
      border-color: color-mix(in srgb, var(--action-color) 76%, var(--on-accent));
      border-radius: 999px;
      background: var(--action-color);
      background: color-mix(in srgb, var(--action-color) 90%, #000);
      color: var(--on-accent);
      font: inherit;
      font-size: .82rem;
      font-weight: 750;
      line-height: 1.15;
      cursor: pointer;
    }

    .cookie-button:hover { background: color-mix(in srgb, var(--action-color) 84%, #000); }
    .cookie-button:active { background: color-mix(in srgb, var(--action-color) 76%, #000); }
    .cookie-button--reject {
      border-color: color-mix(in srgb, var(--text-main) 70%, transparent);
      background: color-mix(in srgb, var(--text-main) 5%, transparent);
      color: var(--text-main);
    }
    .cookie-button--reject:hover { background: color-mix(in srgb, var(--text-main) 9%, transparent); }
    .cookie-button--reject:active { background: color-mix(in srgb, var(--text-main) 12%, transparent); }
    .cookie-configure:hover { background: color-mix(in srgb, var(--accent-green) 10%, transparent); }
    .cookie-configure:active { background: color-mix(in srgb, var(--accent-green) 16%, transparent); }

    .cookie-button:focus-visible, .cookie-configure:focus-visible, a:focus-visible, input:focus-visible {
      outline: 2px solid var(--text-main);
      outline-offset: 3px;
    }

    @media (min-width: 620px) {
      .cookie-banner { padding: 1rem 1.25rem max(1.25rem, env(safe-area-inset-bottom)); }
      .cookie-intro { grid-template: "mark title" auto "mark description" auto / auto minmax(0, 1fr); align-items: start; }
      .cookie-mark { width: 42px; height: 42px; }
      .cookie-utilities { justify-content: flex-start; margin-inline-start: calc(42px + .65rem); }
    }

    @media (min-width: 960px) {
      .cookie-card {
        width: min(100%, 1360px);
        grid-template-columns: minmax(0, 1fr) minmax(17rem, 23rem);
        grid-template-rows: minmax(0, 1fr);
        column-gap: 1.15rem;
        padding-block: .8rem;
      }
      .cookie-content { gap: .2rem; }
      #cookie-banner-description { max-width: 100ch; }
      a, .cookie-configure { min-height: 34px; }
      .cookie-actions {
        align-self: stretch;
        align-content: center;
        padding: 0 0 0 1rem;
        border-block-start: 0;
        border-inline-start: 1px solid var(--glass-edge);
      }
      .cookie-settings {
        display: flex;
        flex-wrap: wrap;
        gap: 0 1rem;
        margin-inline-start: calc(42px + .65rem);
      }
    }
  `]

})
export class CookieBannerComponent {
  readonly liquidGlass = input(false);
  readonly cookies = inject(CookieConsentService);
  readonly configuring = signal(false);
  readonly analytics = signal(false);
  readonly marketing = signal(false);

  constructor() {
    effect(() => {
      this.configuring.set(this.cookies.configuring());
      this.analytics.set(this.cookies.preferences()?.analytics ?? false);
      this.marketing.set(this.cookies.preferences()?.marketing ?? false);
    });
  }

  saveCustom(): void {
    this.cookies.save({ analytics: this.analytics(), marketing: this.marketing() });
  }
}
