import { RouterLink } from '@angular/router';
import { CurrencyPipe } from '@angular/common';
import { Component, OnDestroy, OnInit, computed, effect, inject, input } from '@angular/core';
import { CouponContext, CouponDraftService } from '../../core/services/coupon.service';
import { couponCapabilityNotice, CouponCapabilitiesService } from "../../core/services/coupon-capabilities.service";
import { CheckoutDraftService } from '../../core/services/checkout-draft.service';
import { IconComponent } from './icon.component';

@Component({
  selector: 'app-coupon-entry',
  imports: [CurrencyPipe, RouterLink, IconComponent],
  templateUrl: './coupon-entry.component.html',
  styleUrl: './coupon-entry.component.css'
})
export class CouponEntryComponent implements OnInit, OnDestroy {
  readonly coupon = inject(CouponDraftService);
  readonly capabilities = inject(CouponCapabilitiesService);
  readonly notice = computed(() => couponCapabilityNotice(this.capabilities.status()));
  readonly draft = inject(CheckoutDraftService);
  readonly context = input.required<CouponContext>();
  readonly cartMode = input(false);
  readonly locked = input(false);
  readonly state = computed(() => this.coupon.stateFor(this.context()));
  readonly accountNeeded = computed(() => this.state()?.reason === 'COUPON_ACCOUNT_REQUIRED');
  readonly contactNeeded = computed(() => this.state()?.reason === 'COUPON_IDENTITY_REQUIRED');
  private interval?: ReturnType<typeof setInterval>;
  private readonly refreshVisible = async () => {
    if (document.visibilityState !== 'visible' || this.locked()) return;
    await this.capabilities.refresh();
    if (this.state()?.quote) void this.coupon.refresh(this.context(), true);
  };

  constructor() {
    effect(onCleanup => {
      const context = this.context();
      if (!this.coupon.accepting() || !this.coupon.requested() || this.locked()) return;
      const timer = setTimeout(() => void this.coupon.refresh(context), 250);
      onCleanup(() => clearTimeout(timer));
    });
  }

  ngOnInit(): void {
    void this.capabilities.refresh();
    this.interval = setInterval(this.refreshVisible, 30_000);
    globalThis.addEventListener?.('focus', this.refreshVisible);
  }

  ngOnDestroy(): void {
    clearInterval(this.interval);
    globalThis.removeEventListener?.('focus', this.refreshVisible);
  }

  apply(): void {
    if (!this.coupon.accepting()) return;
    if (this.coupon.requested()) void this.coupon.refresh(this.context(), true);
    else void this.coupon.applyManaged(this.context());
  }

  setCode(code: string): void {
    this.coupon.setCode(code);
  }

  useContact(email: HTMLInputElement, phone: HTMLInputElement): void {
    if (!email.reportValidity() || !phone.reportValidity()) return;
    this.draft.save({ email: email.value.trim(), phoneNumber: phone.value.replace(/\D/g, '') });
  }
}
