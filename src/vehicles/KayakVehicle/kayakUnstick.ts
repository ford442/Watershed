/**
 * kayakUnstick.ts — getting a hung-up kayak moving again (shallows, a ledge, a bank): paddling
 * that gets nowhere, or out of the water, hops the hull toward the channel and swings the bow
 * downstream; a hull that stays put is floated back onto the channel. An eddy is given longer.
 *
 * Its counters belong to one kayak's step (`vehicle-kayak`), which resets them with the run.
 */
import type { Vec3Like } from '../../physics/rapierTypes';
import type { SegmentFrame } from '../../systems/map/segmentFrames';
import type { KayakRapierBody } from './kayakSimSystem';
import { KAYAK, KAYAK_BEACHED } from './kayakTuning';

export interface KayakUnstickInput {
  body: KayakRapierBody;
  /** The segment under the hull. */
  segment: number;
  /** A paddle is in: an idle hull is not stuck. */
  paddling: boolean;
  /** Share of the keel in the water. */
  wet: number;
  inEddy: boolean;
  /** The bow's direction on the ground. */
  fx: number;
  fz: number;
  dt: number;
}

export interface KayakUnstick {
  /** True when the hull was carried: its pose and velocity were set, not stepped. */
  step(input: KayakUnstickInput): boolean;
  reset(): void;
}

interface ChannelPoint {
  x: number;
  y: number;
  z: number;
  dx: number;
  dz: number;
}

const nearestSample = (samples: SegmentFrame['samples'], x: number, z: number) => {
  let near = 0;
  let best = Infinity;
  for (let i = 0; i < samples.length; i += 1) {
    const d = Math.hypot(samples[i]![0] - x, samples[i]![2] - z);
    if (d < best) {
      best = d;
      near = i;
    }
  }
  return near;
};

export function createKayakUnstick(
  frameOf: (index: number) => SegmentFrame | null,
  sheetAt: (x: number, z: number) => number | null,
): KayakUnstick {
  const impulse: Vec3Like = { x: 0, y: 0, z: 0 };
  let beachedSec = 0;
  let beachedX = 0;
  let beachedZ = 0;
  let hops = 0;
  let firstHopX = 0;
  let firstHopZ = 0;
  /** The furthest down the river the hull has been (segment + share of it), and how long ago. */
  let furthest = -Infinity;
  let idleSec = 0;

  /** Where a freed hull should head: the centreline a few samples on, and the way it runs there. */
  const channelAhead = (segment: number, x: number, z: number): ChannelPoint | null => {
    const samples = frameOf(segment)?.samples;
    if (!samples || samples.length < 2) return null;
    const near = nearestSample(samples, x, z);
    const beyond = near + KAYAK_BEACHED.LOOKAHEAD - (samples.length - 1);
    const next = beyond > 0 ? frameOf(segment + 1)?.samples : undefined;
    const from = next ?? samples;
    const i = next ? Math.min(beyond, next.length - 2) : Math.min(near + KAYAK_BEACHED.LOOKAHEAD, samples.length - 2);
    const [at0, at1] = [from[i]!, from[i + 1]!];
    return { x: at0[0], y: at0[1], z: at0[2], dx: at1[0] - at0[0], dz: at1[2] - at0[2] };
  };

  /** Paddling and getting no further down the river, whatever holds the hull. */
  const goingNowhere = ({ segment, paddling, dt }: KayakUnstickInput, x: number, z: number): boolean => {
    const samples = frameOf(segment)?.samples;
    if (!samples || samples.length < 2) return false;
    const at = segment + nearestSample(samples, x, z) / samples.length;
    // Further on, or put back more than a segment (a respawn): start counting again.
    if (at > furthest || at < furthest - 1) {
      furthest = at;
      idleSec = 0;
      return false;
    }
    if (paddling) idleSec += dt;
    if (idleSec < KAYAK_BEACHED.NO_PROGRESS_SEC) return false;
    idleSec = 0;
    return true;
  };

  /** Float a wedged hull back onto the channel, bow downstream and at rest. */
  const carry = (body: KayakRapierBody, to: ChannelPoint): true => {
    const water = sheetAt(to.x, to.z) ?? to.y;
    const yaw = Math.atan2(-to.dx, -to.dz);
    body.setTranslation({ x: to.x, y: water + KAYAK_BEACHED.SET_DOWN, z: to.z }, true);
    body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
    body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    return true;
  };

  return {
    step(input) {
      const b = KAYAK_BEACHED;
      const { body, segment, paddling, wet, inEddy, fx, fz, dt } = input;
      const p = body.translation();
      if (hops > 0 && Math.hypot(p.x - firstHopX, p.z - firstHopZ) > b.CLEAR) hops = 0;
      if (goingNowhere(input, p.x, p.z)) {
        const ahead = channelAhead(segment, p.x, p.z);
        return ahead ? carry(body, ahead) : false;
      }
      const v = body.linvel();
      const dry = wet <= 0 && Math.hypot(v.x, v.y, v.z) < b.DRY_SPEED;
      if (!paddling || (!dry && Math.hypot(p.x - beachedX, p.z - beachedZ) > b.DISTANCE)) {
        beachedX = p.x;
        beachedZ = p.z;
        beachedSec = 0;
        return false;
      }
      beachedSec += dt;
      if (beachedSec < (inEddy ? b.EDDY_AFTER_SEC : b.AFTER_SEC)) return false;
      beachedSec = 0;
      const to = channelAhead(segment, p.x, p.z);
      if (!to) return false;
      if (hops === 0) {
        firstHopX = p.x;
        firstHopZ = p.z;
      }
      hops += 1;
      if (hops > b.HOPS) {
        hops = 0;
        return carry(body, to);
      }
      const d = Math.hypot(to.x - p.x, to.z - p.z) || 1;
      impulse.x = ((to.x - p.x) / d) * b.ALONG * KAYAK.MASS;
      impulse.y = b.UP * KAYAK.MASS;
      impulse.z = ((to.z - p.z) / d) * b.ALONG * KAYAK.MASS;
      body.applyImpulse(impulse, true);
      // Signed angle from the bow to the current, about +y.
      const turn = Math.atan2(fz * to.dx - fx * to.dz, fx * to.dx + fz * to.dz);
      const spin = Math.max(-b.SPIN, Math.min(b.SPIN, turn * 2)) - body.angvel().y;
      const inertia = (KAYAK.MASS / 3) * (KAYAK.HALF_WIDTH ** 2 + KAYAK.HALF_LENGTH ** 2);
      body.applyTorqueImpulse({ x: 0, y: spin * inertia, z: 0 }, true);
      return false;
    },
    reset() {
      beachedSec = 0;
      hops = 0;
      furthest = -Infinity;
      idleSec = 0;
    },
  };
}
