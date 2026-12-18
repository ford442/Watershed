/**
 * PlacementBar.tsx — the DOM half of gizmo placement: mode buttons, what the
 * selected segment holds as a list you can pick from, add / delete (the bar),
 * and a live readout drawn over the canvas. It is what a keyboard or
 * screen-reader user has in place of the 3D handles, and every name comes from
 * `t()`.
 */

import React, { useMemo } from 'react';
import { formatFixed } from '../../i18n/format';
import { useT } from '../../i18n/useT';
import type { PlainKey } from '../../i18n/i18n';
import { listPlaceables, localOf, readPose, sameRef, type PlaceableKind, type PlaceableRef } from './placeables';
import { cannotAdd } from './placementEdits';
import { useWorkshop, workshopStore, type GizmoMode } from '../workshopStore';

const MODES: ReadonlyArray<{ mode: GizmoMode; label: PlainKey; title: PlainKey; key: string }> = [
  { mode: 'translate', label: 'workshop.place.mode.translate', title: 'workshop.place.mode.translate.title', key: 'G' },
  { mode: 'rotate', label: 'workshop.place.mode.rotate', title: 'workshop.place.mode.rotate.title', key: 'R' },
  { mode: 'scale', label: 'workshop.place.mode.scale', title: 'workshop.place.mode.scale.title', key: 'S' },
];

const KIND_LABEL: Readonly<Record<PlaceableKind, PlainKey>> = {
  prop: 'workshop.place.kind.prop',
  hazard: 'workshop.place.kind.hazard',
  checkpoint: 'workshop.place.kind.checkpoint',
  spawn: 'workshop.place.kind.spawn',
  respawn: 'workshop.place.kind.respawn',
};

const CANNOT: Readonly<Record<'numericRocks' | 'rocksFull' | 'checkpointsFull', PlainKey>> = {
  numericRocks: 'workshop.place.cannot.numericRocks',
  rocksFull: 'workshop.place.cannot.rocksFull',
  checkpointsFull: 'workshop.place.cannot.checkpointsFull',
};

/** A number as the readout says it: no "-0.0" for a value that rounds to nothing. */
const clean = (value: number, digits: number): string =>
  formatFixed(Math.abs(value) < 0.5 * 10 ** -digits ? 0 : value, digits);

function itemKey(ref: PlaceableRef): string {
  switch (ref.kind) {
    case 'prop':
      return `prop:${ref.segmentIndex}:${ref.index}`;
    case 'hazard':
      return `hazard:${ref.id}`;
    case 'checkpoint':
      return `checkpoint:${ref.index}`;
    case 'spawn':
      return 'spawn';
    case 'respawn':
      return `respawn:${ref.segmentIndex}`;
  }
}

/** What the selected segment holds, numbered per kind ("Prop 2"), and which of them is selected. */
function usePlaceableItems() {
  const t = useT();
  const level = useWorkshop((s) => s.level);
  const segmentIndex = useWorkshop((s) => s.selectedSegmentIndex);
  const selected = useWorkshop((s) => s.selectedPlaceable);
  const items = useMemo(() => {
    if (!level) return [];
    const seen: Partial<Record<PlaceableKind, number>> = {};
    return listPlaceables(level, segmentIndex).map((ref) => {
      const n = (seen[ref.kind] = (seen[ref.kind] ?? 0) + 1);
      return { ref, n, text: t('workshop.place.item', { kind: t(KIND_LABEL[ref.kind]), n }) };
    });
  }, [level, segmentIndex, t]);
  const current = selected ? items.find((i) => sameRef(i.ref, selected)) : undefined;
  return { t, level, segmentIndex, selected, items, current };
}

/**
 * The live readout, over the canvas (a row of its own would take the viewport's
 * height). `role="status"`: a nudge, a drag or an undo is announced.
 */
