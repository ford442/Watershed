/**
 * WaterReadingHud.tsx — the "read the water" chip (#659 C.3), its own lazy chunk.
 *
 * Names the water under the boat (or the runner) — tongue, eddy line, eddy — with a shape and a
 * word, the same reading the water's overlay tints (systems/water/readWater.ts), so the assist
 * never rests on colour (ACCESS.md). Says nothing over unremarkable water, or with no field
 * (Low quality has none). Polled once a frame; re-renders only when the reading changes.
 */
import React, { useEffect, useState } from 'react';
import { useGameStore } from '../../systems/GameState';
import { readWaterAt, WATER_GLYPH, type WaterReading } from '../../systems/water/readWater';
import { useT } from '../../i18n/useT';
import { registerEnglish } from '../../i18n/i18n';
import { readWater } from '../../i18n/en/lazy/readWater';

registerEnglish(readWater);

export default function WaterReadingHud(): React.ReactElement | null {
  const t = useT();
  const [reading, setReading] = useState<WaterReading | null>(null);

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const at = useGameStore.getState().playerPosition;
      setReading(readWaterAt(at.x, at.z));
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, []);

  if (!reading) return null;
  return (
    <div className="water-reading" role="status" aria-label={t('readWater.region')} data-reading={reading} data-testid="water-reading">
      <span aria-hidden="true">{WATER_GLYPH[reading]}</span>
      <span>{t(`readWater.${reading}`)}</span>
    </div>
  );
}
