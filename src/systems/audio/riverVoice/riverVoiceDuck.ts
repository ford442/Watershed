/**
 * riverVoiceDuck.ts — the river voice ducks under captioned sounds.
 *
 * With captions on (and only then: `emitCaption` is silent otherwise), every
 * caption is a sound the player is meant to notice — an impact, a capsize, a
 * hazard's warning — so the river steps back for it: down to DEPTH over ATTACK,
 * held while the caption is up, back over RELEASE. Hazard captions (priority 3)
 * hold longer, as their lines do. Pure; stepped by the render frame.
 */

export const RIVER_DUCK = Object.freeze({
  /** Gain while ducked (≈ −7 dB). */
  depth: 0.45,
  /** Time constants (s). */
  attack: 0.06,
  release: 0.6,
  /** How long a caption holds the duck (s): CaptionLayer's line times, a little shorter. */
  hold: 1.6,
  holdHazard: 3,
});

export class RiverVoiceDuck {
  gain = 1;
  private hold = 0;

  /** A caption of `priority` went up. */
  trigger(priority: number): void {
    const hold = priority >= 3 ? RIVER_DUCK.holdHazard : RIVER_DUCK.hold;
    if (hold > this.hold) this.hold = hold;
  }

  /** Advance `dt` seconds; returns the gain multiplier. */
  step(dt: number): number {
    if (!(dt > 0) || !Number.isFinite(dt)) return this.gain;
    const target = this.hold > 0 ? RIVER_DUCK.depth : 1;
    this.hold = Math.max(0, this.hold - dt);
    const tau = target < this.gain ? RIVER_DUCK.attack : RIVER_DUCK.release;
    this.gain += (target - this.gain) * (1 - Math.exp(-dt / tau));
    return this.gain;
  }

  reset(): void {
    this.gain = 1;
    this.hold = 0;
  }
}
