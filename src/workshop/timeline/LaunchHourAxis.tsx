/**
 * LaunchHourAxis — the river's 24 launch hours, one row per authored water event and hazard,
 * filled where it is live (#597 D.2). It answers "what does a 06:00 start meet, and a 14:00 one";
 * the hours themselves are edited in the inspector (HydroSection, HazardSection).
 *
 * Closed until asked for: the segment timeline above is the everyday view.
 */
import React, { useMemo } from 'react';
import type { LevelData } from '../../systems/map/MapSystem.types';
import { isHydroEventActiveAtHour, parseHydroEvents } from '../../systems/water/hydroEvents';
import { isHazardLiveAtHour } from '../../systems/hazards/hazardHours';
import { humanize } from '../schemaForm/segmentFields';
import { workshopStore } from '../workshopStore';

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const hh = (hour: number) => String(hour).padStart(2, '0');

export interface HourRow {
  id: string;
  name: string;
  segmentIndex: number;
  live: boolean[];
}

export function launchHourRows(level: LevelData): HourRow[] {
  const events = parseHydroEvents(level.hydroEvents);
  const water = events.map((event) => ({
    id: `water:${event.id}`,
    name: humanize(event.kind),
    segmentIndex: event.segmentIndex,
    live: HOURS.map((hour) => isHydroEventActiveAtHour(event, hour)),
  }));
  const hazards = (level.hazards ?? []).map((hazard) => ({
    id: `hazard:${hazard.id}`,
    name: humanize(hazard.kind),
    segmentIndex: hazard.segmentIndex,
    live: HOURS.map((hour) => isHazardLiveAtHour(hazard, hour, events)),
  }));
  return [...water, ...hazards].sort((a, b) => a.segmentIndex - b.segmentIndex);
}

export function LaunchHourAxis({ level }: { level: LevelData }) {
  const rows = useMemo(() => launchHourRows(level), [level]);
  const position = (index: number) => level.segments.findIndex((s) => s.index === index) + 1;

  return (
    <details className="ws-hours">
      <summary>Launch hours ({rows.length} water events and hazards)</summary>
      {rows.length === 0 ? (
        <p className="ws-tl-empty">Nothing on this river changes with the hour you launch.</p>
      ) : (
        <div className="ws-hours-scroll">
          <table className="ws-hours-table">
            <caption className="ws-sr-only">What is live at each launch hour, 00 to 23</caption>
            <thead>
              <tr>
                <th scope="col">Segment</th>
                {HOURS.map((hour) => (
                  <th key={hour} scope="col">
                    {hh(hour)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <th scope="row">
                    <button type="button" className="ws-btn" onClick={() => workshopStore.getState().selectSegment(row.segmentIndex)}>
                      {position(row.segmentIndex)} · {row.name}
                    </button>
                  </th>
                  {row.live.map((live, hour) => (
                    <td key={hour} className={live ? 'is-live' : undefined}>
                      <span aria-hidden="true">{live ? '■' : '·'}</span>
                      <span className="ws-sr-only">{live ? `live at ${hh(hour)}` : `not at ${hh(hour)}`}</span>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}
