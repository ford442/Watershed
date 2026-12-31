/**
 * ForkCards.tsx — the two channels at the fork ahead, one card on each side of the screen: what the
 * gate on that side leads into. Up from the pool above the gates until one is crossed. The card on
 * the vehicle's side is lit, in shape and words too: that is the channel it is steering into.
 */
import { useSyncExternalStore } from 'react';
import { formatNumber } from '../../i18n/format';
import { useT } from '../../i18n/useT';
import type { ChannelCard } from '../../systems/expedition/expeditionRun';
import { ChannelIcon } from './ChannelIcon';
import { biomeKey } from './biomeKey';
import { getForkReadout, subscribeForkReadout } from './forkReadout';
import { useExpeditionView } from './useExpeditionView';

/** River left to the gates when the cards come up, m: the pool, and a little before it. */
const SHOW_WITHIN = 330;

function Card({ card, yours }: { card: ChannelCard; yours: boolean }) {
  const t = useT();
  const left = card.channel === 0;
  return (
    <section className={`xp-card xp-card--${left ? 'left' : 'right'}${yours ? ' is-yours' : ''}`} aria-label={t(left ? 'expedition.fork.left' : 'expedition.fork.right')}>
      <h3 className="xp-card__title">
        <ChannelIcon character={card.character} />
        <span>{t(`expedition.channel.${card.character}`)}</span>
      </h3>
      <p className="xp-card__side">
        <span aria-hidden="true">{left ? '◀ ' : ''}</span>
        {yours ? t('expedition.fork.yours') : t(left ? 'expedition.fork.left' : 'expedition.fork.right')}
        <span aria-hidden="true">{left ? '' : ' ▶'}</span>
      </p>
      <ul className="xp-card__facts">
        <li>{t('expedition.card.length', { metres: formatNumber(Math.round(card.length / 10) * 10) })}</li>
        <li>{t('expedition.card.drop', { metres: formatNumber(Math.round(card.drop)) })}</li>
        <li className="xp-card__biome">{t(biomeKey(card.biome))}</li>
        <li>{t('expedition.card.water', { state: t(`flow.${card.forecast}`) })}</li>
        {card.hazards.map((kind, i) => (
          <li key={`${kind}-${i}`} className="xp-card__hazard">
            <span aria-hidden="true">▲ </span>
            {t(`expedition.hazard.${kind}`)}
          </li>
        ))}
        {card.cache && (
          <li className="xp-card__cache">
            <span aria-hidden="true">◆ </span>
            {t('expedition.card.cache')}
          </li>
        )}
      </ul>
    </section>
  );
}

export function ForkCards() {
  const t = useT();
  const { fork } = useExpeditionView();
  const { metres, side } = useSyncExternalStore(subscribeForkReadout, getForkReadout, getForkReadout);
  if (!fork?.channels || metres === null || metres > SHOW_WITHIN) return null;
  return (
    <div className="xp-cards" role="group" aria-label={t('expedition.fork.region')} data-testid="fork-cards">
      {fork.channels.map((card) => (
        <Card key={card.channel} card={card} yours={card.channel === side} />
      ))}
    </div>
  );
}
