/**
 * JourneyPanel.tsx — the Journey screen (#611 A): River Stones banked, how they
 * are earned, the last awards, and the unlock catalog (buy / equip). A lazy
 * chunk opened from the start menu; the ledger's rules load with it
 * (journeyStore.ts), never on the boot path.
 */
import React, { useRef, useState, useSyncExternalStore } from 'react';
import { useMenuFocus } from '../hooks/useMenuFocus';
import { registerEnglish, type PlainKey } from '../i18n/i18n';
import { journey } from '../i18n/en/lazy/journey';
import { useT } from '../i18n/useT';
import { mapLabel } from '../i18n/mapLabel';
import { isMapRegistryId, type MapRegistryId } from '../maps/registry';
import { buyUnlock, equipCosmetic, getLedger, subscribeLedger } from '../systems/journey/journeyStore';
import { STONE_RULES } from '../systems/journey/stones';
import { UNLOCKS, isCosmeticSlot, type UnlockDef, type UnlockKind } from '../systems/journey/unlocks';
import { PADDLES, RAFT_SKINS } from '../systems/journey/cosmetics';
import { SKY_VARIANTS } from '../systems/journey/skyVariants';
import type { JourneyAwardRecord } from '../systems/journey/journeyLedger';

registerEnglish(journey);

const KINDS: ReadonlyArray<UnlockKind> = ['raftSkin', 'paddle', 'sky', 'propPack', 'access'];

/** A colour chip for a cosmetic, when it has one (decorative: the name says what it is). */
function swatch(item: UnlockDef): string | null {
  if (item.kind === 'raftSkin') return RAFT_SKINS[item.id] ?? '#5b4127';
  if (item.kind === 'paddle') return PADDLES[item.id]?.blade ?? null;
  if (item.kind === 'sky') return SKY_VARIANTS[item.id]?.color ?? '#7ea7c8';
  return null;
}

function HistoryEntry({ entry }: { entry: JourneyAwardRecord }) {
  const t = useT();
  const where =
    entry.map === 'carriedOver'
      ? t('journey.history.carriedOver')
      : t('journey.history.entry', { map: isMapRegistryId(entry.map) ? mapLabel(entry.map) : entry.map, date: entry.date });
  return (
    <li className="journey-history-item">
      <div className="journey-history-head">
        <span>{where}</span>
        <span className="journey-history-total">{t('journey.history.total', { count: entry.total })}</span>
      </div>
      <p className="journey-history-lines">
        {entry.lines
          .map((line) => t('journey.reasonLine', { reason: t(`journey.reason.${line.reason}`, { count: line.count }), stones: line.stones }))
          .join(' · ')}
      </p>
    </li>
  );
}

