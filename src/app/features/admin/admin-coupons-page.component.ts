import { CurrencyPipe, DatePipe, registerLocaleData } from '@angular/common';
import localeEs from '@angular/common/locales/es';
import { Component, HostListener, ElementRef, Injector, LOCALE_ID, OnInit, afterNextRender, inject, signal, viewChild } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AdminCoupon, AdminCouponService, CouponAssignment, CouponAssignmentMode, CouponDefinition, CouponEligibility, CouponRedemption, CouponSummary, CouponUsage, couponAssignmentMessage, formatCouponValue } from '../../core/services/admin-coupon.service';
import { couponCapabilityNotice } from '../../core/services/coupon-capabilities.service';
import { AdminCustomerService } from '../../core/services/admin-customer.service';
import { AdminCustomer } from '../../core/models/admin-customer.model';
import { AdminProductService } from '../../core/services/admin-product.service';
import { ConfirmDialogService } from '../../core/services/confirm-dialog.service';
import { ProductCategoryService } from '../../core/services/product-category.service';

registerLocaleData(localeEs);

interface CouponForm extends Omit<CouponDefinition, 'value' | 'minimumSubtotalCents' | 'startsAt' | 'endsAt'> {
  amount: number | null;
  minimum: number | null;
  startsAt: string;
  endsAt: string;
}

const emptyForm = (): CouponForm => ({
  code: '', type: 'percent', amount: null, minimum: null, enabled: false,
  startsAt: '', endsAt: '', maxUses: null, maxUsesPerCustomer: null,
  firstOrderOnly: false, eligibility: 'all', assignmentMode: 'general', assignmentDays: null, allowSaleItems: true, productIds: [], categories: []
});

