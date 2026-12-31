/** Water field — the SWE grid in force and its height thumb. */
import React, { useSyncExternalStore } from 'react';
import { getSWEStatus, subscribeSWEStatus } from '../../systems/water/sweStatus';
import { MetricRow, SectionTitle } from './primitives';
import { SweHeightThumb } from './SweHeightThumb';

export function WaterFieldSection() {
  const swe = useSyncExternalStore(subscribeSWEStatus, getSWEStatus, getSWEStatus);
  return (
    <>
      <SectionTitle>Water field — watershed_native</SectionTitle>
      <MetricRow label="SWE displacement" value={swe.enabled ? (swe.grid ?? 'on') : 'off (quality)'} t="ok" />
      <SweHeightThumb />
    </>
  );
}
