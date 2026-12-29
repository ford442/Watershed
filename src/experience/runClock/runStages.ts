/**
 * runStages.ts — what mounts the run clock over a clocked run's world, per owner (#660 C, #671).
 * Each is in its owner's lazy chunk, loaded before such a run can start; null until then, and
 * `useGamePhase` starts an ordinary run when it is not there.
 */
import type { ComponentType, RefObject } from 'react';
import type { RunClockOwner } from '../../input/fixedClock';
import { raceRoom } from '../../race/raceRoomChunk';
import { leagueClockChunk } from '../league/leagueClockChunk';
import type { VehicleRigidBodyRef } from '../types';

export type RunStage = ComponentType<{ vehicleRef: RefObject<VehicleRigidBodyRef | null> }>;

export const runStageFor = (owner: RunClockOwner): RunStage | null =>
  (owner === 'race' ? raceRoom.get()?.RaceStage : leagueClockChunk?.get()?.LeagueClock) ?? null;
