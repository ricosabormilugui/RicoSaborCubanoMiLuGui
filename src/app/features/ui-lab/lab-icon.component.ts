import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { crystalIconPaths, GlassIcon } from '../../shared/ui/liquid-glass-icons';

@Component({
  selector: 'lab-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
      <path [attr.d]="paths[name()]" />
    </svg>
  `,
  styles: `
    :host { display: inline-flex; flex: none; width: var(--icon-size, 1.2rem); height: var(--icon-size, 1.2rem); }
    svg { display: block; width: 100%; height: 100%; }
  `
})
export class LabIconComponent {
  readonly name = input.required<GlassIcon>();
  protected readonly paths = crystalIconPaths;
}
