import { isCakeProduct } from '../../core/utils/order-preparation';
import { normalizeCustomizationOptions } from '../../core/utils/customization-pricing';
import { ConfirmDialogService } from '../../core/services/confirm-dialog.service';
import { getUserFriendlyError } from '../../core/utils/user-friendly-error';
import { CommonModule } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ExtraFillingConfig, ProductApiRecord, ProductCustomizationOption, ProductCustomizationGroupKey, ProductCustomizationGroupSettings } from '../../core/models/product.model';
import { matchesProductSearch } from '../../core/models/product-filter';
import { ALLERGEN_CATALOG, AllergenId, emptyFoodInformation, getAllergenLabel, normalizeFoodInformation } from '../../core/config/allergens.config';
import { PRODUCT_CREATION_PRESETS } from '../../core/config/product-creation-presets.config';
import { AllergenIconComponent } from '../../shared/ui/allergen-icon.component';
import { DEFAULT_PRODUCT_CATEGORY, getProductCategoryLabel, normalizeCategorySlug } from '../../core/config/product-categories.config';
import { ProductCategoryRecord } from '../../core/models/product-category.model';
import { AdminAuthService } from '../../core/services/admin-auth.service';
import { AdminOrderService } from '../../core/services/admin-order.service';
import {
  AdminProductPayload,
  AdminProductService
} from '../../core/services/admin-product.service';
import { defaultGroupSettings, readGroupSettings } from '../../core/utils/customization-pricing';
import { ProductCategoryApiError, ProductCategoryService } from '../../core/services/product-category.service';
import { NotificationService } from '../../core/services/notification.service';
import { BRAND_CONFIG } from '../../core/config/brand.config';

@Component({
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, AllergenIconComponent],
  templateUrl: './admin-products-page.component.html',
  styleUrls: ['./admin-products-page.component.css']
})
export class AdminProductsPageComponent {
  private readonly confirmDialog = inject(ConfirmDialogService);
  private readonly productCategories = inject(ProductCategoryService);
  readonly brand = BRAND_CONFIG;
  email = '';
  password = '';
  readonly search = signal('');
  readonly categoryFilter = signal('');
  imagesText = '';
  ingredientsText = '';
  allergenNotesText = '';
  reviewsText = '';
  customizationThemesText = '';
  customizationColorsText = '';
  customizationSizesText = '';
  customizationFlavorsText = '';
  customizationFillingsText = '';
  extraFillingEnabled = false;
  extraFillingBySize = false;
  extraFillingPrice: number | null = null;
  extraFillingPrices: Record<string, number | null> = {};
  extraFillingIds: string[] = [];
  private originalExtraOptions?: ProductApiRecord['customizationOptions'];
  customizationToppingsText = '';
  customizationDecorationsText = '';
  customizationGroupSettings: Record<ProductCustomizationGroupKey, Required<ProductCustomizationGroupSettings>> = defaultGroupSettings();
  selectedPresetId = '';

  readonly productPresets = PRODUCT_CREATION_PRESETS;
  readonly allergenCatalog = ALLERGEN_CATALOG;

  readonly loading = signal(false);
  readonly savingProduct = signal(false);
  readonly error = signal('');
  readonly editId = signal<string>('');
  readonly formStep = signal(1);
  readonly maxReachedStep = signal(1);
  readonly attemptedSteps = signal<ReadonlySet<number>>(new Set<number>());
  readonly customizationEditorOpen = signal(false);
  readonly products = signal<ProductApiRecord[]>([]);
  readonly categories = this.productCategories.categories;
  readonly categoryManagementError = signal('');
  readonly deletingCategory = signal(false);
  readonly editingCategoryId = signal('');
  newCategoryName = '';
  editingCategoryLabel = '';
  readonly formSteps = [
    { number: 1, label: 'Datos básicos' },
    { number: 2, label: 'Presentación' },
    { number: 3, label: 'Venta y stock' },
    { number: 4, label: 'Personalización' },
    { number: 5, label: 'Revisar' }
  ];
  readonly wizardProgress = computed(() => (this.formStep() / this.formSteps.length) * 100);
  readonly categoryOptions = computed(() => {
    return this.categories().map(({ slug, label }) => ({ slug, label }));
  });

