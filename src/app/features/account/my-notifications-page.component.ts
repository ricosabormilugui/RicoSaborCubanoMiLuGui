import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { NotificationCenterService, ActivityFilters } from '../../core/services/notification-center.service';
import { UserNotificationListComponent } from '../../shared/ui/user-notification-list.component';
import { NotificationSourceSelectorComponent } from '../../shared/ui/notification-source-selector.component';

@Component({
  standalone: true, imports: [UserNotificationListComponent, NotificationSourceSelectorComponent],
  template: `
    <section class="notification-history lg-content">
      <header class="purchase-panel lg-panel"><div><p class="eyebrow">CENTRO DE AVISOS</p><h1 class="purchase-title">{{ service.isAccount() ? 'Mis notificaciones y actividad' : 'Actividad reciente' }}</h1><p class="intro">Los avisos importantes, siempre a mano.</p></div>
        <button type="button" class="btn btn-secondary lg-button" [disabled]="!service.sourceUnreadCount() || service.busy()" (click)="service.markAllRead()">{{ service.isAccountSource() ? 'Marcar notificaciones como leídas' : 'Marcar actividad como leída' }}</button>
        @if (!service.isAccountSource()) { <button type="button" class="btn btn-secondary lg-button" [disabled]="!service.localCount()" (click)="service.clearLocal()">Limpiar actividad</button> }
      </header>
      <app-notification-source-selector />
      @if (service.storageWarning()) { <p class="state lg-notice" role="status">{{ service.storageWarning() }}</p> }
        <div class="filters" role="group" aria-label="Filtrar notificaciones">
          @for (option of options(); track option.id) { <button type="button" class="lg-choice" [class.active]="selected() === option.id" [attr.aria-pressed]="selected() === option.id" [disabled]="service.busy()" (click)="filter(option.id)">{{ option.label }}</button> }
          <span class="unread-count" aria-live="polite">{{ service.sourceUnreadCount() }} sin leer</span>
        </div>
        @if (service.error()) { <div class="state card lg-panel" role="alert"><p>{{ service.error() }}</p><button class="btn btn-secondary lg-button" type="button" (click)="reload()">Reintentar</button></div> }
        <div [attr.aria-busy]="service.loading().history"><app-user-notification-list [items]="service.history()" /></div>
        @if (service.loading().history) { <p class="state" role="status">Cargando notificaciones…</p> }
        @else if (!service.history().length && !service.error()) { <div class="state card lg-panel"><h2>{{ selected() !== 'all' ? 'No hay avisos con este filtro' : service.isAccountSource() ? 'No hay notificaciones de cuenta' : 'No tienes actividad reciente' }}</h2><p>{{ service.isAccountSource() ? 'Aquí aparecerán las novedades de tus pedidos y tu cuenta.' : 'Aquí aparecerán las acciones importantes de esta identidad.' }}</p></div> }
        @if (service.nextCursor()) { <div class="load-more"><button type="button" class="btn btn-secondary lg-button" [disabled]="service.loading().history || service.busy()" (click)="loadMore()">Cargar más</button></div> }
    </section>
  `,
  styles: [`
    .notification-history{max-width:850px;margin:0 auto;padding:1rem 0 2rem;color:var(--text-main)}header{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:1rem;margin-bottom:1.5rem}.eyebrow{font-size:.7rem;letter-spacing:.12em;font-weight:800;color:var(--accent-green);margin:0 0 .4rem}h1{font-size:clamp(1.7rem,5vw,2.3rem);margin:0}.intro{color:var(--text-soft);margin:.5rem 0 0;font-size:.95rem}.filters{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem;margin:0 0 1rem}.filters button{font:inherit;font-size:.85rem;min-height:44px;padding:.5rem 1rem;border:1px solid var(--border-soft);border-radius:99px;background:var(--surface-1);color:var(--text-soft);cursor:pointer}.filters button.active{background:var(--brand-blue);color:var(--on-accent);border-color:var(--brand-blue);font-weight:800}.unread-count{font-size:.8rem;color:var(--text-soft);margin-inline-start:auto}.state{text-align:center;padding:2rem 1rem;color:var(--text-soft)}.state h2{font-size:1.2rem;color:var(--text-main)}.load-more{text-align:center;padding:1rem}button:disabled{opacity:.55;cursor:default}button:focus-visible,a:focus-visible{outline:2px solid var(--accent-green);outline-offset:3px}@media(max-width:480px){header{align-items:stretch;flex-direction:column}.filters{gap:.4rem}.filters button{padding:.5rem .8rem}.unread-count{width:100%;margin:.3rem 0}}
  `]
})
export class MyNotificationsPageComponent {
  readonly service = inject(NotificationCenterService);
  readonly selected = signal('all');
  readonly options = computed(() => [{ id: 'all', label: 'Todas' }, { id: 'unread', label: 'Sin leer' }, ...(this.service.isAccountSource() ? [{ id: 'order', label: 'Pedidos' }, { id: 'account', label: 'Cuenta' }] : [{ id: 'success', label: 'Completadas' }, { id: 'error', label: 'Errores' }])]);
  constructor() { effect(() => { this.service.session(); this.service.source(); untracked(() => { this.selected.set('all'); void this.enter(); }); }); }
  private async enter(): Promise<void> { await this.service.review(); this.reload(); }
  filters(): ActivityFilters { return this.selected() === 'unread' ? { read: false } : this.selected() === 'all' ? {} : { type: this.selected() as ActivityFilters['type'] }; }
  filter(value: string): void { this.selected.set(value); this.reload(); }
  reload(): void { void this.service.load('history', this.filters()); void this.service.refreshCount(); }
  loadMore(): void { void this.service.load('history', this.filters(), true); }
}
