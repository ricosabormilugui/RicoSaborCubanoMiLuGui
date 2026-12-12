export const liquidGlassDefaults = {
  transparency: 50, blur: 14, reflection: 80, glow: 54, shadow: 26, radius: 24
};

export type GlassSettings = Record<keyof typeof liquidGlassDefaults, number>;

export function liquidGlassStyles(settings: GlassSettings): Record<string, string> {
  return {
    '--lg-transparency': `${settings.transparency}%`,
    '--lg-blur': `${settings.blur}px`,
    '--lg-reflection': `${settings.reflection}%`,
    '--lg-glow': `${settings.glow}%`,
    '--lg-depth': `${settings.shadow}px`,
    '--lg-radius': `${settings.radius}px`
  };
}