  readonly filteredProducts = computed(() => {
    const query = this.search();
    const category = normalizeCategorySlug(this.categoryFilter());

    return this.products()
      .filter((item) => (category ? normalizeCategorySlug(item.category) === category : true))
      .filter((item) => matchesProductSearch({
        name: item.name,
        description: item.description,
        category: item.category
      }, query));
  });

  form: AdminProductPayload = {
    name: '',
    description: '',
    price: 0,
    category: DEFAULT_PRODUCT_CATEGORY,
    imageUrl: '',
    available: true,
    published: true,
    trackStock: false,
    stock: 0,
    lowStockAlert: 5,
    minimumQuantity: 1,
    unitLabel: '',
    order: 0,
    foodInformation: emptyFoodInformation()
  };

  constructor(
    public readonly auth: AdminAuthService,
    private readonly adminOrders: AdminOrderService,
    private readonly adminProducts: AdminProductService,
    private readonly notifications: NotificationService
  ) {
    if (this.auth.isAuthenticated()) {
      void this.loadProducts();
    }
  }

  async login(): Promise<void> {
    this.loading.set(true);
    this.error.set('');
    try {
      await this.adminOrders.login(this.email, this.password);
      await this.loadProducts();
    } catch (error) {
      this.error.set(getUserFriendlyError(error, 'No se pudo iniciar sesión.'));
    } finally {
      this.loading.set(false);
    }
  }

  logout(): void {
    this.auth.logout();
    this.products.set([]);
  }

  async loadProducts(): Promise<void> {
    this.loading.set(true);
    this.error.set('');
    this.categoryManagementError.set('');
    const [productsResult, categoriesResult] = await Promise.allSettled([
      this.adminProducts.listProducts(),
      this.productCategories.loadAdminCategories()
    ]);

    if (productsResult.status === 'fulfilled') this.products.set(productsResult.value);
    else this.error.set(getUserFriendlyError(productsResult.reason, 'No se pudieron cargar productos.'));

    if (categoriesResult.status === 'rejected') {
      this.categoryManagementError.set(getUserFriendlyError(categoriesResult.reason, 'No se pudieron cargar categorías.'));
    } else if (!this.editId() && !this.categoryOptions().some((category) => category.slug === normalizeCategorySlug(this.form.category))) {
      this.form.category = this.availableDefaultCategory();
    }
    this.loading.set(false);
  }

  categoryLabel(value: string | null | undefined): string {
    return this.productCategories.labelFor(value) || getProductCategoryLabel(value);
  }

  async createCategory(): Promise<void> {
    const label = this.newCategoryName.trim();
    if (label.length < 2) {
      this.categoryManagementError.set('El nombre debe tener al menos 2 caracteres.');
      return;
    }

    this.categoryManagementError.set('');
    const id = this.notifications.loading('Creando categoría…', label, { key: 'category-save' });
    try {
      await this.productCategories.createCategory({ label });
      this.newCategoryName = '';
      this.notifications.updateSuccess(id, 'Categoría creada', label);
    } catch (error) {
      this.notifications.updateError(id, 'No se pudo crear la categoría.', getUserFriendlyError(error));
    }
  }

  startCategoryEdit(category: ProductCategoryRecord): void {
    this.editingCategoryId.set(category._id);
    this.editingCategoryLabel = category.label;
    this.categoryManagementError.set('');
  }

  cancelCategoryEdit(): void {
    this.editingCategoryId.set('');
    this.editingCategoryLabel = '';
  }

