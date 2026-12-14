/**
 * ReactiveAudio.test.tsx
 *
 * Tests for the ReactiveAudio component, specifically validating guards
 * against non-finite (NaN/Infinity) values in volume calculations.
 */

import fs from 'fs';
import path from 'path';
import { AUDIO_CONFIG } from '../constants/audioConfig';
import {
  createReactiveMixFrame,
  createReactiveMixState,
  stepReactiveMix,
  type ReactiveMixInputs,
} from '../systems/audio/reactiveMix';

const inputs = (patch: Partial<ReactiveMixInputs> = {}): ReactiveMixInputs => ({
  delta: 1 / 60,
  playerSpeed: 12,
  flowSpeed: 2,
  turbulence: 0.6,
  lowQuality: false,
  glacial: false,
  music: 1,
  sfx: 1,
  wetnessMuffle: 1,
  ...patch,
});

describe('ReactiveAudio', () => {
  it('should have guards against non-finite delta values', () => {
    const sourceFile = fs.readFileSync(
      path.join(__dirname, 'ReactiveAudio.tsx'),
      'utf-8'
    );
    
    // Check for delta guard - ensures delta is finite and > 0
    expect(sourceFile).toContain('!isFinite(delta)');
    expect(sourceFile).toContain('delta <= 0');
  });

  it('should handle velocity values from Rapier with isFinite guards', () => {
    const sourceFile = fs.readFileSync(
      path.join(__dirname, 'ReactiveAudio.tsx'),
      'utf-8'
    );
    
    // Check that velocity components are guarded
    expect(sourceFile).toContain('isFinite(vel.x) ? vel.x : 0');
    expect(sourceFile).toContain('isFinite(vel.z) ? vel.z : 0');
  });

  it('should handle flow speed with isFinite guards', () => {
    const sourceFile = fs.readFileSync(
      path.join(__dirname, 'ReactiveAudio.tsx'),
      'utf-8'
    );
    
    // Check that flow speed is guarded
    expect(sourceFile).toContain('isFinite(rawFlowSpeed) ? rawFlowSpeed : 1');
  });

  it('mounts SpeedWindAudio for the continuous speed wind bed', () => {
    const sourceFile = fs.readFileSync(
      path.join(__dirname, 'ReactiveAudio.tsx'),
      'utf-8'
    );
    expect(sourceFile).toContain("import SpeedWindAudio from './SpeedWindAudio'");
    expect(sourceFile).toContain('<SpeedWindAudio targetRef={targetRef}');
  });

  describe('Math validation', () => {
    it('should correctly evaluate isFinite for NaN values', () => {
      // Unit test to verify isFinite behavior with non-finite values
      expect(isFinite(NaN)).toBe(false);
      expect(isFinite(Infinity)).toBe(false);
      expect(isFinite(-Infinity)).toBe(false);
      expect(isFinite(0)).toBe(true);
      expect(isFinite(1.5)).toBe(true);
      expect(isFinite(-0)).toBe(true);
    });

    it('should correctly evaluate guards with computed non-finite values', () => {
      // Test the actual math operations that could produce NaN
      const crossfadeSpeed = 2.5;
      const nanDelta = NaN;
      const zeroDelta = 0;
      const positiveDelta = 0.016; // ~60fps

      // NaN case
      const lerp1 = crossfadeSpeed * nanDelta;
      expect(isFinite(lerp1)).toBe(false);

      // Zero delta case
      const lerp2 = crossfadeSpeed * zeroDelta;
      expect(isFinite(lerp2)).toBe(true);
      expect(lerp2).toBe(0);

      // Valid case
      const lerp3 = crossfadeSpeed * positiveDelta;
      expect(isFinite(lerp3)).toBe(true);
      expect(lerp3).toBeGreaterThan(0);

      // Volume accumulation with NaN
      const v = { low: 0.5 };
      v.low += (1 - v.low) * lerp1; // lerp1 is NaN
      expect(isFinite(v.low)).toBe(false);
      v.low = isFinite(v.low) ? v.low : 0;
      expect(v.low).toBe(0);
    });
  });

  // The mix itself is a pure step (systems/audio/reactiveMix.ts), shared with Director
  // mode's offline soundtrack: its guards and gains are tested on the function.
  it('mix: a frame with no usable time step changes nothing', () => {
    const state = createReactiveMixState();
    const out = createReactiveMixFrame();
    for (const delta of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(stepReactiveMix(state, inputs({ delta }), out)).toBe(false);
    }
    expect(state).toEqual(createReactiveMixState());
  });

  it('mix: non-finite levels and inputs come out as finite gains', () => {
    const state = createReactiveMixState();
    state.low = Number.NaN;
    state.rapids = Number.POSITIVE_INFINITY;
    const out = createReactiveMixFrame();
    expect(stepReactiveMix(state, inputs({ playerSpeed: Number.NaN, flowSpeed: Number.NaN, turbulence: Number.NaN }), out)).toBe(true);
    for (const gain of Object.values(out.gains)) expect(Number.isFinite(gain)).toBe(true);
    expect(Number.isFinite(state.low)).toBe(true);
    expect(Number.isFinite(state.rapids)).toBe(true);
  });

  it('mix: survival wetness muffles rapids, whoosh and splash, not the ambient stems', () => {
    const run = (wetnessMuffle: number) => {
      const state = createReactiveMixState();
      const out = createReactiveMixFrame();
      let splash = 0;
      for (let i = 0; i < 120; i++) {
        stepReactiveMix(state, inputs({ playerSpeed: 30, turbulence: 1, wetnessMuffle }), out);
        if (out.splash) splash = out.splash.volume;
      }
      return { gains: { ...out.gains }, splash };
    };
    const dry = run(1);
    const wet = run(0.5);
    expect(wet.gains.rapids).toBeCloseTo(dry.gains.rapids * 0.5, 10);
    expect(wet.gains.whoosh).toBeCloseTo(dry.gains.whoosh * 0.5, 10);
    expect(wet.splash).toBeCloseTo(dry.splash * 0.5, 10);
    expect(wet.gains.low).toBe(dry.gains.low);
    expect(dry.splash).toBeGreaterThan(0);
    expect(dry.splash).toBeLessThanOrEqual(AUDIO_CONFIG.sfx.splashVolume);
  });

  it('mix: the channel volumes scale music stems and sfx loops apart', () => {
    const a = createReactiveMixFrame();
    const b = createReactiveMixFrame();
    stepReactiveMix(createReactiveMixState(), inputs(), a);
    stepReactiveMix(createReactiveMixState(), inputs({ music: 0.5, sfx: 0.25 }), b);
    expect(b.gains.mid).toBeCloseTo(a.gains.mid * 0.5, 12);
    expect(b.gains.rapids).toBeCloseTo(a.gains.rapids * 0.25, 12);
  });

  it('component: applies the mix to its voices and reads the survival muffle', () => {
    const sourceFile = fs.readFileSync(path.join(__dirname, 'ReactiveAudio.tsx'), 'utf-8');
    expect(sourceFile).toContain('stepReactiveMix(v, mixInputs, mixFrame)');
    expect(sourceFile).toContain('getActiveSurvivalModifiers()?.sfxWetnessMultiplier ?? 1');
    expect(sourceFile).toContain('if (isFinite(transitionVol))');
  });
});
