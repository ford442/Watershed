/**
 * RouteLine.tsx — the run as a line that branches (#684 B): one lens per fork, the way taken drawn
 * through it and the way turned down fading out, each marked with its channel. The line stops where
 * the run did. The same route is there as a list for a reader that sees no picture.
 */
import { useT } from '../../i18n/useT';
import type { ReachTaken } from '../../systems/expedition/expeditionRun';
import { CHANNEL_LOOK } from './channelLook';

const STEP = 64;
const PAD = 16;
const MID = 52;
/** How far a channel bows from the middle, and how much of the lens the way not taken is drawn for. */
const BOW = 30;
const STUB = 0.62;
/** Of a reach, between its mark and the cross where the run ended. */
const END_CLEAR = 0.3;

const up = (channel: 0 | 1) => (channel === 0 ? -1 : 1);

/** The point `u` along the arc of a lens from (x0, MID) to (x0 + STEP, MID), bowed `sign`. */
function arcAt(x0: number, sign: number, u: number): [number, number] {
  // The quadratic with its control point at twice the bow: its middle lies BOW off the line.
  return [x0 + STEP * u, MID + sign * 2 * BOW * 2 * u * (1 - u)];
}

function arc(x0: number, sign: number, to: number): string {
  // De Casteljau at `to`: the first part of the same curve.
  const [ex, ey] = arcAt(x0, sign, to);
  return `M${x0} ${MID}Q${x0 + (STEP / 2) * to} ${MID + sign * 2 * BOW * to} ${ex.toFixed(1)} ${ey.toFixed(1)}`;
}

function Mark({ x, y, character, faded }: { x: number; y: number; character: ReachTaken['character']; faded: boolean }) {
  const { path, colour } = CHANNEL_LOOK[character];
  return (
    <g transform={`translate(${x - 8} ${y - 8}) scale(${16 / 24})`} opacity={faded ? 0.45 : 1}>
      <circle cx={12} cy={12} r={17} fill="#0b0f14" />
      <path d={path} stroke={colour} strokeWidth={2.6} fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </g>
  );
}

export function RouteLine({ reaches, progress }: { reaches: readonly ReachTaken[]; progress: number }) {
  const t = useT();
  const width = PAD * 2 + STEP * reaches.length;
  const last = reaches.length - 1;
  const name = (character: ReachTaken['character']) => t(`expedition.channel.${character}`);
  return (
    <figure className="xp-route" aria-label={t('expedition.route')}>
      <div className="xp-route__scroll" tabIndex={reaches.length > 8 ? 0 : -1}>
        <svg width={width} height={MID * 2} viewBox={`0 0 ${width} ${MID * 2}`} aria-hidden="true">
          {reaches.map((reach, i) => {
            const x0 = PAD + STEP * i;
            // The launch reach had no other way: it runs straight.
            const sign = reach.other ? up(reach.channel) : 0;
            const to = i === last ? Math.min(1, Math.max(0.08, progress)) : 1;
            const { colour } = CHANNEL_LOOK[reach.character];
            const [ex, ey] = arcAt(x0, sign, to);
            const [ox, oy] = arcAt(x0, -sign, 0.5);
            // The mark sits in the middle of its reach, or as far back as leaves the run's end clear.
            const [mx, my] = arcAt(x0, sign, i === last ? Math.min(0.5, to - END_CLEAR) : 0.5);
            return (
              <g key={reach.start}>
                {reach.other && <path d={arc(x0, -sign, STUB)} stroke={CHANNEL_LOOK[reach.other.character].colour} strokeWidth={2} strokeDasharray="3 5" opacity={0.45} fill="none" />}
                <path d={arc(x0, sign, to)} stroke={colour} strokeWidth={4} strokeLinecap="round" fill="none" />
                <circle cx={x0} cy={MID} r={3.5} fill="#f5f1e8" />
                {reach.other && <Mark x={ox} y={oy} character={reach.other.character} faded />}
                {/* On a reach cut short before its middle, the mark waits at the line's end. */}
                <Mark x={to < 0.5 ? ex + 10 : mx} y={to < 0.5 ? ey : my} character={reach.character} faded={false} />
                {i === last && to >= 0.5 && <path d={`M${ex - 5} ${ey - 5}l10 10m0 -10l-10 10`} stroke="#f5f1e8" strokeWidth={2.5} strokeLinecap="round" />}
              </g>
            );
          })}
        </svg>
      </div>
      <ol className="xp-route__list">
        {reaches.map((reach) => (
          <li key={reach.start}>
            {reach.other
              ? t('expedition.route.other', { depth: reach.depth, channel: name(reach.character), other: name(reach.other.character) })
              : t('expedition.route.taken', { depth: reach.depth, channel: name(reach.character) })}
          </li>
        ))}
      </ol>
    </figure>
  );
}