  async saveCategoryEdit(category: ProductCategoryRecord): Promise<void> {
    const label = this.editingCategoryLabel.trim();
    if (label.length < 2) {
      this.categoryManagementError.set('El nombre debe tener al menos 2 caracteres.');
      return;
    }

    const id = this.notifications.loading('Guardando categoría…', label, { key: 'category-save' });
    try {
      await this.productCategories.updateCategory(category._id, { label });
      this.cancelCategoryEdit();
      this.notifications.updateSuccess(id, 'Categoría actualizada', label);
    } catch (error) {
      this.notifications.updateError(id, 'No se pudo actualizar la categoría.', getUserFriendlyError(error));
    }
  }

  async requestCategoryDeletion(category: ProductCategoryRecord): Promise<void> {
    if (this.deletingCategory()) return;
    if (Number(category.productCount ?? 0) > 0) {
      this.notifications.warning('Categoría protegida', `No puedes eliminar esta categoría porque tiene ${category.productCount} productos asociados.`);
      return;
    }
    const confirmed = await this.confirmDialog.open({
      title: `Eliminar categoría “${category.label}”`,
      message: 'Esta acción eliminará la categoría de la lista disponible. No se eliminará ni reasignará ningún producto.',
      confirmText: 'Eliminar categoría', variant: 'danger'
    });
    if (!confirmed) return;
    this.deletingCategory.set(true);
    this.categoryManagementError.set('');
    const id = this.notifications.loading('Eliminando categoría…', category.label, { key: 'category-delete' });
    try {
      await this.productCategories.deleteCategory(category._id);
      if (this.form.category === category.slug) this.form.category = '';
      if (this.categoryFilter() === category.slug) this.categoryFilter.set('');
      this.notifications.updateSuccess(id, 'Categoría eliminada', category.label);
    } catch (error) {
      const message = error instanceof ProductCategoryApiError && error.status === 409 && error.productCount !== undefined
        ? `No puedes eliminar esta categoría porque tiene ${error.productCount} productos asociados.`
        : getUserFriendlyError(error, 'No se pudo eliminar la categoría.');
      this.notifications.updateError(id, 'No se eliminó la categoría', message);
      if (error instanceof ProductCategoryApiError && (error.status === 404 || error.status === 409)) {
        await this.productCategories.loadAdminCategories().catch(() => undefined);
      }
    } finally {
      this.deletingCategory.set(false);
    }
  }

  goToStep(step: number): void {
    const target = Math.max(1, Math.min(this.formSteps.length, Math.floor(step)));
    if (target > this.maxReachedStep()) return;
    this.formStep.set(target);
  }

  nextStep(): void {
    const currentStep = this.formStep();
    this.markStepAttempted(currentStep);
    if (!this.isStepValid(currentStep)) return;

    const nextStep = Math.min(this.formSteps.length, currentStep + 1);
    this.maxReachedStep.update((value) => Math.max(value, nextStep));
    this.formStep.set(nextStep);
  }

  previousStep(): void {
    this.formStep.update((step) => Math.max(1, step - 1));
  }

  editReviewStep(step: number): void {
    this.maxReachedStep.set(this.formSteps.length);
    this.formStep.set(step);
  }

  isStepAccessible(step: number): boolean {
    return step <= this.maxReachedStep();
  }

  isStepComplete(step: number): boolean {
    return step < this.maxReachedStep() && this.isStepValid(step);
  }

  isStepInvalid(step: number): boolean {
    return this.attemptedSteps().has(step) && !this.isStepValid(step);
  }

  isStepValid(step: number): boolean {
    if (step === 1) {
      const price = Number(this.form.price);
      const minimumQuantity = Number(this.form.minimumQuantity);
      const order = Number(this.form.order);
      return this.form.name.trim().length >= 2
        && Boolean(this.form.category.trim())
        && Number.isFinite(price) && price >= 0
        && Number.isInteger(minimumQuantity) && minimumQuantity >= 1
        && Number.isFinite(order);
    }

    if (step === 3) {
      const stock = Number(this.form.stock);
      const lowStockAlert = Number(this.form.lowStockAlert);
      return Number.isFinite(stock) && stock >= 0
        && Number.isFinite(lowStockAlert) && lowStockAlert >= 0;
    }

    return true;
  }

