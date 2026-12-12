import { getUserFriendlyError } from '../../core/utils/user-friendly-error';
import { CommonModule } from '@angular/common';
import { Component, effect, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { CustomerAuthService } from '../../core/services/customer-auth.service';
import { CustomerOrdersService, CustomerOrder } from '../../core/services/customer-orders.service';
import { ActiveIdentityService } from '../../core/services/active-identity.service';
import { BizumReceiptComponent } from '../../shared/ui/bizum-receipt.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { isPendingBizum } from '../../../../shared/bizum-receipt.mjs';

@Component({
  standalone: true,
  imports: [CommonModule, RouterLink, BizumReceiptComponent, IconComponent],
  template: `
    <section class="orders-page lg-content">
      <header class="orders-head">
        <h1 class="purchase-title">Mis pedidos</h1>
        <button *ngIf="auth.isAuthenticated()" type="button" class="btn btn-secondary lg-button" (click)="loadOrders()"><app-icon name="close" crystal="refresh" [size]="17" /> Actualizar</button>
      </header>
      <p *ngIf="!auth.isAuthenticated()">
        Debes iniciar sesión para ver tu historial. <a routerLink="/login">Iniciar sesión</a>
      </p>

      <div class="order-list" *ngIf="auth.isAuthenticated()">
        <p class="app-alert app-alert-error lg-notice lg-danger" *ngIf="error()">{{ error() }}</p>

        <article class="order purchase-panel lg-panel" *ngFor="let order of orders()">
          <header class="orders-head">
            <h2>{{ order.orderId }}</h2>
            <span class="purchase-status lg-badge" [attr.data-status]="order.status">{{ order.status }}</span>
          </header>
          <dl class="purchase-metrics lg-metrics">
            <div><dt>Fecha</dt><dd>{{ order.createdAt | date:'short' }}</dd></div>
            <div><dt>Total</dt><dd>{{ (order.total ?? 0) | currency:'EUR' }}</dd></div>
            <div><dt>Entrega</dt><dd>{{ order.deliveryDate ? (order.deliveryDate | date:'dd/MM') : 'N/A' }} · {{ order.deliverySlot || 'N/A' }} · {{ order.deliveryType || 'delivery' }}</dd></div>
          </dl>
          @if (order.couponSnapshot; as snapshot) {
            <p><strong>Cupón {{ snapshot.code }}:</strong> −{{ snapshot.discountCents / 100 | currency:'EUR' }} · Base elegible {{ snapshot.eligibleCents / 100 | currency:'EUR' }}</p>
          } @else if ((order.discountAmount ?? order.promotions?.firstOrderDiscount?.discountAmount ?? 0) > 0) {
            <p><strong>Cupón {{ order.couponCode ?? order.promotions?.firstOrderDiscount?.code }}:</strong> −{{ (order.discountAmount ?? order.promotions?.firstOrderDiscount?.discountAmount ?? 0) | currency:'EUR' }}</p>
          }
          @if (order.lastRecovery && order.status !== "cancelado" && order.status !== "anulado") { <p><strong>Pedido recuperado.</strong></p> }
          <ul class="order-items" aria-label="Productos del pedido">
            <li *ngFor="let item of order.items">{{ item.quantity }} x {{ item.name }}
              @for (option of item.customization ?? []; track $index) {
                @if (option.groupKey === 'extraFilling') {
                  <div>{{ option.label }}: {{ option.value }} @if (option.totalPriceModifier) { (+{{ option.totalPriceModifier | currency:'EUR' }}) }</div>
                }
              }
            </li>
          </ul>
          <p *ngIf="order.notes"><strong>Notas:</strong> {{ order.notes }}</p>
          @if (isPendingBizum(order)) {
            <app-bizum-receipt [orderId]="order.orderId" />
          }
        </article>

        <div class="purchase-panel orders-empty lg-panel" *ngIf="!orders().length && !error()" role="status">
          <span class="purchase-emblem"><app-icon name="cart" crystal="basket" [size]="26" /></span>
          <p>Aún no tienes pedidos asociados a tu cuenta.</p>
        </div>
      </div>
    </section>
  `,
  styles: [`
    .orders-page { width: min(100%, 55rem); margin-inline: auto; padding-bottom: 1.6rem; }
    .orders-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: .55rem 1rem;
    }
    .order-list { display: grid; gap: .85rem; margin-top: 1rem; }
    .order { display: grid; gap: .75rem; overflow-wrap: anywhere; }
    .orders-empty { display: grid; justify-items: center; gap: .65rem; text-align: center; }
    .orders-empty p { margin: 0; color: var(--text-soft); }
    .order h2 { margin: 0; font-size: 1.16rem; }
    .order p { margin: 0; color: var(--text-soft); }
    .order-items { display: grid; gap: .35rem; margin: 0; padding-inline-start: 1.2rem; }
    .order-items li::marker { color: var(--accent-green); }
    .order-items li div { margin-block: .2rem; color: var(--text-soft); font-size: .86rem; }
    app-bizum-receipt { margin: 0; }
  `]
})
export class MyOrdersPageComponent {
  readonly isPendingBizum = isPendingBizum;
  readonly orders = signal<CustomerOrder[]>([]);
  readonly error = signal('');
  private loadToken = 0;

  constructor(
    public readonly auth: CustomerAuthService,
    private readonly customerOrders: CustomerOrdersService,
    private readonly identity: ActiveIdentityService
  ) {
    effect(() => {
      this.identity.session();
      untracked(() => {
        this.orders.set([]);
        this.error.set('');
        if (this.auth.isAuthenticated()) void this.loadOrders();
      });
    });
  }

  async loadOrders(): Promise<void> {
    const token = ++this.loadToken;
    const session = this.identity.session();
    this.error.set('');
    try {
      const orders = await this.customerOrders.listMyOrders();
      if (token !== this.loadToken || !this.identity.isCurrent(session)) return;
      this.orders.set(orders);
    } catch (error) {
      if (token !== this.loadToken || !this.identity.isCurrent(session)) return;
      this.error.set(getUserFriendlyError(error, 'No se pudo cargar el historial.'));
    }
  }
}
