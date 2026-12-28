/**
 * RiverTimeline — the river as a strip of segments × tracks (#611 B): biome,
 * hazards, water & weather, gameplay profile and, after Verify river, where
 * the headless novice fell and finished.
 *
 * Reorder by dragging a segment's header (pointer events, a 6 px threshold so
 * a click still selects) or from the keyboard: arrows move between segments,
 * Alt+arrows move the selected segment. The toolbar adds, duplicates and
 * deletes. Every structural edit is one undo step (timelineOps.ts renumbers
 * the references), and a live region says what happened.
 */
import React, { useCallback, useRef, useState } from 'react';
import type { LevelData, LevelSegment } from '../../systems/map/MapSystem.types';
import { workshopStore } from '../workshopStore';
import { biomeLook } from '../BiomeSelector';
import { humanize } from '../schemaForm/segmentFields';
import type { VerifyResult } from '../verify/verifyTypes';
import { useT } from '../../i18n/useT';
import { PREVIEW_TRIGGERS, previewStore } from '../preview/previewStore';
import { MAX_SEGMENTS, duplicateSegment, insertSegment, moveSegment, removeSegment } from './timelineOps';

export interface TimelineVerify {
  result: VerifyResult;
  /** The river changed since this run. */
  stale: boolean;
}

interface RiverTimelineProps {
  level: LevelData;
  selectedIndex: number;
  verify?: TimelineVerify | null;
}

const HAZARD_GLYPHS: Readonly<Record<string, string>> = { logJam: '≡', iceBridge: '❄', damRelease: '▼', flashFlood: '≈' };
const TYPE_GLYPHS: Readonly<Record<string, string>> = { waterfall: '⤓', pond: '◯', splash: '✺', rapids: '≋' };
const DRAG_THRESHOLD_PX = 6;

function waterNotes(level: LevelData, seg: LevelSegment): string[] {
  const notes = (level.hydroEvents ?? []).filter((e) => e.segmentIndex === seg.index).map((e) => humanize(e.kind));
  if (seg.type && seg.type !== 'normal') notes.unshift(humanize(seg.type));
  if ((seg.effects?.fogDensity ?? 0) >= 0.3) notes.push('Fog');
  const mist = seg.decorations?.['mist'];
  if (typeof mist === 'number' && mist > 0) notes.push('Mist');
  return notes;
}

function gameplayNotes(seg: LevelSegment): string[] {
  const g = seg.gameplay;
  if (!g) return [];
  const notes: string[] = [];
  if (g.surface) notes.push(humanize(g.surface));
  if (g.flowCap !== undefined) notes.push(`Flow ×${g.flowCap}`);
  if (g.ambientTemp !== undefined && g.ambientTemp < 0.5) notes.push('Cold');
  if (g.windDry !== undefined) notes.push(`Wind ×${g.windDry}`);
  return notes;
}

function Notes({ items, empty }: { items: string[]; empty: string }) {
  if (items.length === 0) return <span className="ws-tl-empty">{empty}</span>;
  return (
    <ul className="ws-tl-notes">
      {items.map((n, i) => (
        <li key={`${n}-${i}`}>{n}</li>
      ))}
    </ul>
  );
}

