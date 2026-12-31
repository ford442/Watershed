/** When a reserve is short: the HUD's colour, glyph and word (never the colour alone). */
import type { Grade } from '../../systems/settings/access';

export const warmthGrade = (warmth: number): Grade => (warmth < 0.25 ? 'bad' : warmth < 0.55 ? 'warn' : 'ok');
export const timeGrade = (seconds: number): Grade => (seconds < 20 ? 'bad' : seconds < 60 ? 'warn' : 'ok');

/** `4:07`. */
export const clockText = (seconds: number): string => {
  const whole = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};
