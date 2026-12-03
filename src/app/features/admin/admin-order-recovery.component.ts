import { CurrencyPipe, DatePipe } from '@angular/common';
import { Component, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AdminOrder, OrderRecoveryInput, OrderRecoveryMode, OrderRecoveryPreview } from '../../core/models/admin-order.model';
import { AdminOrderService } from '../../core/services/admin-order.service';
import { ConfirmDialogService } from '../../core/services/confirm-dialog.service';
import { NotificationService } from '../../core/services/notification.service';
import { getUserFriendlyError } from '../../core/utils/user-friendly-error';

@Component({
  selector: 'app-admin-order-recovery',
  imports: [CurrencyPipe, DatePipe, FormsModule],
  templateUrl: './admin-order-recovery.component.html',
  styleUrl: './admin-order-recovery.component.css'
})
export class AdminOrderRecoveryComponent {
  private readonly api = inject(AdminOrderService);
  private readonly confirm = inject(ConfirmDialogService);
  private readonly notifications = inject(NotificationService);

  readonly order = input.required<AdminOrder>();
  readonly recovered = output<void>();
  readonly opened = signal(false);
  readonly preview = signal<OrderRecoveryPreview | null>(null);
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly error = signal('');
  readonly success = signal('');
  readonly mode = signal<OrderRecoveryMode>('paid');
  readonly allowCouponException = signal(false);
  readonly blocks = computed(() => {
    const plan = this.preview();
    if (!plan) return [];
    return [
      this.mode() === 'pending' ? plan.inventoryError : null,
      this.mode() === 'pending' ? plan.deliveryError : null,
      plan.couponError,
      this.mode() === 'pending' && !plan.pendingAllowed ? 'El medio de pago original no admite un nuevo plazo o ya no está disponible.' : null,
      plan.coupon?.restriction && !(this.mode() === 'paid' && this.allowCouponException()) ? plan.coupon.restriction : null
    ].filter((value): value is string => Boolean(value));
  });
  readonly discount = computed(() => this.order().couponSnapshot
    ? this.order().couponSnapshot!.discountCents / 100
    : this.order().discountAmount ?? this.order().promotions?.firstOrderDiscount?.discountAmount ?? 0);
  reason = '';
  reference = '';
  verified = false;
  alreadyDelivered = false;
  private request = 0;
  private attempt?: { fingerprint: string; key: string };

  async toggle(): Promise<void> {
    this.opened.update(value => !value);
    if (!this.opened()) return;
    if (!this.preview()) await this.refresh();
  }

  async refresh(): Promise<void> {
    const request = ++this.request;
    this.loading.set(true);
    this.error.set('');
    try {
      const result = await this.api.previewRecovery(this.order().orderId);
      if (request !== this.request) return;
      this.preview.set(result);
    } catch (error) {
      if (request !== this.request) return;
      this.preview.set(null);
      this.error.set(getUserFriendlyError(error, 'No se pudo consultar la disponibilidad.'));
    } finally {
      if (request === this.request) this.loading.set(false);
    }
  }

  async submit(): Promise<void> {
    const plan = this.preview();
    const mode = this.mode();
    if (!plan?.epoch || this.saving() || this.loading()) return;
    if (mode !== 'incident' && this.blocks().length) {
      this.error.set('La recuperación está bloqueada para la entrega original.');
      return;
    }
    const reason = this.reason.trim();
    const reference = this.reference.trim();
    if (reason.length < 5 || (mode !== 'pending' && (!this.verified || !reference))) {
      this.error.set('Indica el motivo y, cuando corresponda, confirma el pago e introduce la referencia.');
      return;
    }
    const confirmed = await this.confirm.open({
      title: mode === 'incident' ? 'Registrar incidencia de pago' : 'Recuperar ' + this.order().orderId,
      message: mode === 'incident' ? 'Se registrará el pago comunicado sin cambiar el pedido.'
        : mode === 'paid' ? (this.alreadyDelivered ? 'Se registrará el pago y el pedido quedará como entregado.' : 'Se registrará el pago verificado y se conservará la entrega original.')
        : 'Se reservará el inventario y se concederá el plazo de pago vigente.',
      confirmText: mode === 'incident' ? 'Registrar' : 'Recuperar'
    });
    if (!confirmed) return;
    const input: OrderRecoveryInput = {
      mode, epoch: plan.epoch, reason, reference, paymentVerified: this.verified,
      ...(mode === 'paid' && this.alreadyDelivered ? { alreadyDelivered: true } : {}),
      allowCouponException: this.allowCouponException()
    };
    const fingerprint = JSON.stringify(input);
    if (this.attempt?.fingerprint !== fingerprint) {
      this.attempt = { fingerprint, key: 'recovery_' + crypto.randomUUID() };
    }
    this.saving.set(true);
    this.error.set('');
    this.success.set('');
    try {
      const result = await this.api.recover(this.order().orderId, input, this.attempt.key);
      if (result.mode === 'incident') {
        this.success.set('Incidencia registrada. El pedido sigue cancelado.');
        this.attempt = undefined;
        await this.refresh();
      } else {
        const description = result.deliveryState === 'not_required' ? 'Pedido regularizado como entregado.' : result.mode === 'paid' ? 'Pago verificado.' : 'Nuevo plazo de pago concedido.';
        if (result.deliveryState === 'processed' || result.deliveryState === 'not_required') this.notifications.success('Pedido recuperado', description);
        else this.notifications.warning('Pedido recuperado', description + ' Revisa el estado de las comunicaciones.');
        this.recovered.emit();
      }
    } catch (error) {
      this.error.set(getUserFriendlyError(error, 'No se pudo recuperar el pedido.'));
    } finally {
      this.saving.set(false);
    }
  }
}