export function PlacementReadout() {
  const { t, level, segmentIndex, current } = usePlaceableItems();
  if (!level) return null;
  const pose = current ? readPose(level, current.ref) : null;
  const local = pose ? localOf(level, pose) : null;
  const propBlock = cannotAdd(level, 'prop', segmentIndex);

  let amount = '';
  if (pose) {
    switch (pose.ref.kind) {
      case 'prop':
        amount = t('workshop.place.readout.scale', { value: clean(pose.scale, 2) });
        break;
      case 'hazard':
      case 'checkpoint':
        amount = t('workshop.place.readout.radius', { value: clean(pose.scale, 1) });
        break;
      case 'spawn':
        amount = t('workshop.place.readout.turn', { value: clean((pose.rotationY * 180) / Math.PI, 0) });
        break;
      case 'respawn':
        amount = t('workshop.place.readout.respawn', { segment: pose.segmentIndex });
        break;
    }
  }

  return (
    <div className="workshop-placebar-readout" role="status">
      {current && pose && local
        ? t('workshop.place.readout', {
            kind: t(KIND_LABEL[current.ref.kind]),
            n: current.n,
            along: clean(local.along, 1),
            across: clean(local.across, 1),
            amount,
          })
        : propBlock
          ? t(CANNOT[propBlock])
          : t('workshop.place.hint')}
    </div>
  );
}

export function PlacementBar() {
  const mode = useWorkshop((s) => s.gizmoMode);
  const { t, level, segmentIndex, selected, items, current } = usePlaceableItems();
  if (!level) return null;
  const store = workshopStore.getState();
  const propBlock = cannotAdd(level, 'prop', segmentIndex);
  const checkpointBlock = cannotAdd(level, 'checkpoint', segmentIndex);

  return (
    <div className="workshop-placebar" role="group" aria-label={t('workshop.place.bar')}>
      <div className="workshop-placebar-modes" role="group" aria-label={t('workshop.place.mode.group')}>
        {MODES.map((m) => (
          <button
            key={m.mode}
            type="button"
            className={mode === m.mode ? 'workshop-viewbar-btn is-active' : 'workshop-viewbar-btn'}
            aria-pressed={mode === m.mode}
            aria-keyshortcuts={m.key}
            title={t(m.title)}
            onClick={() => store.setGizmoMode(m.mode)}
          >
            {t(m.label)}
          </button>
        ))}
      </div>

      <div className="workshop-placebar-items" role="group" aria-label={t('workshop.place.items')}>
        {items.length === 0 && <span className="workshop-placebar-note">{t('workshop.place.none')}</span>}
        {items.map(({ ref, text }) => (
          <button
            key={itemKey(ref)}
            type="button"
            className={sameRef(ref, selected) ? 'workshop-viewbar-btn is-active' : 'workshop-viewbar-btn'}
            aria-pressed={sameRef(ref, selected)}
            onClick={() => store.selectPlaceable(sameRef(ref, selected) ? null : ref)}
          >
            {text}
          </button>
        ))}
      </div>

      <button
        type="button"
        className="workshop-viewbar-btn"
        disabled={propBlock !== null}
        title={propBlock ? t(CANNOT[propBlock]) : undefined}
        onClick={() => store.addPlaceable('prop')}
      >
        {t('workshop.place.add.prop')}
      </button>
      <button
        type="button"
        className="workshop-viewbar-btn"
        disabled={checkpointBlock !== null}
        title={checkpointBlock ? t(CANNOT[checkpointBlock]) : undefined}
        onClick={() => store.addPlaceable('checkpoint')}
      >
        {t('workshop.place.add.checkpoint')}
      </button>
      <button
        type="button"
        className="workshop-viewbar-btn"
        disabled={!current || current.ref.kind === 'spawn'}
        title={t('workshop.place.delete.title')}
        aria-keyshortcuts="Delete"
        onClick={() => store.deleteSelectedPlaceable()}
      >
        {t('workshop.place.delete')}
      </button>
    </div>
  );
}
