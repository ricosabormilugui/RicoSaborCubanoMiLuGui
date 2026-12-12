import { ChangeDetectionStrategy, Component, ViewEncapsulation, computed, signal } from '@angular/core';
import { BRAND_CONFIG, getBrandLogo } from '../../core/config/brand.config';
import { GlassIcon } from '../../shared/ui/liquid-glass-icons';
import { GlassSettings, liquidGlassDefaults, liquidGlassStyles } from '../../shared/ui/liquid-glass-settings';
import { LabIconComponent } from './lab-icon.component';

const controls = [
  { key: 'transparency', label: 'Transparencia', min: 0, max: 85, unit: '%' },
  { key: 'blur', label: 'Desenfoque', min: 0, max: 24, unit: ' px' },
  { key: 'reflection', label: 'Reflejos', min: 0, max: 100, unit: '%' },
  { key: 'glow', label: 'Halo', min: 0, max: 100, unit: '%' },
  { key: 'shadow', label: 'Profundidad', min: 0, max: 40, unit: ' px' },
  { key: 'radius', label: 'Radio', min: 8, max: 40, unit: ' px' }
] as const;
type Control = typeof controls[number]['key'];

const presets = {
  'Crystal Soft': { transparency: 20, blur: 7, reflection: 46, glow: 19, shadow: 13, radius: 16 },
  'Liquid Glass': liquidGlassDefaults,
  'Deep Crystal': { transparency: 68, blur: 20, reflection: 98, glow: 78, shadow: 38, radius: 32 }
} satisfies Record<string, GlassSettings>;
type Preset = keyof typeof presets;
type LabTheme = 'dark' | 'light';
type Tab = 'Contacto' | 'Entrega' | 'Pago';
type Panel = 'search' | 'notifications' | 'confirm' | 'menu';
type IconExample = readonly [GlassIcon, string];

