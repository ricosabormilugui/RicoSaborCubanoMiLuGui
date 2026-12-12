import { CurrencyPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { BRAND_CONFIG } from '../../core/config/brand.config';
import { getProductCategoryLabel } from '../../core/config/product-categories.config';
import { isProductCustomizable, isProductOrderable, Product } from '../../core/models/product.model';
import { getProductRoute } from '../../core/models/product-filter';
import { CartAnimationService } from '../../core/services/cart-animation.service';
import { CustomerAuthService } from '../../core/services/customer-auth.service';
import { FavoritesService } from '../../core/services/favorites.service';
import { ProductCategoryService } from '../../core/services/product-category.service';
import { optimizedImageUrl, responsiveImageSrcset } from '../../core/utils/responsive-image';
import { LucideSlidersHorizontal, LucideHeart, LucidePlus } from '@lucide/angular';
import { AddToCartAction } from './add-to-cart-button.component';

const FALLBACK_IMAGE = 'https://images.unsplash.com/photo-1543353071-873f17a7a088?w=800';

@Component({
  selector: 'app-product-card',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CurrencyPipe, RouterLink, LucideSlidersHorizontal, LucideHeart, LucidePlus],
  template: `
    <div class="media" [attr.data-label-ink]="imageInk()?.label" [attr.data-heart-ink]="imageInk()?.heart">
      <a class="product-image" [routerLink]="route()" [attr.aria-label]="'Ver detalle de ' + product().name">
        <img
          [src]="imageUrl()"
          [attr.srcset]="srcset()"
          [attr.sizes]="sizes()"
          [alt]="imageAlt()"
          [attr.width]="imageWidth()"
          [attr.height]="imageHeight()"
          [attr.loading]="priority() ? 'eager' : 'lazy'"
          [attr.fetchpriority]="priority() ? 'high' : null"
          decoding="async" (load)="updateImageInk($event)" (error)="imageInk.set(null)" />
      </a>
      @if (badge()) {
        <span class="badge" [class.is-sold]="!orderable()">{{ badge() }}</span>
      }
      @if (showFavoriteAction()) {
        <button
          class="favorite"
          type="button"
          [class.is-on]="favorite()"
          [attr.aria-pressed]="favorite()"
          [attr.aria-label]="favorite() ? 'Quitar ' + product().name + ' de favoritos' : 'Guardar ' + product().name + ' en favoritos'"
          (click)="toggleFavorite($event)">
          <svg lucideHeart [size]="favoriteIconSize()" [strokeWidth]="1.6" [style.fill]="favorite() ? 'currentColor' : 'none'" aria-hidden="true" />
        </button>
      }
    </div>
    <div class="body">
      <a class="product-name" [routerLink]="route()">{{ product().name }}</a>
      <div class="meta">
        @if (orderable()) {
          <p class="price">
            @if (customizable()) { <span>desde</span> }
            <strong>{{ product().price | currency:'EUR' }}</strong>
          </p>
        } @else {
          <p class="price is-sold"><strong>Agotado</strong></p>
        }
        @if (!orderable()) {
          <button class="cta lg-button lg-tertiary" type="button" disabled aria-label="Producto agotado">
            <svg lucidePlus [size]="actionIconSize()" [strokeWidth]="1.6" aria-hidden="true" />
          </button>
        } @else if (customizable()) {
          <a class="cta lg-button lg-tertiary" [routerLink]="route()" [attr.aria-label]="'Personalizar ' + product().name">
            <svg lucideSlidersHorizontal [size]="actionIconSize()" [strokeWidth]="1.6" aria-hidden="true" />
          </a>
        } @else {
          <button class="cta lg-button lg-tertiary" type="button" [attr.aria-label]="'Añadir ' + product().name + ' al carrito'" (click)="add($event)">
            <svg lucidePlus [size]="actionIconSize()" [strokeWidth]="1.6" aria-hidden="true" />
          </button>
        }
      </div>
    </div>
  `,
  styles: [`
    :host {
      display: flex;
      flex-direction: column;
      width: 100%;
      min-width: 0;
      height: 100%;
      border: 1px solid color-mix(in srgb, var(--border-soft) 82%, transparent);
      border-radius: 12px;
      background: var(--purchase-panel, var(--surface-0));
      box-shadow: 0 1px 2px color-mix(in srgb, var(--shadow-soft) 35%, transparent);
      color: var(--text-main);
    }
    .media {
      position: relative;
      isolation: isolate;
    }
    .product-image {
      display: block;
      aspect-ratio: 1 / 1;
      overflow: hidden;
      border-radius: 11px 11px 0 0;
      background: color-mix(in srgb, var(--brand-cream) 38%, var(--surface-0));
    }
    .product-image img {
      display: block;
      width: 100%;
      height: 100%;
      object-fit: contain;
      object-position: center;
    }

    .badge {
      position: absolute;
      z-index: 2;
      top: .45rem;
      left: .45rem;
      max-width: calc(100% - 3.6rem);
      padding: .18rem .4rem;
      border-radius: 999px;
      background: color-mix(in srgb, var(--surface-0) 88%, transparent);
      color: var(--text-main);
      font-size: .58rem;
      font-weight: 800;
      letter-spacing: .04em;
      text-transform: uppercase;
      line-height: 1.2;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .badge:not(.is-sold) {
      top: calc(.3rem + 20px);
      left: .55rem;
      transform: translateY(-50%);
      max-width: calc(100% - 40px - .9rem);
      padding: 0;
      background: none;
      color: var(--label-ink, #163b53);
      font-size: .64rem;
      font-weight: 650;
      text-shadow:
        0 -.5px 0 rgb(232 246 255 / .65),
        0 .75px 0 rgb(22 59 83 / .55),
        0 1.5px 1px rgb(22 59 83 / .25);
      letter-spacing: .015em;
      text-transform: none;
    }
    .media[data-label-ink='dark'] { --label-ink: #163b53; }
    .media[data-label-ink='light'] { --label-ink: #e8f6ff; }
    .media[data-heart-ink='light'] { --heart-ink: #e8f6ff; }
    .badge.is-sold { background: color-mix(in srgb, var(--surface-0) 92%, var(--accent-red) 8%); }
    .favorite,
    .cta {
      appearance: none;
      position: relative;
      padding: 0;
      margin: 0;
      font: inherit;
    }
    .favorite::after,
    .cta::after {
      content: '';
      position: absolute;
      inset: -2px;
    }
    .favorite {
      position: absolute;
      z-index: 2;
      top: .3rem;
      right: .3rem;
      display: grid;
      width: 40px;
      height: 40px;
      place-items: center;
      border: 0;
      border-radius: 10px;
      background: transparent;
      color: var(--heart-ink, #163b53);

      cursor: pointer;
    }
    .favorite.is-on { color: var(--lg-primary-high, var(--accent-red-text)); }
    .favorite svg {
      filter: drop-shadow(0 1px 1px var(--lg-shadow-color, #071323)) drop-shadow(0 0 1px var(--lg-specular, #f6faff));
    }
    .favorite:active svg { transform: scale(.9); }
    .favorite svg,
    .cta svg {
      display: block;
      pointer-events: none;
    }
    .body {
      display: grid;
      gap: .28rem;
      min-width: 0;
      padding: .5rem .55rem .55rem;
    }
    .product-name {
      display: -webkit-box;
      min-height: 2.46em;
      overflow: hidden;
      color: var(--text-main);
      font-size: .84rem;
      font-weight: 600;
      line-height: 1.23;
      text-decoration: none;
      overflow-wrap: anywhere;
      line-clamp: 2;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
    }
    .meta { display: flex; align-items: center; justify-content: space-between; gap: .4rem; min-width: 0; }
    .price {
      display: flex;
      align-items: baseline;
      flex: 1;
      flex-wrap: wrap;
      gap: .18rem .28rem;
      min-width: 0;
      margin: 0;
    }
    .price span { color: var(--text-soft); font-size: .62rem; font-weight: 700; text-transform: lowercase; }
    .price strong { color: var(--text-main); font-size: .95rem; font-weight: 800; line-height: 1.1; }
    .price.is-sold strong {
      color: var(--text-soft);
      font-size: .78rem;
      font-weight: 700;
      letter-spacing: .04em;
      text-transform: uppercase;
    }
    .cta {
      display: grid;
      width: 44px;
      height: 44px;
      flex: 0 0 44px;
      place-items: center;
      --lg-radius: 12px;
      color: var(--lg-info);
      text-decoration: none;
      cursor: pointer;
    }
    .cta.lg-button { padding: 0; }
    .cta:disabled {
      color: var(--text-soft);
      opacity: .55;
      cursor: not-allowed;
    }
    :host.is-compact {
      width: 100%;
      max-width: 160px;
      height: auto;
      border-radius: 10px;
    }
    :host.is-compact .media {
      flex: none;
    }
    :host.is-compact .product-image {
      aspect-ratio: 1 / 1;
      border-radius: 9px 9px 0 0;
    }
    :host.is-compact .body {
      display: flex;
      flex: none;
      flex-direction: column;
      gap: .1rem;
      padding: .28rem .34rem .3rem;
    }
    :host.is-compact .product-name {
      min-height: 0;
      font-size: .72rem;
      line-height: 1.2;
    }
    :host.is-compact .meta {
      min-height: 44px;
      margin-top: 0;
      gap: .2rem;
    }
    :host.is-compact .price {
      flex-wrap: nowrap;
      gap: .1rem .16rem;
    }
    :host.is-compact .price span { font-size: .52rem; }
    :host.is-compact .price strong { font-size: .78rem; }
    :host.is-compact .price.is-sold strong { font-size: .62rem; }
    :host.is-compact .badge {
      top: .28rem;
      left: .28rem;
      max-width: calc(100% - 2.4rem);
      padding: .08rem .28rem;
      font-size: .48rem;
    }
    :host.is-compact .badge:not(.is-sold) {
      top: calc(.2rem + 14px);
      left: .35rem;
      max-width: calc(100% - 28px - .65rem);
      font-size: .58rem;
    }
    :host.is-compact .favorite {
      top: .2rem;
      right: .2rem;
      width: 28px;
      height: 28px;
    }
    :host.is-compact .cta {
      width: 30px;
      height: 30px;
      flex: 0 0 30px;
      --lg-radius: 9px;
    }
    :host.is-compact .cta.lg-tertiary {
      min-height: 30px;
      padding: 0;
      --lg-button-tint: color-mix(in srgb, var(--lg-info) 5%, var(--lg-field));
    }
    :host.is-compact .favorite::after { inset: -8px; }
    :host.is-compact .cta::after { inset: -7px; }
    .product-image:focus-visible {
      outline: 3px solid color-mix(in srgb, var(--accent-green) 65%, transparent);
      outline-offset: -3px;
    }
    .product-name:focus-visible,
    .favorite:focus-visible,
    .cta:focus-visible {
      outline: 3px solid color-mix(in srgb, var(--accent-green) 65%, transparent);
      outline-offset: 2px;
    }
    @media (hover: hover) and (pointer: fine) {
      :host { transition: transform .2s ease, box-shadow .2s ease, border-color .2s ease; }
      .product-image img { transition: transform .22s ease; }
      :host:hover {
        z-index: 1;
        transform: translateY(-2px);
        border-color: color-mix(in srgb, var(--accent-green) 32%, var(--border-soft));
        box-shadow: 0 8px 18px color-mix(in srgb, var(--shadow-soft) 42%, transparent);
      }
      :host:hover .product-image img { transform: none; }
      .product-name:hover { color: var(--accent-green); }
      .favorite:hover svg { transform: scale(1.12); }
      .favorite:active svg { transform: scale(.9); }
    }
    @media (prefers-reduced-motion: reduce) {
      :host, .product-image img, .cta { transition: none; }
      .favorite:is(:hover, :active) svg { transform: none; }
      :host:hover { transform: none; }
      :host:hover .product-image img { transform: none; }
    }
  `],
  host: {
    '[class.is-sold-out]': '!orderable()',
    '[class.is-compact]': 'isCompact()'
  }
})
export class ProductCardComponent {
  private readonly host = inject(ElementRef<HTMLElement>);
  private readonly router = inject(Router);
  private readonly favorites = inject(FavoritesService);
  private readonly auth = inject(CustomerAuthService);
  private readonly categories = inject(ProductCategoryService);
  private readonly cartAnimation = inject(CartAnimationService);