  nameError(): string {
    if (!this.shouldShowStepErrors(1) || this.form.name.trim().length >= 2) return '';
    return 'El nombre es obligatorio y debe tener al menos 2 caracteres.';
  }

  categoryError(): string {
    if (!this.shouldShowStepErrors(1) || this.form.category.trim()) return '';
    return 'Selecciona una categoría.';
  }

  priceError(): string {
    const price = Number(this.form.price);
    if (!this.shouldShowStepErrors(1) || (Number.isFinite(price) && price >= 0)) return '';
    return 'Introduce un precio válido igual o mayor que 0.';
  }

  minimumQuantityError(): string {
    const quantity = Number(this.form.minimumQuantity);
    if (!this.shouldShowStepErrors(1) || (Number.isInteger(quantity) && quantity >= 1)) return '';
    return 'La cantidad mínima debe ser un número entero igual o mayor que 1.';
  }

  stockError(): string {
    const stock = Number(this.form.stock);
    if (!this.shouldShowStepErrors(3) || (Number.isFinite(stock) && stock >= 0)) return '';
    return 'El stock no puede ser negativo.';
  }

  lowStockError(): string {
    const value = Number(this.form.lowStockAlert);
    if (!this.shouldShowStepErrors(3) || (Number.isFinite(value) && value >= 0)) return '';
    return 'La alerta de stock no puede ser negativa.';
  }

  hasCustomizationData(): boolean {
    return [
      this.customizationThemesText,
      this.customizationColorsText,
      this.customizationSizesText,
      this.customizationFlavorsText,
      this.customizationFillingsText,
      this.customizationToppingsText,
      this.customizationDecorationsText
    ].some((value) => value.trim().length > 0);
  }

  customizationOptionCount(): number {
    return [
      this.customizationThemesText,
      this.customizationColorsText,
      this.customizationSizesText,
      this.customizationFlavorsText,
      this.customizationFillingsText,
      this.customizationToppingsText,
      this.customizationDecorationsText
    ].reduce((total, value) => total + value.split('\n').filter((line) => line.trim()).length, 0);
  }

  imagePreviewUrls(): string[] {
    return Array.from(new Set([this.form.imageUrl, ...this.parseLines(this.imagesText)].map((value) => String(value ?? '').trim()).filter(Boolean)));
  }

  openCustomizationEditor(): void {
    this.customizationEditorOpen.set(true);
  }

  isContainsSelected(id: AllergenId): boolean {
    return (this.form.foodInformation?.allergens.contains ?? []).includes(id);
  }

  isMayContainSelected(id: AllergenId): boolean {
    return (this.form.foodInformation?.allergens.mayContain ?? []).includes(id);
  }

  toggleContains(id: AllergenId): void {
    const foodInformation = this.ensureFoodInformation();
    const selected = foodInformation.allergens.contains.includes(id);
    foodInformation.allergens.contains = selected
      ? foodInformation.allergens.contains.filter((item) => item !== id)
      : [...foodInformation.allergens.contains, id];
    if (!selected) {
      foodInformation.allergens.mayContain = foodInformation.allergens.mayContain.filter((item) => item !== id);
    }
  }

  toggleMayContain(id: AllergenId): void {
    const foodInformation = this.ensureFoodInformation();
    if (foodInformation.allergens.contains.includes(id)) return;
    const selected = foodInformation.allergens.mayContain.includes(id);
    foodInformation.allergens.mayContain = selected
      ? foodInformation.allergens.mayContain.filter((item) => item !== id)
      : [...foodInformation.allergens.mayContain, id];
  }

  foodInformationSummary(): string {
    const contains = this.form.foodInformation?.allergens.contains ?? [];
    const mayContain = this.form.foodInformation?.allergens.mayContain ?? [];
    const parts: string[] = [];
    if (this.ingredientsText.trim()) parts.push('Ingredientes indicados');
    if (contains.length) parts.push(contains.map((id) => getAllergenLabel(id)).join(', '));
    if (mayContain.length) parts.push(`Puede contener: ${mayContain.map((id) => getAllergenLabel(id)).join(', ')}`);
    if (this.allergenNotesText.trim()) parts.push('Nota añadida');
    return parts.join(' · ') || 'Sin información alimentaria';
  }