function localDate(value: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

@Component({
  selector: 'app-admin-coupons-page',
  imports: [CurrencyPipe, DatePipe, FormsModule, RouterLink],
  providers: [{ provide: LOCALE_ID, useValue: 'es-ES' }],
  templateUrl: './admin-coupons-page.component.html',
  styleUrl: './admin-coupons-page.component.css'
})
export class AdminCouponsPageComponent implements OnInit {
  private readonly api = inject(AdminCouponService);
  private readonly customerApi = inject(AdminCustomerService);
  private readonly productsApi = inject(AdminProductService);
  private readonly categoryApi = inject(ProductCategoryService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly injector = inject(Injector);
  private readonly editorTitle = viewChild<ElementRef<HTMLElement>>('editorTitle');

  readonly coupons = signal<AdminCoupon[]>([]);
  readonly summary = signal<CouponSummary | null>(null);
  readonly cursor = signal<string | null>(null);
  readonly loading = signal(false);
  readonly listError = signal('');
  readonly summaryError = signal(false);
  readonly saving = signal(false);
  readonly success = signal('');
  readonly actionError = signal('');
  readonly catalogError = signal('');
  readonly catalogLoading = signal(false);
  readonly categories = this.categoryApi.categories;
  readonly products = signal<{ id: string; name: string }[]>([]);
  readonly history = signal<{ code: string; rows: CouponRedemption[]; cursor: string | null; usage?: CouponUsage } | null>(null);
  readonly historyLoading = signal(false);
  readonly historyError = signal('');
  readonly eligibilityLabels: Record<CouponEligibility, string> = {
    all: 'Todos los clientes', first: 'Primera compra', second: 'Segunda compra',
    returning: 'Clientes recurrentes', specific: 'Clientes específicos'
  };
  readonly modeLabels: Record<CouponAssignmentMode, string> = {
    general: 'General', manual: 'Manual', automatic: 'Automática al completar un pedido'
  };
  readonly assignments = signal<{ code: string; rows: CouponAssignment[]; cursor: string | null } | null>(null);
  readonly assignmentBusy = signal(false);
  readonly assignmentError = signal('');
  readonly customerResults = signal<AdminCustomer[]>([]);
  readonly customersLoading = signal(false);
  customerSearch = '';
  selectedCustomer = '';

  readonly stateLabels = { reserved: 'Reservado', consumed: 'Consumido', released: 'Liberado' };
  filters = { search: '', status: '', type: '', validity: '' };
  private appliedFilters = { ...this.filters };
  private catalogLoaded = false;
  form: CouponForm | null = null;
  editing: AdminCoupon | null = null;
  productSearch = '';

  ngOnInit(): void {
    void this.load();
    void this.loadSummary();
  }

  async load(after = ''): Promise<void> {
    if (this.loading()) return;
    if (!after) this.appliedFilters = { ...this.filters };
    this.loading.set(true);
    this.listError.set('');
    try {
      const page = await this.api.list(this.appliedFilters, after);
      this.coupons.set(after ? [...this.coupons(), ...page.items] : page.items);
      this.cursor.set(page.nextCursor);
      if (!after) this.history.set(null);
    } catch (error) {
      this.listError.set(this.message(error));
    } finally {
      this.loading.set(false);
    }
  }

  readonly capabilityNotice = couponCapabilityNotice;

  @HostListener('window:focus')
  async loadSummary(): Promise<void> {
    this.summaryError.set(false);
    try {
      this.summary.set(await this.api.summary());
    } catch {
      this.summary.set(null);
      this.summaryError.set(true);
    }
  }

  async loadCatalog(): Promise<void> {
    if (this.catalogLoaded || this.catalogLoading()) return;
    this.catalogLoading.set(true);
    this.catalogError.set('');
    try {
      const [products] = await Promise.all([this.productsApi.listProducts(), this.categoryApi.loadAdminCategories()]);
      this.products.set(products.map(product => ({ id: product._id, name: product.name })));
      this.catalogLoaded = true;
    } catch (error) {
      this.catalogError.set(this.message(error));
    } finally {
      this.catalogLoading.set(false);
    }
  }

  start(coupon?: AdminCoupon): void {
    this.actionError.set('');
    this.success.set('');
    this.productSearch = '';
    this.editing = coupon ?? null;
    this.form = coupon ? {
      ...coupon, eligibility: coupon.eligibility ?? (coupon.firstOrderOnly ? 'first' : 'all'),
      assignmentMode: coupon.assignmentMode ?? 'general', assignmentDays: coupon.assignmentDays ?? null, amount: coupon.value / 100, minimum: coupon.minimumSubtotalCents / 100,
      startsAt: localDate(coupon.startsAt), endsAt: localDate(coupon.endsAt)
    } : emptyForm();
    void this.loadCatalog();
    afterNextRender(() => this.editorTitle()?.nativeElement.focus(), { injector: this.injector });
  }

  cancel(): void {
    this.form = null;
    this.editing = null;
    this.actionError.set('');
  }

  visibleProducts() {
    const query = this.productSearch.trim().toLocaleLowerCase();
    return this.products().filter(product => product.name.toLocaleLowerCase().includes(query) || product.id.includes(query));
  }

  missingSelections(key: 'productIds' | 'categories', values: string[]) {
    if (!this.catalogLoaded) return [];
    const available = key === 'productIds' ? this.products().map(product => product.id) : this.categories().map(category => category.slug);
    return values.filter(value => !available.includes(value));
  }

  toggleSelection(key: 'productIds' | 'categories', id: string, checked: boolean): void {
    if (!this.form) return;
    const values = this.form[key];
    this.form[key] = checked ? [...values, id] : values.filter(value => value !== id);
  }

  isLocked(coupon: AdminCoupon): boolean {
    return Boolean(coupon.archivedAt || coupon.readOnly);
  }

  async save(ngForm: NgForm): Promise<void> {
    if (!this.form || this.saving()) return;
    this.actionError.set('');
    const { amount, minimum, startsAt, endsAt, code, ...fields } = this.form;
    const normalizedCode = code.toUpperCase().replace(/\s+/g, '');
    if (ngForm.invalid || amount === null || !/^[A-Z0-9_-]{1,48}$/.test(normalizedCode)) {
      this.actionError.set('Revisa el código, el valor del descuento y los límites indicados.');
      return;
    }
    const value = Math.round(amount * 100);
    const minimumSubtotalCents = Math.round((minimum ?? 0) * 100);
    const validMoney = (decimal: number, cents: number) => Number.isSafeInteger(cents) && Math.abs(decimal * 100 - cents) < 0.000001;
    if (!validMoney(amount, value) || !validMoney(minimum ?? 0, minimumSubtotalCents)) {
      this.actionError.set('Usa como máximo dos decimales en los importes y porcentajes.');
      return;
    }
    if ([fields.maxUses, fields.maxUsesPerCustomer].some(limit => limit !== null && (!Number.isSafeInteger(limit) || limit < 1))) {
      this.actionError.set('Los límites deben ser enteros positivos. Deja el campo vacío si es ilimitado.');
      return;
    }
    if (fields.assignmentDays != null && (!Number.isSafeInteger(fields.assignmentDays) || fields.assignmentDays < 1 || fields.assignmentDays > 3650)) {
      this.actionError.set('La caducidad individual debe ser de 1 a 3650 días.');
      return;
    }
    const previous = this.editing;
    const inputDate = (value: string, original?: string | null) => {
      if (!value) return null;
      if (original && value === localDate(original)) return original;
      const timestamp = new Date(value);
      if (!Number.isFinite(timestamp.getTime())) return undefined;
      const iso = timestamp.toISOString();
      return localDate(iso) === value ? iso : undefined;
    };
    const start = inputDate(startsAt, previous?.startsAt);
    const end = inputDate(endsAt, previous?.endsAt);
    if (start === undefined || end === undefined) {
      this.actionError.set('Selecciona fechas válidas en la zona horaria del dispositivo.');
      return;
    }
    if (start && end && start >= end) {
      this.actionError.set('El fin de vigencia debe ser posterior al inicio.');
      return;
    }
    const definition = {
      ...fields, code: normalizedCode, value, minimumSubtotalCents, startsAt: start, endsAt: end,
      firstOrderOnly: fields.eligibility === 'first',
      assignmentDays: fields.assignmentMode === 'general' ? null : fields.assignmentDays
    };
    const confirmed = previous || definition.enabled
      ? await this.dialogs.open({
          title: previous ? 'Guardar cambios' : 'Crear cupón habilitado',
          message: 'La configuración se aplicará a las nuevas reservas cuando el motor esté operativo.',
          confirmText: 'Guardar'
        })
      : true;
    if (!confirmed) return;
    await this.change(async () => {
      await this.api.save(definition, previous?.code);
      this.cancel();
    }, previous ? 'Cupón actualizado.' : 'Cupón creado.');
  }

  async setEnabled(coupon: AdminCoupon): Promise<void> {
    const verb = coupon.enabled ? 'Desactivar' : 'Activar';
    if (this.isLocked(coupon) || !await this.dialogs.open({
      title: verb + ' ' + coupon.code,
      message: coupon.enabled ? 'El código dejará de aceptar nuevas reservas.' : 'El código podrá aceptar nuevas reservas según sus condiciones cuando el motor esté operativo.',
      confirmText: verb
    })) return;
    await this.change(() => this.api.save({ ...coupon, enabled: !coupon.enabled }, coupon.code), 'Estado actualizado.');
  }

  async archive(coupon: AdminCoupon): Promise<void> {
    if (this.isLocked(coupon) || !await this.dialogs.open({
      title: 'Archivar ' + coupon.code,
      message: 'El código quedará inactivo de forma permanente y su historial seguirá disponible.',
      confirmText: 'Archivar',
      variant: 'danger'
    })) return;
    await this.change(() => this.api.archive(coupon.code), 'Cupón archivado.');
  }

  setEligibility(eligibility: CouponEligibility): void {
    if (!this.form) return;
    this.form.eligibility = eligibility;
    if (eligibility === 'specific') this.form.assignmentMode = 'manual';
    if (eligibility === 'first' && this.form.assignmentMode === 'automatic') this.form.assignmentMode = 'general';
  }

  async searchCustomers(): Promise<void> {
    if (this.customersLoading()) return;
    this.customersLoading.set(true);
    this.assignmentError.set('');
    try {
      const result = await this.customerApi.listCustomers({ search: this.customerSearch, limit: 25 });
      this.customerResults.set(result.customers);
    } catch (error) {
      this.assignmentError.set(this.message(error));
    } finally {
      this.customersLoading.set(false);
    }
  }

  async openAssignments(code: string, after = ''): Promise<void> {
    if (this.assignmentBusy()) return;
    const previous = this.assignments();
    this.assignmentBusy.set(true);
    this.assignmentError.set('');
    if (!after) this.assignments.set({ code, rows: [], cursor: null });
    try {
      const page = await this.api.assignments(code, after);
      this.assignments.set({ code, rows: after ? [...(previous?.rows ?? []), ...page.items] : page.items, cursor: page.nextCursor });
    } catch (error) {
      this.assignmentError.set(this.message(error));
    } finally {
      this.assignmentBusy.set(false);
    }
  }

  async assign(code: string): Promise<void> {
    if (!this.selectedCustomer || this.assignmentBusy()) return;
    if (!await this.dialogs.open({
      title: 'Asignar ' + code,
      message: 'Se dará acceso al cliente seleccionado. Podrás copiar el mensaje desde el registro de asignaciones.',
      confirmText: 'Asignar'
    })) return;
    this.assignmentBusy.set(true);
    this.assignmentError.set('');
    this.success.set('');
    try {
      const row = await this.api.assign(code, this.selectedCustomer);
      this.success.set('Asignación guardada.');
      this.assignmentBusy.set(false);
      await this.openAssignments(code);
      const current = this.assignments();
      if (current?.code === code && !current.rows.some(item => item._id === row._id)) {
        this.assignments.set({ ...current, rows: [row, ...current.rows] });
      }
    } catch (error) {
      this.assignmentError.set(this.message(error));
    } finally {
      this.assignmentBusy.set(false);
    }
  }

  assignmentExpired(row: CouponAssignment): boolean {
    return Boolean(row.expiresAt && row.expiresAt <= new Date().toISOString());
  }

  async copyAssignment(row: CouponAssignment, message = false): Promise<void> {
    try {
      const content = message
        ? couponAssignmentMessage(row, row.customerName)
        : row.code;
      await navigator.clipboard.writeText(content);
      this.success.set(message ? 'Mensaje copiado.' : 'Código copiado.');
    } catch {
      this.assignmentError.set('No se pudo copiar. Selecciona el código o la clave para copiarlos manualmente.');
    }
  }

  async openHistory(code: string, after = ''): Promise<void> {
    const previous = this.history();
    if (this.historyLoading()) return;
    this.historyError.set('');
    if (!after && previous?.code === code && previous.usage) {
      this.history.set(null);
      return;
    }
    if (!after) this.history.set({ code, rows: [], cursor: null });
    this.historyLoading.set(true);
    try {
      const page = await this.api.history(code, after);
      if (this.history()?.code !== code) return;
      this.history.set({ code, rows: after ? [...(previous?.rows ?? []), ...page.items] : page.items, cursor: page.nextCursor, usage: page.usage });
    } catch (error) {
      this.historyError.set(this.message(error));
    } finally {
      this.historyLoading.set(false);
    }
  }

  readonly discountLabel = formatCouponValue;

  validity(coupon: AdminCoupon): string {
    const now = new Date().toISOString();
    if (coupon.endsAt && coupon.endsAt <= now) return 'Vencido';
    if (coupon.startsAt && coupon.startsAt > now) return 'Programado';
    return 'Vigente';
  }

  private async change(operation: () => Promise<unknown>, message: string): Promise<void> {
    if (this.saving()) return;
    this.saving.set(true);
    this.actionError.set('');
    this.success.set('');
    try {
      await operation();
      this.success.set(message);
      await Promise.all([this.load(), this.loadSummary()]);
    } catch (error) {
      this.actionError.set(this.message(error));
    } finally {
      this.saving.set(false);
    }
  }

  private message(error: unknown): string {
    return error instanceof Error ? error.message : 'No se pudo completar la operación.';
  }
}
