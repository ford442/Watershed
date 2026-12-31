/**
 * channelLook.ts — a channel's mark: the same shape and colour on its gate in the river, on its
 * card, and on the route in the results. The shape says it alone (24 × 24 box, drawn as strokes).
 */
import type { ChannelCharacter } from '../../systems/expedition/expeditionTables';

export const CHANNEL_LOOK: Readonly<Record<ChannelCharacter, { path: string; colour: string }>> = {
  // Down, and down again.
  steep: { path: 'M4 4l8 7 8-7M4 12l8 7 8-7', colour: '#ff9b6b' },
  // The river goes round.
  long: { path: 'M3 19c8 0 4-14 9-14s1 14 9 14', colour: '#e6d59a' },
  // A snowflake.
  cold: { path: 'M12 2.5v19M3.8 7.3l16.4 9.4M3.8 16.7l16.4-9.4', colour: '#8fd6ff' },
  // Peaks in the channel.
  rocky: { path: 'M2.5 19l5.5-10 4 6 4-10 5.5 14z', colour: '#d9b48f' },
  // Two walls closing.
  narrow: { path: 'M6 3c4 5 4 13 0 18M18 3c-4 5-4 13 0 18', colour: '#c9adff' },
};
