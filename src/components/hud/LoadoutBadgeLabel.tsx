import { useEffect, useRef } from 'react';
import { getActiveLoadoutId } from '../../systems/journey/runSession';
import { getLoadoutDefinition, type LoadoutId } from '../../systems/survival';
import { useT } from '../../i18n/useT';

/** The loadout badge's text, written imperatively; resolved once per loadout / locale. */
export function LoadoutBadgeLabel() {
  const t = useT();
  const tRef = useRef(t);
  const loadoutLabelRef = useRef<HTMLSpanElement>(null);
  // The loadout badge's text per locale, resolved outside the tick.
  const loadoutTextRef = useRef<{ id: LoadoutId | null; text: string }>({ id: null, text: '' });

  useEffect(() => {
    tRef.current = t;
    loadoutTextRef.current = { id: null, text: '' };
  }, [t]);

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const loadoutEl = loadoutLabelRef.current;
      if (loadoutEl) {
        const id = getActiveLoadoutId();
        const cached = loadoutTextRef.current;
        if (cached.id !== id) {
          // A loadout or locale change: resolve once, write once.
          cached.id = id;
          cached.text = tRef.current(getLoadoutDefinition(id).shortLabelKey);
          loadoutEl.textContent = cached.text;
        }
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, []);

  return <span ref={loadoutLabelRef}>—</span>;
}