  readonly product = input.required<Product>();
  readonly addAction = input<AddToCartAction>();
  readonly priority = input(false);
  readonly density = input<'default' | 'compact'>('default');
  readonly sizes = input('(min-width: 1100px) 260px, (min-width: 900px) 33vw, 50vw');

  readonly customizable = computed(() => isProductCustomizable(this.product()));
  readonly orderable = computed(() => isProductOrderable(this.product()));
  readonly isCompact = computed(() => this.density() === 'compact');
  readonly favorite = computed(() => this.showFavoriteAction() && this.favorites.isFavorite(this.product().id));
  readonly showFavoriteAction = computed(() => !this.auth.isAdminAccount());
  readonly route = computed(() => getProductRoute(this.product()));
  readonly imageWidth = computed(() => this.isCompact() ? 360 : 800);
  readonly imageHeight = computed(() => this.isCompact() ? 360 : 800);
  readonly favoriteIconSize = computed(() => this.isCompact() ? 13 : 18);
  readonly actionIconSize = computed(() => this.isCompact() ? 13 : 18);
  readonly imageUrl = computed(() => optimizedImageUrl(this.product().imageUrl || FALLBACK_IMAGE, this.imageWidth()));
  readonly srcset = computed(() => responsiveImageSrcset(this.product().imageUrl, this.isCompact() ? [160, 320, 400] : [360, 540, 720, 900]));
  readonly badge = computed(() => !this.orderable() ? 'Agotado' : this.customizable() ? 'Personalizable' : '');
  readonly imageAlt = computed(() => {
    const product = this.product();
    const category = this.categories.labelFor(product.category) || getProductCategoryLabel(product.category);
    return `${product.name}${category ? ` de la categoría ${category}` : ''} en ${BRAND_CONFIG.name}`;
  });