  private ensureFoodInformation() {
    this.form.foodInformation ??= emptyFoodInformation();
    this.form.foodInformation.allergens ??= { contains: [], mayContain: [] };
    this.form.foodInformation.allergens.contains ??= [];
    this.form.foodInformation.allergens.mayContain ??= [];
    return this.form.foodInformation;
  }

  private buildProductPayload(product: ProductApiRecord): AdminProductPayload {
    return {
      name: product.name,
      description: product.description ?? '',
      price: Number(product.price ?? 0),
      category: product.category ?? DEFAULT_PRODUCT_CATEGORY,
      imageUrl: product.imageUrl ?? '',
      images: product.images ?? [],
      ingredients: Array.isArray(product.ingredients) ? product.ingredients : [],
      ...(product.foodInformation ? { foodInformation: normalizeFoodInformation(product.foodInformation) } : {}),
      reviews: product.reviews ?? [],
      customizationOptions: product.customizationOptions ?? {},
      available: product.available ?? true,
      published: product.published ?? true,
      trackStock: product.trackStock ?? false,
      stock: Number(product.stock ?? 0),
      lowStockAlert: Number(product.lowStockAlert ?? 5),
      minimumQuantity: Number(product.minimumQuantity ?? 1),
      unitLabel: product.unitLabel ?? '',
      order: Number(product.order ?? 0)
    };
  }

  extraFillingAvailable(): boolean {
    return isCakeProduct(this.form);
  }

  extraFillingOptions(group: 'sizes' | 'fillings'): ProductCustomizationOption[] {
    const text = group === 'sizes' ? this.customizationSizesText : this.customizationFillingsText;
    const originals = this.originalExtraOptions?.[group] ?? [];
    const options = this.parseOptions(text).map((option) => ({
      ...option,
      id: originals.find((original) => original.name === option.name)?.id
    }));
    return normalizeCustomizationOptions({ [group]: options })[group] ?? [];
  }

  trackExtraOption(_index: number, option: ProductCustomizationOption): string | undefined { return option.id; }

  toggleExtraFilling(id: string): void {
    this.extraFillingIds = this.extraFillingIds.includes(id)
      ? this.extraFillingIds.filter((item) => item !== id)
      : [...this.extraFillingIds, id];
  }

  private extraFillingPayload(): ExtraFillingConfig | undefined {
    if (!this.extraFillingEnabled || !this.extraFillingAvailable()) return undefined;
    const fillingIds = this.extraFillingOptions('fillings').map((item) => item.id!)
      .filter((id) => this.extraFillingIds.includes(id));
    if (!fillingIds.length) throw new Error('Selecciona al menos un relleno extra.');
    const cents = (value: number | null | undefined): number => {
      const amount = Math.round(Number(value) * 100);
      if (value == null || value < 0 || !Number.isSafeInteger(amount) || Math.abs(value * 100 - amount) > 0.000001) {
        throw new Error('Introduce un suplemento válido en euros, con hasta dos decimales.');
      }
      return amount;
    };
    if (!this.extraFillingBySize) return { fillingIds, priceCents: cents(this.extraFillingPrice) };
    const sizes = this.extraFillingOptions('sizes');
    if (!sizes.length) throw new Error('Añade tamaños antes de configurar sus suplementos.');
    return { fillingIds, pricesBySize: Object.fromEntries(sizes.map(({ id }) => [id!, cents(this.extraFillingPrices[id!])])) };
  }

  private loadExtraFilling(options?: ProductApiRecord['customizationOptions']): void {
    this.originalExtraOptions = options;
    const extra = options?.extraFilling;
    this.extraFillingEnabled = Boolean(extra);
    this.extraFillingBySize = Boolean(extra?.pricesBySize);
    this.extraFillingPrice = extra?.priceCents == null ? null : extra.priceCents / 100;
    this.extraFillingPrices = Object.fromEntries(Object.entries(extra?.pricesBySize ?? {}).map(([id, cents]) => [id, cents / 100]));
    this.extraFillingIds = [...(extra?.fillingIds ?? [])];
  }