export function RiverTimeline({ level, selectedIndex, verify }: RiverTimelineProps) {
  const t = useT();
  const segments = level.segments;
  const selectedPos = Math.max(0, segments.findIndex((s) => s.index === selectedIndex));
  const [announce, setAnnounce] = useState('');
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const headers = useRef<Array<HTMLTableCellElement | null>>([]);
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const drag = useRef<{ from: number; pointerId: number; startX: number; active: boolean } | null>(null);
  const swallowClick = useRef(false);

  const worldBiome = level.world.biome.baseType;

  /** Apply a structural edit, select the segment at `selectPos` afterwards, and say what happened. */
  const apply = useCallback((edit: (l: LevelData) => LevelData, selectPos: number, message: string) => {
    const store = workshopStore.getState();
    const before = store.level;
    store.editLevel(edit);
    const after = workshopStore.getState().level;
    if (!after || after === before) return;
    const target = after.segments[Math.min(selectPos, after.segments.length - 1)];
    if (target) store.selectSegment(target.index);
    setAnnounce(message);
    requestAnimationFrame(() => buttons.current[Math.min(selectPos, after.segments.length - 1)]?.focus());
  }, []);

  const move = useCallback(
    (from: number, to: number) => {
      if (to < 0 || to >= segments.length || from === to) return;
      apply((l) => moveSegment(l, from, to), to, `Moved segment ${from + 1} to position ${to + 1}.`);
    },
    [apply, segments.length],
  );

  /** The position a dragged column lands on: how many other columns sit left of the pointer. */
  const dropTarget = (from: number, x: number): number => {
    let to = 0;
    headers.current.forEach((th, pos) => {
      if (!th || pos === from) return;
      const r = th.getBoundingClientRect();
      if (r.left + r.width / 2 < x) to += 1;
    });
    return to;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>, pos: number) => {
    if (e.button !== 0) return;
    drag.current = { from: pos, pointerId: e.pointerId, startX: e.clientX, active: false };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    if (!d.active && Math.abs(e.clientX - d.startX) < DRAG_THRESHOLD_PX) return;
    d.active = true;
    setDragFrom(d.from);
    setDropAt(dropTarget(d.from, e.clientX));
  };
  const endDrag = (e: React.PointerEvent<HTMLButtonElement>, commit: boolean) => {
    const d = drag.current;
    drag.current = null;
    setDragFrom(null);
    setDropAt(null);
    if (!d || !d.active) return;
    swallowClick.current = true;
    if (commit) move(d.from, dropTarget(d.from, e.clientX));
  };

  const onHeaderKey = (e: React.KeyboardEvent<HTMLButtonElement>, pos: number) => {
    const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    if (step !== 0 && e.altKey) {
      e.preventDefault();
      move(pos, pos + step);
      return;
    }
    let next = -1;
    if (step !== 0) next = pos + step;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = segments.length - 1;
    if (next < 0 || next >= segments.length) return;
    e.preventDefault();
    const seg = segments[next];
    if (seg) workshopStore.getState().selectSegment(seg.index);
    buttons.current[next]?.focus();
  };

  const full = segments.length >= MAX_SEGMENTS;
  const deaths = verify?.result.deathsBySegment ?? {};
  const columnClass = (pos: number) =>
    [
      'ws-tl-col',
      pos === selectedPos ? 'is-selected' : '',
      pos === dragFrom ? 'is-dragging' : '',
      dropAt !== null && dragFrom !== null && pos === dropAt && dropAt !== dragFrom ? 'is-drop-target' : '',
    ]
      .filter(Boolean)
      .join(' ');

  return (
    <section className="ws-timeline" aria-label="River timeline">
      <div className="ws-tl-toolbar" role="toolbar" aria-label="Timeline">
        <button type="button" className="ws-btn" disabled={selectedPos === 0} onClick={() => move(selectedPos, selectedPos - 1)}>
          ◀ Move earlier
        </button>
        <button
          type="button"
          className="ws-btn"
          disabled={selectedPos >= segments.length - 1}
          onClick={() => move(selectedPos, selectedPos + 1)}
        >
          Move later ▶
        </button>
        <button
          type="button"
          className="ws-btn"
          disabled={full}
          onClick={() => apply((l) => insertSegment(l, selectedPos + 1), selectedPos + 1, `Added segment ${selectedPos + 2}.`)}
        >
          + Add after
        </button>
        <button
          type="button"
          className="ws-btn"
          disabled={full}
          onClick={() => apply((l) => duplicateSegment(l, selectedPos), selectedPos + 1, `Duplicated segment ${selectedPos + 1}.`)}
        >
          Duplicate
        </button>
        <button
          type="button"
          className="ws-btn ws-btn--danger"
          disabled={segments.length <= 1}
          onClick={() => apply((l) => removeSegment(l, selectedPos), Math.max(0, selectedPos - 1), `Deleted segment ${selectedPos + 1}. Undo brings it back.`)}
        >
          Delete
        </button>
        <span className="ws-tl-hint">Drag a segment, or Alt+←/→ on it, to reorder.</span>
        <span className="ws-sr-only" role="status">
          {announce}
        </span>
      </div>

      <div className="ws-tl-scroll">
        <table className="ws-tl-table">
          <caption className="ws-sr-only">
            {`Segments in river order (${segments.length} of at most ${MAX_SEGMENTS}), one column each`}
          </caption>
          <thead>
            <tr>
              <th scope="col" className="ws-tl-track">
                Segment
              </th>
              {segments.map((seg, pos) => {
                const biome = biomeLook(seg.biomeOverride ?? worldBiome);
                const label = `Segment ${pos + 1} of ${segments.length}${seg.name ? `, ${seg.name}` : ''}${
                  seg.type && seg.type !== 'normal' ? `, ${humanize(seg.type)}` : ''
                }${biome ? `, ${biome.name}` : ''}${seg.journeyComplete ? ', finish' : ''}`;
                return (
                  <th
                    key={seg.index}
                    scope="col"
                    className={columnClass(pos)}
                    ref={(el) => {
                      headers.current[pos] = el;
                    }}
                  >
                    <button
                      type="button"
                      className="ws-tl-head"
                      aria-pressed={pos === selectedPos}
                      aria-label={label}
                      tabIndex={pos === selectedPos ? 0 : -1}
                      ref={(el) => {
                        buttons.current[pos] = el;
                      }}
                      onPointerDown={(e) => onPointerDown(e, pos)}
                      onPointerMove={onPointerMove}
                      onPointerUp={(e) => endDrag(e, true)}
                      onPointerCancel={(e) => endDrag(e, false)}
                      onKeyDown={(e) => onHeaderKey(e, pos)}
                      onClick={() => {
                        if (swallowClick.current) {
                          swallowClick.current = false;
                          return;
                        }
                        workshopStore.getState().selectSegment(seg.index);
                      }}
                    >
                      <span className="ws-tl-num">{pos + 1}</span>
                      <span aria-hidden="true" className="ws-tl-glyph">
                        {TYPE_GLYPHS[seg.type ?? ''] ?? ''}
                        {seg.journeyComplete ? ' ⚑' : ''}
                      </span>
                      <span className="ws-tl-diff" aria-hidden="true">
                        <span style={{ width: `${Math.round((seg.difficulty ?? 0) * 100)}%` }} />
                      </span>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row" className="ws-tl-track">
                Biome
              </th>
              {segments.map((seg, pos) => {
                const look = biomeLook(seg.biomeOverride ?? worldBiome);
                return (
                  <td key={seg.index} className={columnClass(pos)}>
                    <span className="ws-tl-swatch" style={{ background: look?.color ?? '#555' }} aria-hidden="true" />
                    {look?.name ?? humanize(seg.biomeOverride ?? worldBiome)}
                    {seg.biomeOverride ? '' : <span className="ws-tl-empty"> (river)</span>}
                  </td>
                );
              })}
            </tr>
            <tr>
              <th scope="row" className="ws-tl-track">
                Hazards
              </th>
              {segments.map((seg, pos) => (
                <td key={seg.index} className={columnClass(pos)}>
                  <Notes
                    items={(level.hazards ?? [])
                      .filter((h) => h.segmentIndex === seg.index)
                      .map((h) => `${HAZARD_GLYPHS[h.kind] ?? '!'} ${humanize(h.kind)}`)}
                    empty="—"
                  />
                  {(level.hazards ?? [])
                    .filter((h) => h.segmentIndex === seg.index && PREVIEW_TRIGGERS.has(h.kind))
                    .map((h) => (
                      <button
                        key={h.id}
                        type="button"
                        className="ws-btn ws-tl-trigger"
                        aria-label={t('workshop.preview.trigger', {
                          hazard: t(h.kind === 'flashFlood' ? 'workshop.preview.flashFlood' : 'workshop.preview.damRelease'),
                          segment: pos + 1,
                        })}
                        onClick={() => {
                          workshopStore.getState().selectSegment(seg.index);
                          previewStore.getState().trigger(h.id);
                        }}
                      >
                        ▶
                      </button>
                    ))}
                </td>
              ))}
            </tr>
            <tr>
              <th scope="row" className="ws-tl-track">
                Water &amp; weather
              </th>
              {segments.map((seg, pos) => (
                <td key={seg.index} className={columnClass(pos)}>
                  <Notes items={waterNotes(level, seg)} empty="—" />
                </td>
              ))}
            </tr>
            <tr>
              <th scope="row" className="ws-tl-track">
                Gameplay
              </th>
              {segments.map((seg, pos) => (
                <td key={seg.index} className={columnClass(pos)}>
                  <Notes items={gameplayNotes(seg)} empty="Biome default" />
                </td>
              ))}
            </tr>
            {verify && (
              <tr className={verify.stale ? 'ws-tl-verify is-stale' : 'ws-tl-verify'}>
                <th scope="row" className="ws-tl-track">
                  {verify.stale ? 'Verify (edited since)' : 'Verify'}
                </th>
                {segments.map((seg, pos) => {
                  const falls = deaths[String(seg.index)] ?? 0;
                  const marks: string[] = [];
                  if (falls > 0) marks.push(`☠ ${falls} ${falls === 1 ? 'fall' : 'falls'}`);
                  if (verify.result.finishSegment === seg.index) marks.push('⚑ Finished');
                  else if (!verify.result.finished && verify.result.furthestSegment === seg.index) marks.push('✋ Stopped here');
                  return (
                    <td key={seg.index} className={columnClass(pos)}>
                      <Notes items={marks} empty={seg.index <= verify.result.furthestSegment ? '✓' : '·'} />
                    </td>
                  );
                })}
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
