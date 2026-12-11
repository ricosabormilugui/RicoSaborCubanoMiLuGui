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
    <p>{{ notice }}</p>
    <div class="actions">
      @if (links().email; as email) {
        <a [href]="email"><app-icon name="mail" />Enviar justificante por email</a>
      }
      @if (links().whatsapp; as whatsapp) {
        <a class="whatsapp" [href]="whatsapp" target="_blank" rel="noopener noreferrer">
          <app-icon name="whatsapp" />Enviar justificante por WhatsApp
        </a>
      }
    </div>
  `,
  styles: [`
    :host {
      display: block;
      margin-block: .75rem;
      padding: .75rem;
      border-inline-start: 3px solid var(--brand-blue);
      border-radius: .5rem;
      background: var(--surface-1);
      color: var(--text-main);
      font-size: .9rem;
      line-height: 1.45;
    }
    p { margin: 0 0 .65rem; }
    .actions { display: flex; flex-wrap: wrap; gap: .5rem; }
    a {
      display: inline-flex;
      align-items: center;
      gap: .45rem;
      min-height: 44px;
      max-width: 100%;
      box-sizing: border-box;
      padding: .45rem .7rem;
      border-radius: .5rem;
      background: var(--brand-blue);
      color: white;
      font-weight: 700;
      text-decoration: none;
    }
    a:hover, a:focus-visible { text-decoration: underline; }
    a.whatsapp { background: #146c43; }
    app-icon { flex: 0 0 auto; }
  `]
})
export class BizumReceiptComponent {
  readonly orderId = input<string>();
  readonly notice = BIZUM_RECEIPT_NOTICE;
  readonly links = computed(() => buildBizumReceiptLinks(contactConfig, this.orderId()));
}