  private normalizedFormPayload(): AdminProductPayload {
    return {
      ...this.form,
      category: normalizeCategorySlug(this.form.category) || DEFAULT_PRODUCT_CATEGORY,
      images: this.parseLines(this.imagesText || this.form.imageUrl),
      ingredients: this.parseLines(this.ingredientsText),
      foodInformation: {
        ingredients: this.ingredientsText.trim(),
        allergens: {
          contains: [...(this.form.foodInformation?.allergens.contains ?? [])],
          mayContain: [...(this.form.foodInformation?.allergens.mayContain ?? [])]
        },
        allergenNotes: this.allergenNotesText.trim()
      },
      reviews: this.parseReviews(this.reviewsText),
      customizationOptions: {
        themes: this.parseOptions(this.customizationThemesText),
        colors: this.parseOptions(this.customizationColorsText),
        sizes: this.extraFillingOptions('sizes'),
        flavors: this.parseOptions(this.customizationFlavorsText),
        fillings: this.extraFillingOptions('fillings'),
        extraFilling: this.extraFillingPayload(),
        toppings: this.parseOptions(this.customizationToppingsText),
        decorations: this.parseOptions(this.customizationDecorationsText),
        groupSettings: this.customizationGroupSettings
      }
    };
  }

  isLowStock(product: ProductApiRecord): boolean {
    return Boolean(product.trackStock) && Number(product.stock ?? 0) <= Number(product.lowStockAlert ?? 5);
  }

  getStatus(product: ProductApiRecord): { label: string; kind: 'ok' | 'warn' | 'off' } {
    if (!product.published) return { label: '⚫ No publicado', kind: 'off' };
    if (!product.available) return { label: '⚫ No disponible', kind: 'off' };

    if (product.trackStock) {
      const stock = Number(product.stock ?? 0);
      if (stock <= 0) return { label: '🔴 Sin stock', kind: 'off' };
      if (this.isLowStock(product)) return { label: '🟡 Stock bajo', kind: 'warn' };
    }

    return { label: '🟢 Disponible', kind: 'ok' };
  }

  editProduct(product: ProductApiRecord): void {
    this.editId.set(product._id);
    this.formStep.set(1);
    this.maxReachedStep.set(this.formSteps.length);
    this.attemptedSteps.set(new Set<number>());
    this.form = {
      name: product.name,
      description: product.description ?? '',
      price: Number(product.price ?? 0),
      category: product.category ?? DEFAULT_PRODUCT_CATEGORY,
      imageUrl: product.imageUrl ?? '',
      images: product.images ?? [],
      ingredients: Array.isArray(product.ingredients) ? product.ingredients : [],
      foodInformation: normalizeFoodInformation(product.foodInformation),
      reviews: product.reviews ?? [],
      customizationOptions: product.customizationOptions ?? {},
      available: product.available ?? true,
      published: product.published ?? true,
      trackStock: product.trackStock ?? false,
      stock: Number(product.stock ?? 0),
      lowStockAlert: Number(product.lowStockAlert ?? 5),
      minimumQuantity: Number(product.minimumQuantity ?? 1),
      unitLabel: product.unitLabel ?? '',
      order: Number(product.order ?? 0)
    };
    this.imagesText = this.stringifyLines(product.images ?? [product.imageUrl].filter(Boolean));
    const foodInformation = normalizeFoodInformation(product.foodInformation);
    this.ingredientsText = foodInformation.ingredients || this.stringifyLines(Array.isArray(product.ingredients) ? product.ingredients : []);
    this.allergenNotesText = foodInformation.allergenNotes;
    this.reviewsText = (product.reviews ?? []).map((review) => `${review.author} | ${review.rating} | ${review.comment}${review.date ? ` | ${review.date}` : ''}`).join('\n');
    this.customizationThemesText = this.stringifyOptions(product.customizationOptions?.themes);
    this.customizationColorsText = this.stringifyOptions(product.customizationOptions?.colors);
    this.customizationSizesText = this.stringifyOptions(product.customizationOptions?.sizes);
    this.customizationFlavorsText = this.stringifyOptions(product.customizationOptions?.flavors);
    this.customizationFillingsText = this.stringifyOptions(product.customizationOptions?.fillings);
    this.loadExtraFilling(product.customizationOptions);
    this.customizationToppingsText = this.stringifyOptions(product.customizationOptions?.toppings);
    this.customizationDecorationsText = this.stringifyOptions(product.customizationOptions?.decorations);
    this.customizationGroupSettings = readGroupSettings(product.customizationOptions);
    this.customizationEditorOpen.set(this.hasCustomizationData());
    this.scrollToSection('product-editor');
  }

