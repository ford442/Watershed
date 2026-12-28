/**
 * VerifyRibbon — the line the headless novice took, in the viewport (#658 C):
 * a ribbon per attempt, a marker where each fall happened, and one where the run
 * ended (its finish, or where it was left standing). A marker is a real button,
 * so it takes a click, a tap or a key: it selects its segment. Points are places on
 * a segment, not world metres, so the line lies on the river as drawn. When the river has
 * changed since, the whole thing is drawn faint and its labels say so.
 */
import React, { useCallback, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { Html } from '@react-three/drei';
import type { LevelData } from '../../systems/map/MapSystem.types';
import { clamp } from '../../math/scalar';
import { useT } from '../../i18n/useT';
import { segmentFrame } from '../placement/segmentFrame';
import { WorkshopLine } from '../viewportPrimitives';
import { workshopStore } from '../workshopStore';
import { clock, segmentNumber } from './VerifyStatus';
import type { RiverPoint, VerifyResult } from './verifyTypes';

const RIBBON_WIDTH = 0.7;
/** Lift over the body's own centre, so the line does not sink into the water it was in (m). */
const LIFT = 0.6;

/** drei's own Html range ends here: a marker must not lie under a segment label that would take its click. */
const ABOVE_LABELS = 16777272;

const CAUSE = {
  'above-envelope': 'workshop.verify.cause.above',
  'below-envelope': 'workshop.verify.cause.below',
} as const;

/** Where a point of the trace is on the river as drawn now; null when its segment is gone. */
function place(level: LevelData, [segment, t, lateral, rise]: RiverPoint): THREE.Vector3 | null {
  const at = segmentFrame(level, segment)?.path.getPoint(t);
  return at ? new THREE.Vector3(at.x + lateral, at.y + rise + LIFT, at.z) : null;
}

function toLine(level: LevelData, leg: readonly RiverPoint[]): THREE.Vector3[] {
  const points: THREE.Vector3[] = [];
  for (const point of leg) {
    const p = place(level, point);
    // Standing still would give the curve zero-length spans.
    if (p && !((points[points.length - 1]?.distanceToSquared(p) ?? 1) <= 0.25)) points.push(p);
  }
  return points;
}

interface MarkerProps {
  at: THREE.Vector3 | null;
  kind: 'fall' | 'stop' | 'finish';
  glyph: string;
  label: string;
  text: string;
  onPick: () => void;
}

function Marker({ at, kind, glyph, label, text, onPick }: MarkerProps) {
  const button = useRef<HTMLButtonElement>(null);
  const projected = useMemo(() => new THREE.Vector3(), []);
  // A marker whose spot is out of the picture is no button to tab to (the timeline's Verify row says
  // the same thing); one whose spot is near an edge stays whole inside it.
  const spot = useCallback(
    (object: THREE.Object3D, camera: THREE.Camera, size: { width: number; height: number }): number[] => {
      projected.setFromMatrixPosition(object.matrixWorld).project(camera);
      const x = ((projected.x + 1) / 2) * size.width;
      const y = ((1 - projected.y) / 2) * size.height;
      const inside = projected.z < 1 && x >= 0 && x <= size.width && y >= 0 && y <= size.height;
      const element = button.current;
      if (element) element.style.visibility = inside ? '' : 'hidden';
      if (!element || !inside) return [x, y];
      const halfWidth = element.offsetWidth / 2;
      const halfHeight = element.offsetHeight / 2;
      return [clamp(x, halfWidth, size.width - halfWidth), clamp(y, halfHeight, size.height - halfHeight)];
    },
    [projected],
  );
  if (!at) return null;
  return (
    <Html position={[at.x, at.y + 1.5, at.z]} center zIndexRange={[ABOVE_LABELS + 20, ABOVE_LABELS]} calculatePosition={spot}>
      <button ref={button} type="button" className={`ws-verify-marker is-${kind}`} aria-label={label} title={label} onClick={onPick}>
        <span aria-hidden="true">{glyph}</span> {text}
      </button>
    </Html>
  );
}

export function VerifyRibbon({ result, level, stale }: { result: VerifyResult; level: LevelData; stale: boolean }) {
  const t = useT();
  const { trace } = result;
  const legs = useMemo(() => trace.legs.map((leg) => toLine(level, leg)), [level, trace]);
  const pick = (index: number) => {
    if (level.segments.some((s) => s.index === index)) workshopStore.getState().selectSegment(index);
  };
  const say = (text: string) => (stale ? `${text} ${t('workshop.verify.stale')}` : text);
  const color = result.finished ? '#4ade80' : '#ff8a5c';
  const endTime = result.timeSec !== null ? clock(result.timeSec) : '';

  return (
    <group name="verify-ribbon">
      {legs.map((points, i) => (
        <WorkshopLine key={i} points={points} color={color} width={RIBBON_WIDTH} opacity={stale ? 0.25 : 0.85} />
      ))}
      {result.deaths.map((d, i) => {
        const fell = trace.deaths[i];
        if (!fell) return null;
        const cause = t(CAUSE[d.cause as keyof typeof CAUSE] ?? 'workshop.verify.cause.other');
        const label = t('workshop.verify.marker.fall', { n: i + 1, segment: segmentNumber(level, d.segmentIndex), time: clock(d.tSec), cause });
        return (
          <Marker key={i} at={place(level, fell)} kind="fall" glyph="✕" label={say(label)} text={clock(d.tSec)} onPick={() => pick(d.segmentIndex)} />
        );
      })}
      {trace.legs.length > 0 && (
        <Marker
          at={place(level, trace.end)}
          kind={result.finished ? 'finish' : 'stop'}
          glyph={result.finished ? '⚑' : '✋'}
          label={say(
            result.finished
              ? t('workshop.verify.marker.finish', { time: endTime })
              : t('workshop.verify.marker.stop', { segment: segmentNumber(level, result.furthestSegment) }),
          )}
          text={endTime}
          onPick={() => pick(result.finishSegment ?? result.furthestSegment)}
        />
      )}
    </group>
  );
}
