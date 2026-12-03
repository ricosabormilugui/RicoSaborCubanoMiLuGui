import { NotificationService } from '../../core/services/notification.service';
import { CurrencyPipe } from '@angular/common';
import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { CartItem } from '../../core/models/order.model';
import { CartService } from '../../core/services/cart.service';
import { CatalogService } from '../../core/services/catalog.service';
import { CouponEntryComponent } from '../../shared/ui/coupon-entry.component';
import { CustomerAuthService } from '../../core/services/customer-auth.service';
import { CheckoutDraftService } from '../../core/services/checkout-draft.service';
import { CouponDraftService } from '../../core/services/coupon.service';
import { CartLineComponent } from '../../shared/ui/cart-line.component';
import { IconComponent } from '../../shared/ui/icon.component';

@Component({
  standalone: true,
  imports: [CurrencyPipe, RouterLink, CartLineComponent, IconComponent, CouponEntryComponent],
  templateUrl: './cart-page.component.html',
  styleUrls: ['./cart-page.component.css']
})
export class CartPageComponent {
  private readonly notifications = inject(NotificationService);
  readonly coupon = inject(CouponDraftService);
  private readonly draft = inject(CheckoutDraftService);
  private readonly auth = inject(CustomerAuthService);
  readonly couponContext = computed(() => {
    const draft = this.draft.snapshot();
    const items = this.cart.items();
    return {
      items: items.some((item) => item.extraFillingReview) ? [] : items, email: draft.email || this.auth.profile()?.email || '',
      phone: draft.phoneNumber ? draft.phoneCountryCode + draft.phoneNumber : '', token: this.auth.token()
    };
  });

  orderSubtotal(): number {
    return (this.coupon.stateFor(this.couponContext())?.quote?.subtotalCents ?? this.cart.subtotal() * 100) / 100;
  }

  constructor(
    public readonly cart: CartService,
    private readonly catalog: CatalogService
  ) {
    this.syncFromCatalog();
    void this.refreshInventory();
  }

  private syncFromCatalog(): void {
    const products = this.catalog.products();
    this.cart.syncInventory(products, { pruneMissing: this.catalog.hasLiveCatalog() });
  }

  private async refreshInventory(): Promise<void> {
    await this.catalog.refreshAvailability();
    this.syncFromCatalog();
  }

  couponDiscount(): number {
    return this.coupon.discount(this.couponContext());
  }

  orderPreview(): number {
    return Number((this.orderSubtotal() - this.couponDiscount()).toFixed(2));
  }

  onRemoved(item: CartItem): void {
    this.notifications.info('Producto eliminado del carrito', item.name, {
      key: 'cart-remove:' + item.productId
    });
  }
}
