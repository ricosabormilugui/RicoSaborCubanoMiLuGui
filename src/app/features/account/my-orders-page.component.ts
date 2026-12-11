import { getUserFriendlyError } from '../../core/utils/user-friendly-error';
import { CommonModule } from '@angular/common';
import { Component, effect, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { CustomerAuthService } from '../../core/services/customer-auth.service';
import { CustomerOrdersService, CustomerOrder } from '../../core/services/customer-orders.service';
import { ActiveIdentityService } from '../../core/services/active-identity.service';
import { BizumReceiptComponent } from '../../shared/ui/bizum-receipt.component';
import { isPendingBizum } from '../../../../shared/bizum-receipt.mjs';

@Component({
  standalone: true,
  imports: [CommonModule, RouterLink, BizumReceiptComponent],
  template: `
    <section class="card">
      <h1>Mis pedidos</h1>
      <p *ngIf="!auth.isAuthenticated()">
        Debes iniciar sesión para ver tu historial. <a routerLink="/login">Iniciar sesión</a>
      </p>

      <div *ngIf="auth.isAuthenticated()">
        <button class="btn" (click)="loadOrders()">Actualizar</button>
        <p class="err" *ngIf="error()">{{ error() }}</p>

        <article class="order" *ngFor="let order of orders()">
          <h3>{{ order.orderId }} · {{ order.status }}</h3>
          <p><strong>Fecha:</strong> {{ order.createdAt | date:'short' }} · <strong>Total:</strong> {{ (order.total ?? 0) | currency:'EUR' }}</p>
          @if (order.couponSnapshot; as snapshot) {
            <p><strong>Cupón {{ snapshot.code }}:</strong> −{{ snapshot.discountCents / 100 | currency:'EUR' }} · Base elegible {{ snapshot.eligibleCents / 100 | currency:'EUR' }}</p>
          } @else if ((order.discountAmount ?? order.promotions?.firstOrderDiscount?.discountAmount ?? 0) > 0) {
            <p><strong>Cupón {{ order.couponCode ?? order.promotions?.firstOrderDiscount?.code }}:</strong> −{{ (order.discountAmount ?? order.promotions?.firstOrderDiscount?.discountAmount ?? 0) | currency:'EUR' }}</p>
          }
          @if (order.lastRecovery && order.status !== "cancelado" && order.status !== "anulado") { <p><strong>Pedido recuperado.</strong></p> }
          <p><strong>Entrega:</strong> {{ order.deliveryDate ? (order.deliveryDate | date:'dd/MM') : 'N/A' }} · {{ order.deliverySlot || 'N/A' }} · {{ order.deliveryType || 'delivery' }}</p>
          <ul>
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

        <p *ngIf="!orders().length && !error()">Aún no tienes pedidos asociados a tu cuenta.</p>
      </div>
    </section>
  `,
  styles: [`.order{border:1px solid var(--border-soft);border-radius:12px;padding:.9rem;margin-top:.8rem;background:var(--surface-1);color:var(--text-main)}.order h3,.order p,.order li,.order strong{color:inherit}.err{color:var(--error-text)}`]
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
