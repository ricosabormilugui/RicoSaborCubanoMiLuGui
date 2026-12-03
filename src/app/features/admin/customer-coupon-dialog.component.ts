import { Component, ElementRef, afterNextRender, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { AdminCustomer } from '../../core/models/admin-customer.model';
import { AdminCouponService, CouponAssignment, CustomerCouponOption, couponAssignmentMessage, formatCouponValue } from '../../core/services/admin-coupon.service';
import { buildWhatsAppCustomerUrl } from '../../core/config/whatsapp.config';

@Component({
  selector: 'app-customer-coupon-dialog',
  templateUrl: './customer-coupon-dialog.component.html',
  styleUrl: './customer-coupon-dialog.component.css'
})
export class CustomerCouponDialogComponent {
  private readonly api = inject(AdminCouponService);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  readonly customer = input.required<AdminCustomer>();
  readonly closed = output<void>();
  readonly assigned = output<string>();
  readonly options = signal<CustomerCouponOption[]>([]);
  readonly loading = signal(true);
  readonly saving = signal(false);
  readonly error = signal('');
  readonly selected = signal('');
  readonly result = signal<CouponAssignment | null>(null);
  readonly copied = signal(false);
  readonly eligible = computed(() => this.options().filter(option => !option.reason));
  readonly incompatible = computed(() => this.options().filter(option => option.reason));
  readonly selection = computed(() => this.eligible().find(option => option.code === this.selected()));
  readonly whatsapp = computed(() => buildWhatsAppCustomerUrl(this.customer().phone));
  readonly formatValue = formatCouponValue;

  constructor() {
    afterNextRender(() => {
      this.dialog().nativeElement.showModal();
      void this.load();
    });
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set('');
    try {
      const response = await this.api.customerOptions(this.customer().id);
      this.options.set(response.items);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'No se pudieron consultar los cupones.');
    } finally {
      this.loading.set(false);
    }
  }

  async assign(event: Event): Promise<void> {
    event.preventDefault();
    const selection = this.selection();
    if (!selection || this.saving() || this.result()) return;
    this.saving.set(true);
    this.error.set('');
    try {
      const id = this.customer().id;
      this.result.set(await this.api.assign(selection.code, id));
      this.assigned.emit(id);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : 'No se pudo asignar el cupón.');
    } finally {
      this.saving.set(false);
    }
  }

  async copy(): Promise<void> {
    const row = this.result();
    if (!row) return;
    try {
      await navigator.clipboard.writeText(this.message(row));
      this.copied.set(true);
      this.error.set('');
    } catch {
      this.error.set('No se pudo copiar. Puedes seleccionar el mensaje y copiarlo manualmente.');
    }
  }

  message(row: CouponAssignment): string {
    return couponAssignmentMessage(row, this.customer().fullName);
  }

  close(event?: Event): void {
    event?.preventDefault();
    if (this.saving()) return;
    this.dialog().nativeElement.close();
    this.closed.emit();
  }
}
