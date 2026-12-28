/**
 * RaftModeHud.tsx — a boat's vehicle mode on the HUD (#624 C), its own lazy chunk.
 *
 * GameHUD mounts it on a raft or kayak run (the kayak adds its balance and roll, #659 B.3). One status line — the capsize warning, capsized, in the water,
 * the climb aboard, a portage on offer or under way — each led by a shape (`TELEGRAPH_GLYPH`) and
 * a word, so the warning never rests on colour (ACCESS.md); and while the player swims, the
 * breath and cold meters, graded with `GRADE_GLYPH` like the survival bars. Polled once a frame
 * from the run's `vehicle-mode` slot (vehicleModeRun.getVehicleModeView); re-renders only when
 * the line changes, the meters are written straight to the DOM.
 */
import React, { useEffect, useRef, useState } from 'react';
import { getVehicleModeView, type VehicleModeView } from '../../vehicles/vehicleModeRun';
import type { RollPhase } from '../../vehicles/KayakVehicle/kayakRoll';
import { kayakRunState } from '../../vehicles/KayakVehicle/kayakState';
import { VEHICLE_MODE_TUNING } from '../../vehicles/vehicleMode';
import { getHoldModes } from '../../systems/settings/accessRuntime';
import { GRADE_GLYPH, TELEGRAPH_GLYPH, staminaGrade, exposureGrade } from '../../systems/settings/access';
import { useT } from '../../i18n/useT';
import { registerEnglish, type MessageKey } from '../../i18n/i18n';
import { raftHud } from '../../i18n/en/lazy/raftHud';

// This chunk's English rides with it, not the entry.
registerEnglish(raftHud);

type LinePhase = 'telegraph' | 'active' | 'armed';

interface Line {
  key: MessageKey;
  phase: LinePhase;
  seconds: number;
  swimming: boolean;
}

/** The kayak's balance (#659 B.3), as far as the line needs it. */
export interface BalanceView {
  phase: RollPhase;
  /** The capsize cue is up. */
  tipping: boolean;
}

/** The status line for a view, or null aboard with nothing to say. */
export function raftModeLine(
  view: VehicleModeView | null,
  swimmerNear: boolean,
  toggle: boolean,
  balance?: BalanceView,
): Line | null {
  if (!view) return null;
  switch (view.mode) {
    case 'raft':
      if (balance?.phase === 'roll-window') return { key: 'raftHud.rollNow', phase: 'telegraph', seconds: 0, swimming: false };
      if (balance?.phase === 'capsized') return { key: 'raftHud.rollSetup', phase: 'active', seconds: 0, swimming: false };
      if (balance?.tipping) return { key: 'raftHud.tipping', phase: 'telegraph', seconds: 0, swimming: false };
      if (view.capsizeWarning) return { key: 'raftHud.capsizeWarning', phase: 'telegraph', seconds: 0, swimming: false };
      if (view.offer) return { key: 'raftHud.portageOffer', phase: 'armed', seconds: Math.round(view.offer.seconds), swimming: false };
      return null;
    case 'capsizing':
      return { key: 'raftHud.capsized', phase: 'active', seconds: 0, swimming: false };
    case 'swimming': {
      const key: MessageKey = !swimmerNear ? 'raftHud.swimming' : toggle ? 'raftHud.reboardToggle' : 'raftHud.reboardHold';
      return { key, phase: 'active', seconds: 0, swimming: true };
    }
    case 'reboarding':
      return { key: 'raftHud.climbing', phase: 'armed', seconds: 0, swimming: true };
    case 'portage':
      return { key: 'raftHud.portage', phase: 'armed', seconds: 0, swimming: false };
  }
}

const same = (a: Line | null, b: Line | null) =>
  a === b || (a !== null && b !== null && a.key === b.key && a.seconds === b.seconds && a.swimming === b.swimming);