  resetForm(): void {
    this.editId.set('');
    this.formStep.set(1);
    this.maxReachedStep.set(1);
    this.attemptedSteps.set(new Set<number>());
    this.customizationEditorOpen.set(false);
    this.form = {
      name: '',
      description: '',
      price: 0,
      category: this.availableDefaultCategory(),
      imageUrl: '',
      available: true,
      published: true,
      trackStock: false,
      stock: 0,
      lowStockAlert: 5,
      minimumQuantity: 1,
      unitLabel: '',
      order: 0,
      foodInformation: emptyFoodInformation()
    };
    this.imagesText = '';
    this.ingredientsText = '';
    this.allergenNotesText = '';
    this.reviewsText = '';
    this.customizationThemesText = '';
    this.customizationColorsText = '';
    this.customizationSizesText = '';
    this.customizationFlavorsText = '';
    this.customizationFillingsText = '';
    this.loadExtraFilling();
    this.customizationToppingsText = '';
    this.customizationDecorationsText = '';
    this.customizationGroupSettings = defaultGroupSettings();
    this.selectedPresetId = '';
  }

  applySelectedPreset(): void {
    const preset = this.productPresets.find((item) => item.id === this.selectedPresetId);
    if (!preset) return;

    const selectedPresetId = this.selectedPresetId;
    this.resetForm();
    this.selectedPresetId = selectedPresetId;
    this.form = {
      ...this.form,
      ...preset.product,
      customizationOptions: preset.product.customizationOptions ?? {}
    };
    const presetCategory = normalizeCategorySlug(this.form.category);
    if (!this.categoryOptions().some((category) => category.slug === presetCategory)) {
      this.form.category = this.availableDefaultCategory();
    }

    const options = preset.product.customizationOptions;
    this.customizationThemesText = this.stringifyOptions(options?.themes);
    this.customizationColorsText = this.stringifyOptions(options?.colors);
    this.customizationSizesText = this.stringifyOptions(options?.sizes);
    this.customizationFlavorsText = this.stringifyOptions(options?.flavors);
    this.customizationFillingsText = this.stringifyOptions(options?.fillings);
    this.loadExtraFilling(options);
    this.customizationToppingsText = this.stringifyOptions(options?.toppings);
    this.customizationDecorationsText = this.stringifyOptions(options?.decorations);
    this.customizationGroupSettings = readGroupSettings(options);
    this.customizationEditorOpen.set(this.hasCustomizationData());
  }

  private parseLines(value: string): string[] {
    return String(value ?? '').split(/\n|,/).map((item) => item.trim()).filter(Boolean);
  }

  private stringifyLines(values: unknown[] = []): string {
    return values.map((item) => String(item ?? '').trim()).filter(Boolean).join('\n');
  }

  private parseOptions(value: string): Array<{ name: string; priceModifier?: number }> {
    return String(value ?? '').split('\n').map((line) => {
      const [name, priceValue] = line.split('|').map((part) => part.trim());
      const price = Number(priceValue ?? 0);
      return name ? { name, ...(Number.isFinite(price) && price > 0 ? { priceModifier: price } : {}) } : null;
    }).filter((item): item is { name: string; priceModifier?: number } => Boolean(item));
  }

