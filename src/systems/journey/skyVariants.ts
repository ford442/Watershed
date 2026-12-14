/**
 * skyVariants.ts — the Journey's sky grades (#611 A), apart from the other
 * cosmetics tables: EnhancedSky reads them every frame from the boot path, the
 * hull / paddle / prop-pack tables (cosmetics.ts) load with their lazy readers.
 */

/**
 * A sky grade for one time of day: the fog / horizon colour the sky leans to in
 * that phase, and how far. Look only — the sun, the clock and everything the sim
 * reads stay as they were.
 */
export interface SkyVariant {
  readonly phase: 'dawn' | 'golden' | 'night';
  readonly color: string;
  /** Lerp weight at the phase's peak (scaled by the phase factor each frame). */
  readonly weight: number;
  /** Extra star / milky-way opacity at night (0 = as is). */
  readonly starBoost: number;
}

export const SKY_VARIANTS: Readonly<Record<string, SkyVariant | null>> = {
  'sky.natural': null,
  'sky.pastelDawn': { phase: 'dawn', color: '#f0b3cf', weight: 0.55, starBoost: 0 },
  'sky.emberDusk': { phase: 'golden', color: '#ff5a2e', weight: 0.5, starBoost: 0 },
  'sky.aurora': { phase: 'night', color: '#0d4a44', weight: 0.75, starBoost: 0.5 },
};
