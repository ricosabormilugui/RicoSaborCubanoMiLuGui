import { getUserFriendlyError } from '../../core/utils/user-friendly-error';
import { CommonModule, Location } from '@angular/common';
import { Component, ElementRef, Injector, afterNextRender, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { CartService } from '../../core/services/cart.service';
import { CartAnimationService } from '../../core/services/cart-animation.service';
import { CatalogService } from '../../core/services/catalog.service';
import { NotificationService } from '../../core/services/notification.service';
import { isProductCustomizable, Product, ProductCustomizationGroupKey, ProductCustomizationOption } from '../../core/models/product.model';
import { AllergenDefinition, hasFoodInformation, resolveAllergens } from '../../core/config/allergens.config';
import { LucideLayoutGrid, LucideSlidersHorizontal } from '@lucide/angular';
import { IconComponent } from '../../shared/ui/icon.component';
import { AllergenIconComponent } from '../../shared/ui/allergen-icon.component';
import { getProductRoute } from '../../core/models/product-filter';
import { getProductCategoryLabel, normalizeCategorySlug } from '../../core/config/product-categories.config';
import { ProductCategoryService } from '../../core/services/product-category.service';
import { SEO_SITE_CONFIG } from '../../core/config/seo.config';
import { BRAND_CONFIG } from '../../core/config/brand.config';
import { SeoService } from '../../core/services/seo.service';
import {
  isProductOrderable,
  productPathFromIdentifier,
  resolveProductCanonicalPath,
  resolveProductRobots,
  resolveProductSeoPhase
} from '../../core/seo/seo-page-rules';
import { ApiRequestError } from '../../core/utils/api-client';
import { AddToCartButtonComponent, AddToCartAction } from '../../shared/ui/add-to-cart-button.component';
import { ProductCardComponent } from '../../shared/ui/product-card.component';
import { BEST_SELLERS_EYEBROW, BEST_SELLERS_TITLE, COMPACT_PRODUCT_SIZES } from '../../core/config/best-sellers.config';
import { optimizedImageUrl, responsiveImageSrcset } from '../../core/utils/responsive-image';
import { evaluateLiveAddToCart, maxAddableQuantity, stockHintForProduct, tracksInventory, UNLIMITED_CART_QUANTITY } from '../../core/utils/cart-stock';
import {
  buildCartCustomizationSelections,
  getExtraFillingGroup,
  calculateCustomizationExtra,
  calculateFinalUnitPrice,
  flattenCustomizationSelections,
  getCustomizationGroups,
  getPriceModifier,
  hasAllRequiredCustomizations,
  ProductCustomizationGroup,
  ProductCustomizationSelectionState
} from '../../core/utils/customization-pricing';

const GALLERY_SWIPE_THRESHOLD_PX = 48;

@Component({
  standalone: true,
  imports: [CommonModule, RouterLink, AddToCartButtonComponent, ProductCardComponent, AllergenIconComponent, IconComponent, LucideLayoutGrid, LucideSlidersHorizontal],
  templateUrl: './product-detail-page.component.html',
  styleUrls: ['./product-detail-page.component.css', '../../shared/ui/product-collection.css']
})
export class ProductDetailPageComponent {
  private readonly productCategories = inject(ProductCategoryService);
  private readonly injector = inject(Injector);
  private readonly cartAnimation = inject(CartAnimationService);
  readonly brand = BRAND_CONFIG;
  readonly bestSellersEyebrow = BEST_SELLERS_EYEBROW;
  readonly bestSellersTitle = BEST_SELLERS_TITLE;
  readonly compactProductSizes = COMPACT_PRODUCT_SIZES;
  readonly fallbackImage = 'https://images.unsplash.com/photo-1543353071-873f17a7a088?w=900';
  readonly optionPreviewLimit = 8;
  readonly productParam = signal('');
  readonly quantity = signal(1);
  readonly selectedImage = signal('');
  readonly selectedCustomization = signal<ProductCustomizationSelectionState>({});
  readonly customizationError = signal('');
  readonly expandedGroupKeys = signal<readonly string[]>([]);
  readonly purchaseInView = signal(true);
  readonly product = signal<Product | null>(null);
  readonly relatedProducts = signal<Product[]>([]);
  readonly detailLoading = signal(true);
  readonly detailError = signal('');
  readonly detailStatus = signal<number | null>(null);
  readonly purchaseAnchor = viewChild<ElementRef<HTMLElement>>('purchaseAnchor');
  private readonly heroImage = viewChild<ElementRef<HTMLImageElement>>('heroImage');
  private readonly detailAddCta = viewChild('detailAddCta', { read: ElementRef });
  private lastConfiguredProductId = '';
  private galleryPointerStart: { x: number; y: number } | null = null;

  readonly currentImages = computed(() => this.product() ? this.productImages(this.product()!) : []);
  readonly activeImageIndex = computed(() => {
    const selectedIndex = this.currentImages().indexOf(this.selectedImage());
    return selectedIndex >= 0 ? selectedIndex : 0;
  });
  readonly activeImage = computed(() => this.currentImages()[this.activeImageIndex()] ?? '');
  readonly isLoadingDetail = computed(() => this.detailLoading());

  constructor(public readonly cart: CartService, private readonly catalog: CatalogService, private readonly notifications: NotificationService, private readonly route: ActivatedRoute, private readonly seo: SeoService, private readonly router: Router, private readonly location: Location) {
    this.route.paramMap.subscribe((params) => {
      const identifier = params.get('slug') ?? '';
      this.detailLoading.set(true);
      this.detailError.set('');
      this.detailStatus.set(null);
      this.product.set(null);
      this.relatedProducts.set([]);
      this.productParam.set(identifier);
      this.quantity.set(1);
      this.selectedImage.set('');
      this.selectedCustomization.set({});
      this.customizationError.set('');
      this.expandedGroupKeys.set([]);
      this.purchaseInView.set(true);
      void this.loadProduct(identifier);
    });
    effect(() => this.updateSeo());
    effect(() => {
      const product = this.product();
      if (!product) {
        this.lastConfiguredProductId = '';
        return;
      }
      const switched = product.id !== this.lastConfiguredProductId;
      this.lastConfiguredProductId = product.id;
      if (switched) {
        this.quantity.set(this.minimumQuantity(product));
        const defaults = Object.fromEntries(
          this.customizationGroups(product)
            .filter((group) => group.required && group.options.length === 1)
            .map((group) => [group.key, [group.options[0]]])
        );
        this.selectedCustomization.set(defaults);
        return;
      }
      const current = this.quantity();
      const minimum = this.minimumQuantity(product);
      if (current < minimum) this.quantity.set(minimum);
    });
    effect((onCleanup) => {
      const anchor = this.purchaseAnchor()?.nativeElement;
      if (!anchor || typeof IntersectionObserver === 'undefined') {
        untracked(() => this.purchaseInView.set(true));
        return;
      }
      const observer = new IntersectionObserver((entries) => {
        this.purchaseInView.set(entries.some((entry) => entry.isIntersecting));
      }, { threshold: 0.2, rootMargin: '0px 0px -12px 0px' });
      observer.observe(anchor);
      onCleanup(() => observer.disconnect());
    });
  }

  backToProducts(): void {
    if (this.router.lastSuccessfulNavigation?.previousNavigation) {
      this.location.back();
      return;
    }
    void this.router.navigateByUrl('/productos');
  }

  selectImage(image: string): void {
    if (this.currentImages().includes(image)) this.selectedImage.set(image);
  }

  previousImage(): void { this.selectImageAt(this.activeImageIndex() - 1); }
  nextImage(): void { this.selectImageAt(this.activeImageIndex() + 1); }

  onGalleryPointerDown(event: PointerEvent): void {
    if (event.isPrimary === false || event.pointerType === 'mouse' || this.currentImages().length < 2) return;
    this.galleryPointerStart = { x: event.clientX, y: event.clientY };
  }

  onGalleryPointerUp(event: PointerEvent): void {
    const start = this.galleryPointerStart;
    this.galleryPointerStart = null;
    if (!start) return;

    const deltaX = event.clientX - start.x;
    const deltaY = event.clientY - start.y;
    if (Math.abs(deltaX) < GALLERY_SWIPE_THRESHOLD_PX || Math.abs(deltaX) <= Math.abs(deltaY)) return;
    if (deltaX < 0) this.nextImage();
    else this.previousImage();
  }

  onGalleryPointerCancel(): void { this.galleryPointerStart = null; }

  private selectImageAt(index: number): void {
    const images = this.currentImages();
    if (images.length < 2) return;
    const normalizedIndex = (index + images.length) % images.length;
    this.selectedImage.set(images[normalizedIndex]);
  }

  minimumQuantity(product: Product): number { const value = Math.floor(Number(product.minimumQuantity ?? 1)); return Number.isFinite(value) && value > 0 ? value : 1; }
  tracksStock(product: Product): boolean { return tracksInventory(product); }
  maxQuantity(product: Product): number {
    if (!this.tracksStock(product)) return UNLIMITED_CART_QUANTITY;
    return maxAddableQuantity(product, this.cart.items());
  }
  canDecrease(product: Product): boolean {
    return this.quantity() > this.minimumQuantity(product);
  }
  canIncrease(product: Product): boolean {
    const max = this.maxQuantity(product);
    return max > 0 && this.quantity() < max;
  }
  canAdd(product: Product): boolean {
    if (!this.isOrderable(product)) return false;
    if (!this.tracksStock(product)) return true;
    return this.maxQuantity(product) > 0;
  }
  stockHint(product: Product) {
    return stockHintForProduct(product, this.cart.items());
  }
  setQuantity(value: number | string): void {
    const parsed = Number(value);
    const product = this.product();
    const minimum = product ? this.minimumQuantity(product) : 1;
    if (!Number.isFinite(parsed) || parsed <= 0) {
      this.quantity.set(minimum);
      return;
    }
    const next = Math.floor(parsed);
    const max = product ? this.maxQuantity(product) : UNLIMITED_CART_QUANTITY;
    if (max <= 0) {
      this.quantity.set(Math.max(minimum, next));
      return;
    }
    this.quantity.set(Math.max(minimum, Math.min(max, next)));
  }
  adjustQuantity(delta: number): void { this.setQuantity(this.quantity() + delta); }
  productRoute(product: Product): string[] { return getProductRoute(product); }
  categoryLabel(value: string): string { return this.productCategories.labelFor(value) || getProductCategoryLabel(value); }
  productImageAlt(product: Product): string { const category = this.categoryLabel(product.category); return `${product.name}${category ? ` de la categoría ${category}` : ''} en ${BRAND_CONFIG.name}`; }
  productImages(product: Product): string[] { return Array.from(new Set([product.imageUrl, ...(product.images ?? [])].map((image) => String(image ?? '').trim()).filter(Boolean))); }
  imageUrl(source: string, width: number): string { return optimizedImageUrl(source, width); }
  imageSrcset(source: string, widths: readonly number[]): string | null { return responsiveImageSrcset(source, widths); }
  trackProduct(_index: number, product: Product): string { return product.id; }
  trackImage(_index: number, image: string): string { return image; }
  trackGroup(_index: number, group: ProductCustomizationGroup): string { return group.key; }
  trackOption(_index: number, option: ProductCustomizationOption): string { return String(option.id ?? option.name).trim().toLowerCase(); }
  productIngredients(product: Product): string[] { return Array.isArray(product.ingredients) ? product.ingredients.filter(Boolean) : []; }
  foodIngredients(product: Product): string { return String(product.foodInformation?.ingredients ?? '').trim(); }
  allergenNotes(product: Product): string { return String(product.foodInformation?.allergenNotes ?? '').trim(); }
  containedAllergens(product: Product): AllergenDefinition[] { return resolveAllergens(product.foodInformation?.allergens.contains); }
  mayContainAllergens(product: Product): AllergenDefinition[] { return resolveAllergens(product.foodInformation?.allergens.mayContain); }
  hasProductFoodInformation(product: Product): boolean { return hasFoodInformation(product.foodInformation); }
  showLegacyIngredients(product: Product): boolean { return !this.foodIngredients(product) && this.productIngredients(product).length > 0; }
  trackAllergen(_index: number, allergen: AllergenDefinition): string { return allergen.id; }
  productReviews(product: Product) { return Array.isArray(product.reviews) ? product.reviews : []; }
  averageRating(product: Product): number { const reviews = this.productReviews(product); return reviews.length ? reviews.reduce((sum, review) => sum + Number(review.rating ?? 0), 0) / reviews.length : 0; }
  stars(rating: number): string { const value = Math.max(0, Math.min(5, Math.round(Number(rating ?? 0)))); return '★★★★★'.slice(0, value) + '☆☆☆☆☆'.slice(value); }
  isCustomCake(product: Product): boolean { return isProductCustomizable(product); }
  customizationGroups(product: Product): ProductCustomizationGroup[] {
    const groups = getCustomizationGroups(product);
    const extra = getExtraFillingGroup(product, this.selectedCustomization().sizes?.[0]?.id);
    if (extra) groups.push(extra);
    return groups;
  }
  selectCustomization(group: ProductCustomizationGroup, option: ProductCustomizationOption): void {
    const state = this.selectedCustomization();
    const current = state[group.key] ?? [];
    const isSelected = current.some((item) => this.optionId(item) === this.optionId(option));
    const next = group.selectionType === 'multiple'
      ? (isSelected ? current.filter((item) => this.optionId(item) !== this.optionId(option)) : [...current, option])
      : (isSelected && !group.required ? [] : [option]);
    const updated = { ...state, [group.key]: next };
    const product = this.product();
    if (group.key === 'sizes' && product && state.extraFilling?.length) {
      const currentExtraId = state.extraFilling[0].id;
      const extra = getExtraFillingGroup(product, next[0]?.id)?.options.find((item) => item.id === currentExtraId);
      updated.extraFilling = extra ? [extra] : [];
    }
    this.selectedCustomization.set(updated);
    this.customizationError.set('');
  }
  isOptionSelected(key: ProductCustomizationGroupKey, option: ProductCustomizationOption): boolean { return (this.selectedCustomization()[key] ?? []).some((item) => this.optionId(item) === this.optionId(option)); }
  optionPriceModifier(option: ProductCustomizationOption): number { return getPriceModifier(option); }
  selectedPricedOptions(): ProductCustomizationOption[] { return flattenCustomizationSelections(this.selectedCustomization()).filter((option) => getPriceModifier(option) > 0); }
  customizationExtraTotal(): number { return calculateCustomizationExtra(flattenCustomizationSelections(this.selectedCustomization())); }
  customizedTotal(product: Product): number { return calculateFinalUnitPrice(product.price, flattenCustomizationSelections(this.selectedCustomization())); }

  groupLayout(group: ProductCustomizationGroup): 'cards' | 'compact' | 'chips' {
    if (group.key === 'sizes' || group.key === 'decorations') return 'cards';
    if (group.key === 'fillings' || group.key === 'colors' || group.key === 'themes' || group.options.length >= 7) return 'chips';
    return 'compact';
  }

  isGroupComplete(group: ProductCustomizationGroup): boolean {
    return (this.selectedCustomization()[group.key]?.length ?? 0) > 0;
  }

  isGroupInvalid(group: ProductCustomizationGroup): boolean {
    return Boolean(this.customizationError()) && group.required && !this.isGroupComplete(group);
  }

  isGroupExpanded(key: ProductCustomizationGroupKey): boolean {
    return this.expandedGroupKeys().includes(key);
  }

  expandGroup(key: ProductCustomizationGroupKey): void {
    this.expandedGroupKeys.update((keys) => keys.includes(key) ? keys : [...keys, key]);
  }

  visibleOptions(group: ProductCustomizationGroup): ProductCustomizationOption[] {
    if (this.isGroupExpanded(group.key) || group.options.length <= this.optionPreviewLimit) return group.options;
    const preview = group.options.slice(0, this.optionPreviewLimit);
    const selected = this.selectedCustomization()[group.key] ?? [];
    const extras = selected.filter((option) => !preview.some((item) => this.optionId(item) === this.optionId(option)));
    return extras.length ? [...preview, ...extras] : preview;
  }

  optionCaption(option: ProductCustomizationOption): { title: string; hint: string } {
    const name = String(option.name ?? '').trim();
    const parts = name.split(/\s*[·|]\s*/).map((part) => part.trim()).filter(Boolean);
    return parts.length > 1 ? { title: parts[0], hint: parts.slice(1).join(' · ') } : { title: name, hint: '' };
  }

  priceKicker(product: Product): string {
    if (!this.isCustomCake(product)) return '';
    return hasAllRequiredCustomizations(this.customizationGroups(product), this.selectedCustomization()) ? '' : 'Desde';
  }

  configurationSummary(product: Product): string[] {
    return this.customizationGroups(product).flatMap((group) =>
      (this.selectedCustomization()[group.key] ?? []).map((option) => this.optionCaption(option).title)
    );
  }

  introText(product: Product): string {
    const text = String(product.description ?? '').trim();
    if (!text) return `Producto casero preparado por ${this.brand.name}.`;
    if (text.length <= 170) return text;
    const first = text.split(/(?<=[.!?])\s+/)[0] ?? text;
    return first.length > 0 && first.length <= 170 ? first : `${text.slice(0, 156).trimEnd()}…`;
  }

  hasExtendedDescription(product: Product): boolean {
    return String(product.description ?? '').trim().length > 170;
  }

  showDetails(product: Product): boolean {
    return this.hasExtendedDescription(product)
      || this.hasProductFoodInformation(product)
      || this.showLegacyIngredients(product)
      || this.productReviews(product).length > 0;
  }

  showStickyPurchase(): boolean {
    const product = this.product();
    return Boolean(product && this.canAdd(product) && !this.purchaseInView());
  }

  addToCart(product: Product, amount = this.quantity()): boolean {
    if (product.trackStock !== true && !this.isOrderable(product)) return false;
    const groups = this.customizationGroups(product);
    if (this.isCustomCake(product) && !hasAllRequiredCustomizations(groups, this.selectedCustomization())) {
      const incomplete = groups.find((group) => group.required && !this.isGroupComplete(group));
      if (incomplete) this.expandGroup(incomplete.key);
      this.customizationError.set(incomplete ? `Selecciona ${incomplete.label} para continuar.` : 'Completa las opciones obligatorias antes de añadir el producto.');
      afterNextRender(() => this.focusGroup(incomplete?.key), { injector: this.injector });
      return false;
    }
    const quantity = Math.max(this.minimumQuantity(product), Math.floor(amount));
    const evaluation = evaluateLiveAddToCart(product, quantity, this.cart.items());
    if (!evaluation.allowed) {
      this.notifications.warning('Producto no disponible', evaluation.message, { key: 'cart-add-blocked:' + product.id });
      return false;
    }
    if (evaluation.kind === 'limited') {
      this.notifications.warning('Disponibilidad actualizada', evaluation.message, { key: 'cart-add-limited:' + product.id });
    }
    const customization = buildCartCustomizationSelections(evaluation.product, this.selectedCustomization());
    this.cart.add(evaluation.product, customization, evaluation.quantity);
    const suffix = evaluation.quantity > 1 ? ` (${evaluation.quantity} uds.)` : '';
    this.notifications.success('Producto añadido al carrito', `${evaluation.product.name}${suffix}`, { key: 'cart-add:' + product.id, action: { label: 'Ver carrito', handler: () => this.router.navigateByUrl('/carrito') } });
    return true;
  }

  async addToCartWithFreshStock(product: Product, amount = this.quantity(), event?: Event): Promise<boolean> {
    const live = await this.catalog.refreshTrackedProduct(product);
    if (this.product()?.id === live.id) this.product.set(live);
    const state = this.selectedCustomization();
    const previousExtra = state.extraFilling?.[0];
    if (previousExtra && this.product()?.id === live.id) {
      const currentExtra = getExtraFillingGroup(live, state.sizes?.[0]?.id)?.options.find((option) => option.id === previousExtra.id);
      if (!currentExtra || currentExtra.name !== previousExtra.name || getPriceModifier(currentExtra) !== getPriceModifier(previousExtra)) {
        this.selectedCustomization.set({ ...state, extraFilling: currentExtra ? [currentExtra] : [] });
        this.customizationError.set(currentExtra
          ? 'El suplemento ha cambiado. Revisa el precio y vuelve a añadir la tarta.'
          : 'El relleno extra ya no está disponible. Revisa la personalización antes de añadir la tarta.');
        return false;
      }
    }
    const added = this.addToCart(live, amount);
    if (added && this.product()?.id === live.id) this.playAddToCartAnimation(event);
    return added;
  }

  addRelated(item: Product): Promise<boolean> | boolean {
    if (this.isCustomCake(item)) {
      void this.router.navigate(this.productRoute(item));
      return false;
    }
    return this.addToCartWithFreshStock(item, 1);
  }

  detailAddAction(product: Product): AddToCartAction {
    return () => this.addToCartWithFreshStock(product);
  }

  relatedAddAction(product: Product): AddToCartAction {
    return () => this.addRelated(product);
  }

  private playAddToCartAnimation(_event?: Event): void {
    const hero = this.heroImage()?.nativeElement ?? null;
    const product = this.product();
    this.cartAnimation.animateAddToCart({
      sourceElement: hero ?? this.detailAddCta()?.nativeElement ?? null,
      imageUrl: hero?.currentSrc || hero?.src || this.selectedImage() || product?.imageUrl || this.fallbackImage
    });
  }

  private optionId(option: ProductCustomizationOption): string { return String(option.id ?? option.name).trim().toLowerCase(); }

  private focusGroup(key?: ProductCustomizationGroupKey): void {
    if (!key) return;
    const node = globalThis.document?.getElementById(`config-${key}`);
    if (!node) return;
    const reduceMotion = Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    node.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
    node.querySelector<HTMLElement>('button.option')?.focus({ preventScroll: true });
  }

  isOrderable(product: Product): boolean {
    return isProductOrderable(product);
  }

  private async loadProduct(identifier: string): Promise<void> {
    try {
      const result = await this.catalog.loadProductByIdentifier(identifier);
      if (identifier !== this.productParam()) return;
      this.product.set(result.product);
      this.relatedProducts.set(result.relatedProducts);
      this.catalog.upsertProduct(result.product);
    } catch (error) {
      if (identifier !== this.productParam()) return;
      const status = error instanceof ApiRequestError ? error.status : 0;
      this.detailStatus.set(status);
      if (status !== 404) {
        this.detailError.set(getUserFriendlyError(error, 'No se pudo cargar el producto.'));
      }
    } finally {
      if (identifier === this.productParam()) this.detailLoading.set(false);
    }
  }

  private updateSeo(): void {
    const identifier = this.productParam();
    const product = this.product();
    const phase = resolveProductSeoPhase({
      identifier,
      loading: this.detailLoading(),
      product,
      httpStatus: this.detailStatus(),
      loadError: this.detailError()
    });
    const canonicalPath = resolveProductCanonicalPath({ identifier, product }) || productPathFromIdentifier(identifier);
    const robots = resolveProductRobots(phase);

    if (!canonicalPath || phase === 'not-found' || phase === 'unavailable') {
      this.seo.setPageMeta({
        title: 'Producto no encontrado',
        description: `No encontramos el producto solicitado en el catálogo de ${BRAND_CONFIG.name}.`,
        path: canonicalPath || '/producto/no-encontrado',
        canonicalPath: canonicalPath || '/producto/no-encontrado',
        robots
      });
      this.seo.removeJsonLd('product');
      this.seo.removeJsonLd('breadcrumb');
      return;
    }

    if (phase !== 'ready' || !product) {
      this.seo.setPageMeta({
        title: 'Producto',
        description: `Consulta este producto del catálogo de ${BRAND_CONFIG.name}.`,
        path: canonicalPath,
        canonicalPath,
        robots: 'index,follow'
      });
      this.seo.removeJsonLd('product');
      this.seo.removeJsonLd('breadcrumb');
      return;
    }

    const categoryLabel = this.categoryLabel(product.category);
    const description = product.description || `${product.name} de ${BRAND_CONFIG.name}. Producto casero disponible para pedido manual con entrega local o recogida.`;
    const images = this.productImages(product);
    const image = images[0] || SEO_SITE_CONFIG.defaultImage;
    const orderable = this.isOrderable(product);
    const productUrl = this.seo.canonicalUrl(canonicalPath);
    this.seo.setPageMeta({
      title: `${product.name} · ${categoryLabel}`,
      description,
      path: canonicalPath,
      canonicalPath,
      image,
      type: 'product',
      robots: 'index,follow',
      price: Number(product.price ?? 0),
      currency: 'EUR',
      availability: orderable ? 'in stock' : 'out of stock'
    });
    this.seo.setJsonLd('breadcrumb', this.seo.buildBreadcrumbSchema([
      { name: 'Inicio', path: '/' },
      { name: 'Productos', path: '/productos' },
      { name: categoryLabel, path: `/categoria/${encodeURIComponent(normalizeCategorySlug(product.category))}` },
      { name: product.name, path: canonicalPath }
    ]));
    const reviews = this.productReviews(product);
    const schema: Record<string, unknown> = {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: product.name,
      description,
      image: images.length ? images.map((item) => this.seo.absoluteUrl(item)) : [this.seo.absoluteUrl(image)],
      category: categoryLabel,
      url: productUrl,
      brand: { '@type': 'Brand', name: SEO_SITE_CONFIG.siteName },
      offers: {
        '@type': 'Offer',
        price: Number(product.price ?? 0).toFixed(2),
        priceCurrency: 'EUR',
        availability: orderable ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
        url: productUrl,
        seller: { '@type': 'Organization', name: SEO_SITE_CONFIG.siteName }
      }
    };
    if (reviews.length) {
      schema['aggregateRating'] = { '@type': 'AggregateRating', ratingValue: this.averageRating(product).toFixed(1), reviewCount: reviews.length };
      schema['review'] = reviews.map((review) => ({
        '@type': 'Review',
        author: { '@type': 'Person', name: review.author },
        reviewRating: { '@type': 'Rating', ratingValue: review.rating, bestRating: 5, worstRating: 1 },
        reviewBody: review.comment,
        ...(review.date ? { datePublished: review.date } : {})
      }));
    }
    this.seo.setJsonLd('product', schema);
  }
}
