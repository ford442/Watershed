/**
 * ghostVehicleEvents.test.ts — `.wsghost` codec v6: the vehicle-mode log (#624 C).
 *
 * A raft run's capsize / swim / reboard / portage transitions ride the file as `vehicleEvents`
 * (SimCore steps); `vehicle` stays the vehicle the run started on. Older files import unchanged.
 */
import { describe, expect, it } from 'vitest';
import { encodeGhostSamples, encodeGhostToBase64, GHOST_CODEC_VERSION, type GhostSample } from './ghostCodec';
import { exportGhostToJson, importGhostFromJson } from './ghostExport';
import { isVehicleEventsShape, type VehicleEvent } from '../vehicle/vehicleModeTypes';

const SAMPLE: GhostSample = { px: 1, py: 2, pz: -3, qx: 0, qy: 0, qz: 0, qw: 1 };
const GHOST = encodeGhostToBase64(encodeGhostSamples([SAMPLE, SAMPLE, SAMPLE]));

const LOG: VehicleEvent[] = [
  { step: 860, mode: 'capsizing' },
  { step: 908, mode: 'swimming' },
  { step: 910, mode: 'reboarding' },
  { step: 970, mode: 'raft' },
  { step: 21614, mode: 'portage' },
  { step: 24015, mode: 'raft' },
];

describe('.wsghost v6 vehicleEvents (#624 C)', () => {
  it('is codec v6', () => {
    expect(GHOST_CODEC_VERSION).toBe(6);
  });

  it('round-trips the log beside the starting vehicle', () => {
    const json = exportGhostToJson('delta', 600_000, GHOST, undefined, undefined, { vehicle: 'raft', vehicleEvents: LOG });
    const result = importGhostFromJson(json, 'delta');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.file.codecVersion).toBe(6);
    expect(result.file.vehicle).toBe('raft');
    expect(result.file.vehicleEvents).toEqual(LOG);
  });

  it('leaves an empty log out of the file', () => {
    const json = exportGhostToJson('delta', 600_000, GHOST, undefined, undefined, { vehicle: 'raft', vehicleEvents: [] });
    expect(JSON.parse(json)).not.toHaveProperty('vehicleEvents');
  });

  it('still imports a v5 file (no log) and a v1 file', () => {
    const v5 = { codecVersion: 5, mapId: 'delta', timeMs: 500_000, ghostData: GHOST, exportedAt: 0, vehicle: 'raft', launchHour: 18 };
    const r5 = importGhostFromJson(JSON.stringify(v5), 'delta');
    expect(r5.ok).toBe(true);
    if (r5.ok) expect(r5.file.vehicleEvents).toBeUndefined();
    const v1 = { codecVersion: 1, mapId: 'meander', timeMs: 75_000, ghostData: GHOST, exportedAt: 0 };
    expect(importGhostFromJson(JSON.stringify(v1), 'meander').ok).toBe(true);
  });

  it('refuses a malformed log', () => {
    const bad = (vehicleEvents: unknown) =>
      importGhostFromJson(JSON.stringify({ codecVersion: 6, mapId: 'delta', timeMs: 1, ghostData: GHOST, exportedAt: 0, vehicleEvents }), 'delta');
    expect(bad([{ step: 3, mode: 'sailing' }])).toEqual({ ok: false, reason: 'invalid_format' });
    expect(bad([{ step: 9, mode: 'raft' }, { step: 3, mode: 'capsizing' }])).toEqual({ ok: false, reason: 'invalid_format' });
    expect(bad([{ step: 1.5, mode: 'raft' }])).toEqual({ ok: false, reason: 'invalid_format' });
    expect(bad({ step: 1, mode: 'raft' })).toEqual({ ok: false, reason: 'invalid_format' });
  });

  it('shape: whole, non-negative steps in order, known modes', () => {
    expect(isVehicleEventsShape([])).toBe(true);
    expect(isVehicleEventsShape(LOG)).toBe(true);
    expect(isVehicleEventsShape([{ step: -1, mode: 'raft' }])).toBe(false);
    expect(isVehicleEventsShape([{ step: 0, mode: 'raft' }, { step: 0, mode: 'portage' }])).toBe(true);
  });
});
