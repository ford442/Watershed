import type { ChannelCharacter } from '../../systems/expedition/expeditionTables';
import { CHANNEL_LOOK } from './channelLook';

/** A channel's mark, in its own colour. Decorative: whatever shows it names the channel too. */
export function ChannelIcon({ character, className = 'xp-icon' }: { character: ChannelCharacter; className?: string }) {
  const { path, colour } = CHANNEL_LOOK[character];
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke={colour} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}