/** Breath and cold, graded (breath reads as stamina: low is trouble; cold as exposure). */
function writeMeters(view: VehicleModeView, refs: MeterRefs, say: (k: MessageKey) => string): void {
  const breath = view.meters.breath;
  const cold = view.meters.cold;
  if (refs.breathFill.current) refs.breathFill.current.style.width = `${Math.round(breath * 100)}%`;
  if (refs.coldFill.current) refs.coldFill.current.style.width = `${Math.round(cold * 100)}%`;
  const bg = staminaGrade(breath);
  const bar = refs.breathBar.current;
  if (bar && bar.dataset['grade'] !== bg) {
    bar.dataset['grade'] = bg;
    if (refs.breathState.current) refs.breathState.current.textContent = `${GRADE_GLYPH[bg]} ${say(`hud.stamina.${bg}`)}`;
  }
  const cg = exposureGrade(cold);
  const coldBar = refs.coldBar.current;
  if (coldBar && coldBar.dataset['grade'] !== cg) {
    coldBar.dataset['grade'] = cg;
    if (refs.coldState.current) refs.coldState.current.textContent = `${GRADE_GLYPH[cg]} ${say(`hud.exposure.${cg}`)}`;
  }
}

interface MeterRefs {
  breathBar: React.RefObject<HTMLDivElement | null>;
  breathFill: React.RefObject<HTMLDivElement | null>;
  breathState: React.RefObject<HTMLSpanElement | null>;
  coldBar: React.RefObject<HTMLDivElement | null>;
  coldFill: React.RefObject<HTMLDivElement | null>;
  coldState: React.RefObject<HTMLSpanElement | null>;
}

export default function RaftModeHud(): React.ReactElement | null {
  const t = useT();
  const tRef = useRef(t);
  const [line, setLine] = useState<Line | null>(null);
  const refs: MeterRefs = {
    breathBar: useRef<HTMLDivElement>(null),
    breathFill: useRef<HTMLDivElement>(null),
    breathState: useRef<HTMLSpanElement>(null),
    coldBar: useRef<HTMLDivElement>(null),
    coldFill: useRef<HTMLDivElement>(null),
    coldState: useRef<HTMLSpanElement>(null),
  };
  const refsRef = useRef(refs);
  refsRef.current = refs;

  useEffect(() => {
    tRef.current = t;
    // A language change rewrites the meters' words on the next tick.
    for (const bar of [refsRef.current.breathBar.current, refsRef.current.coldBar.current]) {
      if (bar) delete bar.dataset['grade'];
    }
  }, [t]);

  useEffect(() => {
    let raf = 0;
    const balance: BalanceView = { phase: 'upright', tipping: false };
    const say = (k: MessageKey) => (tRef.current as unknown as (key: MessageKey) => string)(k);
    const tick = () => {
      const view = getVehicleModeView(VEHICLE_MODE_TUNING.CLIMB_SEC);
      // "Near" is the climb's own reach: the HUD shows the hint once Jump would start it.
      const roll = kayakRunState().roll;
      balance.phase = roll.phase;
      balance.tipping = roll.cueTime > 0;
      const next = raftModeLine(view, view?.nearRaft === true, getHoldModes().paddle === 'toggle', balance);
      setLine((prev) => (same(prev, next) ? prev : next));
      if (view && (view.mode === 'swimming' || view.mode === 'reboarding')) writeMeters(view, refsRef.current, say);
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, []);

  if (!line) return null;
  // A table of keys, one with `{seconds}`: the typed t cannot see which.
  const sayWith = t as unknown as (key: MessageKey, params?: Record<string, number>) => string;
  return (
    <div className="raft-mode-hud" role="group" aria-label={t('raftHud.region')} data-testid="raft-mode-hud">
      <div className="hazard-banner raft-mode-hud__line" data-phase={line.phase} role="status">
        <span className="hazard-banner-glyph" aria-hidden="true">
          {TELEGRAPH_GLYPH[line.phase]}
        </span>
        <span className="hazard-banner-text">{sayWith(line.key, { seconds: line.seconds })}</span>
      </div>
      {line.swimming && (
        <div className="raft-mode-hud__meters">
          <div className="survival-bar survival-bar--breath" ref={refs.breathBar}>
            <div className="survival-bar__label">
              {t('raftHud.breath')} <span className="hud-bar-state" ref={refs.breathState} />
            </div>
            <div className="survival-bar__track">
              <div className="survival-fill" ref={refs.breathFill} style={{ width: '100%' }} />
            </div>
          </div>
          <div className="survival-bar survival-bar--exposure" ref={refs.coldBar}>
            <div className="survival-bar__label">
              {t('raftHud.cold')} <span className="hud-bar-state" ref={refs.coldState} />
            </div>
            <div className="survival-bar__track">
              <div className="survival-fill" ref={refs.coldFill} style={{ width: '0%' }} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