  readonly imageInk = signal<{ label?: string; heart?: string } | null>(null);

  updateImageInk(event: Event): void {
    const image = event.target as HTMLImageElement;
    const size = 32;
    const canvas = image.ownerDocument.createElement('canvas');
    canvas.width = canvas.height = size;
    const context = canvas.getContext('2d');
    if (!context || !image.naturalWidth || !image.naturalHeight) return;
    const scale = size / Math.max(image.naturalWidth, image.naturalHeight);
    const width = image.naturalWidth * scale;
    const height = image.naturalHeight * scale;
    context.drawImage(image, (size - width) / 2, (size - height) / 2, width, height);
    const media = image.closest('.media');
    const frame = image.getBoundingClientRect();
    const sampleInk = (element: Element | null | undefined, threshold = .18) => {
      if (!element || !frame.width || !frame.height) return undefined;
      const rect = element.getBoundingClientRect();
      const pixel = (offset: number, length: number) => Math.max(0, Math.min(size - 1, Math.floor(offset / length * size)));
      const x = pixel(rect.left - frame.left, frame.width);
      const y = pixel(rect.top - frame.top, frame.height);
      const columns = pixel(rect.right - frame.left, frame.width) - x + 1;
      const rows = pixel(rect.bottom - frame.top, frame.height) - y + 1;
      const { data } = context.getImageData(x, y, columns, rows);
      let luminance = 0;
      let opaque = 0;
      const linear = (value: number) => value <= 10 ? value / 3294.6 : ((value / 255 + .055) / 1.055) ** 2.4;
      for (let index = 0; index < data.length; index += 4) {
        if (data[index + 3] < 200) continue;
        luminance += .2126 * linear(data[index]) + .7152 * linear(data[index + 1]) + .0722 * linear(data[index + 2]);
        opaque++;
      }
      return opaque >= columns * rows * .6 ? (luminance / opaque >= threshold ? 'dark' : 'light') : undefined;
    };
    try {
      this.imageInk.set({ label: sampleInk(media?.querySelector('.badge:not(.is-sold)'), .25), heart: sampleInk(media?.querySelector('.favorite svg')) });
    } catch {
      // Cross-origin imagery without canvas read permission uses petroleum ink.
      this.imageInk.set(null);
    }
  }

  toggleFavorite(event?: Event): void {
    event?.preventDefault();
    event?.stopPropagation();
    if (!this.showFavoriteAction()) return;
    this.favorites.toggle(this.product().id);
  }

  async add(event?: Event): Promise<void> {
    if (!this.orderable()) return;
    if (this.customizable()) {
      void this.router.navigate(this.route());
      return;
    }
    try {
      const added = await this.addAction()?.();
      if (added !== true) return;
      const image = this.productImage();
      this.cartAnimation.animateAddToCart({
        sourceElement: image ?? (event?.currentTarget instanceof Element ? event.currentTarget : null),
        imageUrl: image?.currentSrc || image?.src || this.product().imageUrl || FALLBACK_IMAGE
      });
    } catch {
      return;
    }
  }

  private productImage(): HTMLImageElement | null {
    return this.host.nativeElement.querySelector('.product-image img');
  }
}