@Component({
  selector: 'app-root',
  imports: [LabIconComponent],
  templateUrl: './ui-lab.component.html',
  styleUrls: ['../../shared/ui/liquid-glass.css', './ui-lab.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.ShadowDom
})
export class UiLabComponent {
  protected readonly brand = BRAND_CONFIG.name;
  protected readonly theme = signal<LabTheme>('dark');
  protected readonly logo = computed(() => getBrandLogo(this.theme()));
  protected readonly settings = signal<GlassSettings>(presets['Liquid Glass']);
  protected readonly opticalStyles = computed(() => liquidGlassStyles(this.settings()));
  protected readonly presetOptions: Preset[] = ['Crystal Soft', 'Liquid Glass', 'Deep Crystal'];
  protected readonly selectedPreset = computed(() => this.presetOptions.find(name =>
    controls.every(({ key }) => presets[name][key] === this.settings()[key])));
  protected readonly controls = controls;
  protected readonly panel = signal<Panel>('search');
  protected readonly destructive = signal(false);
  protected readonly toast = signal('');
  protected readonly cookies = signal(false);
  protected readonly marketingCookies = signal(false);
  protected readonly query = signal('');
  protected readonly suggestions = computed(() => {
    const query = this.query().trim().toLocaleLowerCase('es');
    return ['Croquetas de jamón', 'Tarta de tres leches', 'Tamal cubano'].filter(
      product => !query || product.toLocaleLowerCase('es').includes(query)
    );
  });
  protected readonly quantity = signal(2);
  protected readonly money = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' });
  protected readonly tab = signal<Tab>('Contacto');
  protected readonly tabs: readonly Tab[] = ['Contacto', 'Entrega', 'Pago'];
  protected readonly delivery = signal<'pickup' | 'delivery'>('pickup');
  protected readonly slot = signal('12:00–14:00');
  protected readonly slots = ['12:00–14:00', '14:00–16:00', '18:00–20:00'];
  protected readonly payment = signal<'bizum' | 'cash'>('bizum');
  protected readonly loading = signal(false);
  protected readonly confirmed = signal(false);
  protected readonly unread = signal(true);
  protected readonly formError = signal('');

  protected readonly buttonSamples = [
    { appearance: 'primary', icon: 'confirmed', label: 'Confirmar pedido' },
    { appearance: 'secondary', icon: 'basket', label: 'Continuar con la compra' },
    { appearance: 'tertiary', icon: 'edit', label: 'Editar pedido' },
    { appearance: 'outline', icon: 'coupon', label: 'Aplicar cupón' },
    { appearance: 'secondary', icon: 'save', label: 'Guardar cambios' },
    { appearance: 'danger', icon: 'trash', label: 'Eliminar producto' },
    { appearance: 'email', icon: 'mail', label: 'Enviar justificante por email' },
    { appearance: 'whatsapp', icon: 'whatsapp', label: 'Enviar justificante por WhatsApp' }
  ] as const;

  protected readonly iconGroups: readonly { label: string; examples: readonly IconExample[] }[] = [
    { label: 'Navegación y cuenta', examples: [
      ['menu', 'Menú'], ['bell', 'Notificaciones'], ['basket', 'Carrito'], ['search', 'Buscador'],
      ['phone', 'Contacto'], ['user', 'Perfil'], ['heart', 'Favoritos'], ['sun', 'Tema claro'],
      ['moon', 'Tema oscuro'], ['orders', 'Mis pedidos'], ['logout', 'Cerrar sesión']
    ] },
    { label: 'Compra', examples: [
      ['contact', 'Datos de contacto'], ['truck', 'Entrega a domicilio'], ['store', 'Recogida'],
      ['calendar', 'Calendario'], ['clock', 'Horario'], ['pin', 'Ubicación'], ['bizum', 'Bizum'],
      ['cash', 'Efectivo'], ['coupon', 'Cupón'], ['receipt', 'Justificante'],
      ['confirmed', 'Pedido confirmado'], ['pending', 'Pago pendiente']
    ] },
    { label: 'Acciones', examples: [
      ['edit', 'Editar'], ['check', 'Confirmar'], ['save', 'Guardar'], ['trash', 'Eliminar'],
      ['plus', 'Añadir'], ['minus', 'Reducir'], ['refresh', 'Actualizar'], ['mail', 'Email'],
      ['whatsapp', 'WhatsApp'], ['close', 'Cerrar'], ['cancel', 'Cancelar']
    ] }
  ];

  protected applyPreset(preset: Preset): void {
    this.settings.set(presets[preset]);
  }

  protected updateSetting(key: Control, value: string): void {
    this.settings.update(settings => ({ ...settings, [key]: Number(value) }));
  }

  protected changeQuantity(amount: number): void {
    this.quantity.update(value => Math.min(9, Math.max(1, value + amount)));
  }

  protected openPanel(dialog: HTMLDialogElement, panel: Panel, destructive = false): void {
    this.panel.set(panel);
    this.destructive.set(destructive);
    if (panel === 'search') this.query.set('');
    dialog.showModal();
  }

  protected confirmSample(dialog: HTMLDialogElement): void {
    if (this.destructive()) {
      this.toast.set('Eliminación simulada.');
    } else {
      this.confirmed.set(true);
      this.toast.set('Pedido de demostración confirmado.');
    }
    dialog.close();
  }

  protected activateTab(event: KeyboardEvent, index: number): void {
    const size = this.tabs.length;
    const positions: Record<string, number> = {
      ArrowLeft: (index + size - 1) % size,
      ArrowRight: (index + 1) % size,
      Home: 0,
      End: size - 1
    };
    const next = positions[event.key];
    if (next === undefined) return;
    event.preventDefault();
    this.tab.set(this.tabs[next]);
    const control = event.currentTarget as HTMLButtonElement;
    control.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }

  protected submitContact(event: SubmitEvent): void {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    if (!form.checkValidity()) {
      this.formError.set('Revisa el nombre y el correo electrónico.');
      form.reportValidity();
      return;
    }
    this.formError.set('');
    this.toast.set('Contacto guardado en la demostración.');
  }

  protected async runLoadingSample(): Promise<void> {
    this.loading.set(true);
    await new Promise(resolve => setTimeout(resolve, 750));
    this.loading.set(false);
    this.toast.set('Carga completada.');
  }
}