export function JourneyPanel({ onClose }: { onClose: () => void }) {
  const t = useT();
  const ledger = useSyncExternalStore(subscribeLedger, getLedger, getLedger);
  const [notice, setNotice] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useMenuFocus(panelRef, { onBack: onClose });

  const name = (item: UnlockDef) => t(`journey.item.${item.id}` as PlainKey);
  const buy = (item: UnlockDef) => {
    if (buyUnlock(item.id) === null) setNotice(t('journey.bought', { name: name(item) }));
  };

  const earn: Array<[string, string]> = [
    ['learned', t('journey.earn.learned', { stones: STONE_RULES.learned })],
    ['finish', t('journey.earn.finish', { stones: STONE_RULES.finish })],
    ['firstFinish', t('journey.earn.firstFinish', { stones: STONE_RULES.firstFinish })],
    ['distance', t('journey.earn.distance', { segments: STONE_RULES.segmentsPerStone, cap: STONE_RULES.distanceCap })],
    ['goldSplits', t('journey.earn.goldSplits', { cap: STONE_RULES.goldSplitCap })],
    ['hazards', t('journey.earn.hazards', { stones: STONE_RULES.hazardSurvived, cap: STONE_RULES.hazardCap })],
    ['noAssist', t('journey.earn.noAssist', { stones: STONE_RULES.noAssist })],
    ['dailyStreak', t('journey.earn.dailyStreak', { cap: STONE_RULES.dailyStreakCap })],
  ];

  return (
    <div className="journey-panel" role="dialog" aria-labelledby="journey-title" ref={panelRef}>
      <div className="journey-head">
        <h2 id="journey-title" className="journey-title">{t('journey.title')}</h2>
        <p className="journey-balance" aria-live="polite">
          <span className="journey-stone-glyph" aria-hidden="true">◆</span>
          {t('journey.balance', { count: ledger.balance })}
        </p>
        <p className="journey-lifetime">{t('journey.lifetime', { count: ledger.lifetime })}</p>
      </div>

      {notice && (
        <p className="journey-notice" role="status">
          {notice}
        </p>
      )}

      {KINDS.map((kind) => (
        <section key={kind} className="journey-section" aria-labelledby={`journey-kind-${kind}`}>
          <h3 id={`journey-kind-${kind}`} className="journey-section-title">
            {t(`journey.kind.${kind}`)}
          </h3>
          <ul className="journey-items">
            {UNLOCKS.filter((u) => u.kind === kind).map((item) => {
              const owned = ledger.unlocked.includes(item.id);
              const equipped = isCosmeticSlot(item.kind) && ledger.equipped[item.kind] === item.id;
              const short = item.cost - ledger.balance;
              const locked = !owned && item.requiresFinish !== undefined && !ledger.finishedMaps.includes(item.requiresFinish);
              const chip = swatch(item);
              const slug = item.id.replace('.', '-');
              const descId = `journey-desc-${slug}`;
              const nameId = `journey-name-${slug}`;
              const buyId = `journey-buy-${slug}`;
              return (
                <li key={item.id} className={`journey-item${equipped ? ' is-equipped' : ''}`}>
                  {chip && <span className="journey-swatch" style={{ background: chip }} aria-hidden="true" />}
                  <div className="journey-item-text">
                    <span className="journey-item-name" id={nameId}>
                      {name(item)}
                    </span>
                    <span className="journey-item-desc" id={descId}>
                      {t(`journey.item.${item.id}.desc` as PlainKey)}
                      {!owned && short > 0 && <> · {t('journey.short', { count: short })}</>}
                      {locked && <> · {t('journey.locked', { map: mapLabel(item.requiresFinish as MapRegistryId) })}</>}
                    </span>
                  </div>
                  <div className="journey-item-action">
                    {!owned && (
                      <button
                        type="button"
                        className="journey-btn journey-btn--buy"
                        disabled={short > 0 || locked}
                        id={buyId}
                        // Its own visible text first, then the item: "Unlock · 15 stones Moss hull" (WCAG 2.5.3).
                        aria-labelledby={`${buyId} ${nameId}`}
                        aria-describedby={descId}
                        onClick={() => buy(item)}
                      >
                        {t('journey.unlock', { cost: t('journey.cost', { count: item.cost }) })}
                      </button>
                    )}
                    {owned && isCosmeticSlot(item.kind) && !equipped && (
                      <button
                        type="button"
                        className="journey-btn"
                        aria-label={t('journey.equip.aria', { name: name(item) })}
                        onClick={() => equipCosmetic(item.id)}
                      >
                        {t('journey.equip')}
                      </button>
                    )}
                    {equipped && (
                      <span className="journey-state journey-state--equipped">
                        <span aria-hidden="true">✓ </span>
                        {t('journey.equipped')}
                      </span>
                    )}
                    {owned && !isCosmeticSlot(item.kind) && (
                      <span className="journey-state">
                        <span aria-hidden="true">✓ </span>
                        {t('journey.owned')}
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      <section className="journey-section" aria-labelledby="journey-earn">
        <h3 id="journey-earn" className="journey-section-title">{t('journey.earn.title')}</h3>
        <ul className="journey-earn">
          {earn.map(([id, text]) => (
            <li key={id}>{text}</li>
          ))}
        </ul>
        <p className="journey-note">{t('journey.earn.note')}</p>
      </section>

      <section className="journey-section" aria-labelledby="journey-history">
        <h3 id="journey-history" className="journey-section-title">{t('journey.history.title')}</h3>
        {ledger.history.length === 0 ? (
          <p className="journey-note">{t('journey.history.empty')}</p>
        ) : (
          <ol className="journey-history">
            {ledger.history.map((entry, i) => (
              <HistoryEntry key={`${entry.date}-${entry.map}-${i}`} entry={entry} />
            ))}
          </ol>
        )}
      </section>

      <div className="journey-footer">
        <button type="button" className="settings-panel-close-btn journey-close-btn" onClick={onClose}>
          {t('journey.back')}
        </button>
      </div>
    </div>
  );
}

export default JourneyPanel;
