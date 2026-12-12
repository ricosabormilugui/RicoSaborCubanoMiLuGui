import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { BIZUM_RECEIPT_NOTICE, buildBizumReceiptLinks } from '../../../../shared/bizum-receipt.mjs';
import contactConfig from '../../../../shared/contact.config.json';
import { IconComponent } from './icon.component';

@Component({
  selector: 'app-bizum-receipt',
  standalone: true,
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (instructionsOnly()) {
      <ol class="steps" aria-label="Proceso de pago por Bizum">
        <li><span class="step-number">01</span><app-icon name="cart" crystal="confirmed" /><div>
          <strong>Confirma tu pedido</strong>
          <p>Recibirás por email los datos necesarios para realizar el pago.</p>
        </div></li>
        <li><span class="step-number">02</span><app-icon name="mail" crystal="mail" /><div>
          <strong>Realiza el pago y envía el justificante</strong>
          <p>Una vez realizado el Bizum, envíanos el justificante por correo electrónico o WhatsApp, indicando tu número de pedido.</p>
        </div></li>
        <li><span class="step-number">03</span><app-icon name="bell" crystal="pending" /><div>
          <strong>Verificación y confirmación</strong>
          <p>Confirmaremos tu pedido una vez verificado el pago.</p>
        </div></li>
      </ol>
    } @else {
      <p>{{ notice }}</p>
      <div class="actions">
        @if (links().email; as email) {
          <a class="lg-button lg-email" [href]="email"><app-icon name="mail" crystal="mail" />Enviar justificante por email</a>
        }
        @if (links().whatsapp; as whatsapp) {
          <a class="whatsapp lg-button lg-whatsapp" [href]="whatsapp" target="_blank" rel="noopener noreferrer">
            <app-icon name="whatsapp" crystal="whatsapp" />Enviar justificante por WhatsApp
          </a>
        }
      </div>
    }
  `,
  styles: [`
    :host {
      display: block;
      margin-block: .75rem;
      padding: .75rem;
      border-inline-start: 3px solid var(--receipt-accent, var(--brand-blue));
      border-radius: .75rem;
      background: var(--receipt-background, var(--surface-1));
      color: var(--text-main);
      font-size: .9rem;
      line-height: 1.45;
    }
    p { margin: 0 0 .65rem; }
    .steps { display: grid; gap: .65rem; list-style: none; margin: 0; padding: 0; }
    .steps li { display: grid; grid-template-columns: auto auto minmax(0, 1fr); align-items: start; gap: .45rem; }
    .steps li + li { padding-top: .65rem; border-top: 1px solid var(--border-soft); }
    .steps app-icon, .step-number { color: var(--receipt-accent, var(--accent-green)); }
    .step-number { font-size: .73rem; font-variant-numeric: tabular-nums; font-weight: 750; }
    .steps p { color: var(--text-soft); margin: .14rem 0 0; }
    .actions { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr)); gap: .5rem; }
    a {
      --action-color: var(--receipt-accent, var(--accent-green));
      display: flex;
      align-items: center;
      justify-content: center;
      gap: .45rem;
      min-height: 44px;
      max-width: 100%;
      box-sizing: border-box;
      padding: .45rem .7rem;
      border: 1px solid color-mix(in srgb, var(--action-color) 60%, transparent);
      border-radius: var(--radius-pill);
      background: color-mix(in srgb, var(--action-color) 8%, transparent);
      color: var(--action-color);
      font-weight: 700;
      text-decoration: none;
    }
    a:hover, a:focus-visible { background: color-mix(in srgb, var(--action-color) 16%, transparent); }
    a:active { background: color-mix(in srgb, var(--action-color) 23%, transparent); }
    a.whatsapp { --action-color: var(--ok-text); }
    app-icon { flex: 0 0 auto; }
  `]
})
export class BizumReceiptComponent {
  readonly instructionsOnly = input(false);
  readonly orderId = input<string>();
  readonly notice = BIZUM_RECEIPT_NOTICE;
  readonly links = computed(() => buildBizumReceiptLinks(contactConfig, this.orderId()));
}