  private availableDefaultCategory(): string {
    return this.categoryOptions().find((category) => category.slug === DEFAULT_PRODUCT_CATEGORY)?.slug
      ?? this.categoryOptions()[0]?.slug
      ?? '';
  }

  private stringifyOptions(values: Array<{ name?: string; priceModifier?: number; price?: number }> = []): string {
    return values.map((item) => {
      const modifier = Number(item.priceModifier ?? item.price ?? 0);
      return `${item.name ?? ''}${modifier > 0 ? ` | ${modifier}` : ''}`.trim();
    }).filter(Boolean).join('\n');
  }

  private parseReviews(value: string): Array<{ author: string; rating: number; comment: string; date?: string }> {
    return String(value ?? '').split('\n').map((line) => {
      const [author, ratingValue, comment, date] = line.split('|').map((part) => part.trim());
      const rating = Math.max(1, Math.min(5, Number(ratingValue ?? 5)));
      return author && comment ? { author, rating, comment, ...(date ? { date } : {}) } : null;
    }).filter((item): item is { author: string; rating: number; comment: string; date?: string } => Boolean(item));
  }

  async saveProduct(): Promise<void> {
    if (this.savingProduct()) return;
    this.markStepAttempted(1);
    this.markStepAttempted(3);
    const invalidStep = [1, 3].find((step) => !this.isStepValid(step));
    if (invalidStep) {
      this.formStep.set(invalidStep);
      this.scrollToSection('product-editor');
      return;
    }

    this.savingProduct.set(true);
    try {
      if (this.editId()) {
        await this.adminProducts.updateProduct(this.editId(), this.normalizedFormPayload());
      } else {
        await this.adminProducts.createProduct(this.normalizedFormPayload());
      }

      this.resetForm();
      await this.loadProducts();
      this.scrollToSection('product-management');
    } catch (error) {
      this.notifications.error('No se pudo guardar el producto', getUserFriendlyError(error));
    } finally {
      this.savingProduct.set(false);
    }
  }

  async togglePublished(product: ProductApiRecord): Promise<void> {
    try {
      await this.adminProducts.updateProduct(product._id, {
        ...this.buildProductPayload(product),
        published: !(product.published ?? true)
      });
      await this.loadProducts();
    } catch (error) {
      this.notifications.error('No se pudo cambiar publicación.', getUserFriendlyError(error));
    }
  }

  async toggleAvailability(product: ProductApiRecord): Promise<void> {
    try {
      await this.adminProducts.updateProduct(product._id, {
        ...this.buildProductPayload(product),
        available: !(product.available ?? true)
      });
      await this.loadProducts();
    } catch (error) {
      this.notifications.error('No se pudo cambiar disponibilidad.', getUserFriendlyError(error));
    }
  }

  async removeProduct(product: ProductApiRecord): Promise<void> {
    if (!await this.confirmDialog.open({ title: 'Eliminar producto', message: `Se eliminará “${product.name}” de forma permanente. Esta acción no se puede deshacer.`, confirmText: 'Eliminar', variant: 'danger' })) return;

    try {
      await this.adminProducts.deleteProduct(product._id);
      await this.loadProducts();
    } catch (error) {
      this.notifications.error('No se pudo eliminar producto.', getUserFriendlyError(error));
    }
  }

  showProductEditor(): void {
    this.scrollToSection('product-editor');
  }

  showProductManagement(): void {
    this.scrollToSection('product-management');
  }

  showCategoryManagement(): void {
    this.scrollToSection('category-management');
  }

  private scrollToSection(id: string): void {
    globalThis.setTimeout(() => globalThis.document?.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  private markStepAttempted(step: number): void {
    this.attemptedSteps.update((steps) => new Set([...steps, step]));
  }

  private shouldShowStepErrors(step: number): boolean {
    return this.attemptedSteps().has(step);
  }
}
