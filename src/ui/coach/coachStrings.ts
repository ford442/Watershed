/**
 * The coach's English, registered once for every chunk that renders it (#566):
 * import this module for its side effect before using a `coach.` / `lesson.` /
 * `tip.` / `control.` / `bind.` / `controls.` key.
 */
import { registerEnglish } from '../../i18n/i18n';
import { coach } from '../../i18n/en/lazy/coach';

registerEnglish(coach);
