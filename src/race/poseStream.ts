/**
 * poseStream.ts — my boat on the wire, and theirs back off it (#671).
 *
 * Every third step (20 Hz) the page sends where its boat is, on the unreliable channel. A packet is
 * two numbers — the race, and the step of its newest sample — then a `.wsghost` sample payload
 * (systems/ghost/ghostCodec.ts) of that sample and the ones before it, so a lost packet is covered
 * by the next. Inputs are not in it: they are the run's record, and stay on this device.
 */
import { decodeGhost, encodeGhostBuffer, GHOST_FLOATS_PER_SAMPLE, type DecodedGhost, type GhostSample } from '../systems/ghost/ghostCodec';

/** Steps between samples: 20 Hz on the 60 Hz clock. */
export const POSE_STEP_INTERVAL = 3;
export const RACE_POSE_HZ = 60 / POSE_STEP_INTERVAL;
/** Samples per packet: two lost in a row cost nothing. */
const SAMPLES_PER_PACKET = 3;
const HEADER_FLOATS = 2;
/** Far over a real packet's size (~230 B): anything longer is not one. */
const PACKET_MAX_BYTES = 1024;

export interface PosePacket {
  race: number;
  /** Sample number of the newest sample: its step / POSE_STEP_INTERVAL. */
  newest: number;
  track: DecodedGhost;
}

export interface PoseSender {
  /** The pose after step `steps`; the packet to send, or null between samples. */
  sample(steps: number, pose: GhostSample): ArrayBuffer | null;
}

export function createPoseSender(race: number): PoseSender {
  // The recorder's layout: a pose and an input per sample. The input floats stay zero.
  const recent = new Float32Array(SAMPLES_PER_PACKET * GHOST_FLOATS_PER_SAMPLE);
  const edges = new Float32Array(SAMPLES_PER_PACKET);
  let count = 0;
  return {
    sample(steps, { px, py, pz, qx, qy, qz, qw, edge = 0 }) {
      if (steps % POSE_STEP_INTERVAL !== 0) return null;
      if (count === SAMPLES_PER_PACKET) {
        recent.copyWithin(0, GHOST_FLOATS_PER_SAMPLE);
        edges.copyWithin(0, 1);
      } else count += 1;
      recent.set([px, py, pz, qx, qy, qz, qw], (count - 1) * GHOST_FLOATS_PER_SAMPLE);
      edges[count - 1] = edge;
      const payload = encodeGhostBuffer(recent, count, edges);
      const packet = new Float32Array(HEADER_FLOATS + payload.length);
      packet[0] = race;
      packet[1] = steps / POSE_STEP_INTERVAL;
      packet.set(payload, HEADER_FLOATS);
      return packet.buffer;
    },
  };
}

export function readPosePacket(data: ArrayBuffer): PosePacket | null {
  if (data.byteLength % 4 !== 0 || data.byteLength > PACKET_MAX_BYTES || data.byteLength <= HEADER_FLOATS * 4) return null;
  const floats = new Float32Array(data);
  const [race, newest] = floats as unknown as [number, number];
  const track = decodeGhost(floats.subarray(HEADER_FLOATS));
  if (!track || track.sampleCount === 0 || !Number.isInteger(race) || !Number.isInteger(newest) || newest < track.sampleCount) return null;
  return track.samples.every(Number.isFinite) && track.edge.every(Number.isFinite) ? { race, newest, track } : null;
}
