/**
 * The lazy English parts, by type only (#566): `import type` is erased, so none
 * of these strings reach the entry through here. Each part's chunk imports it
 * for real and registers it (see en.ts).
 */
import type { captions } from './en/lazy/captions';
import type { coach } from './en/lazy/coach';
import type { expedition } from './en/lazy/expedition';
import type { hazards } from './en/lazy/hazards';
import type { history } from './en/lazy/history';
import type { inputNames } from './en/lazy/inputNames';
import type { journey } from './en/lazy/journey';
import type { league } from './en/lazy/league';
import type { pauseMenu } from './en/lazy/pauseMenu';
import type { photo } from './en/lazy/photo';
import type { platform } from './en/lazy/platform';
import type { race } from './en/lazy/race';
import type { raftHud } from './en/lazy/raftHud';
import type { readWater } from './en/lazy/readWater';
import type { runResults } from './en/lazy/runResults';
import type { settingsPanel } from './en/lazy/settingsPanel';
import type { todaysRiver } from './en/lazy/todaysRiver';
import type { touchControls } from './en/lazy/touchControls';
import type { userRivers } from './en/lazy/userRivers';
import type { workshop } from './en/lazy/workshop';

export type LazyEnglish = typeof captions &
  typeof coach &
  typeof expedition &
  typeof inputNames &
  typeof hazards &
  typeof history &
  typeof journey &
  typeof league &
  typeof pauseMenu &
  typeof photo &
  typeof platform &
  typeof race &
  typeof raftHud &
  typeof readWater &
  typeof runResults &
  typeof settingsPanel &
  typeof todaysRiver &
  typeof touchControls &
  typeof userRivers &
  typeof workshop;
