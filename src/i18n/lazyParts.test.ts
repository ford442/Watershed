/**
 * Lazy English parts (#566): a part in en/lazy/ is registered by one chunk and
 * may only be rendered there — a key used by a boot-path file would read as its
 * own key until that chunk happened to load. Checks literal keys and
 * `` `prefix.${x}` `` templates; settingsDerive holds the Options' label keys as data.
 */
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { captions } from './en/lazy/captions';
import { coach } from './en/lazy/coach';
import { expedition } from './en/lazy/expedition';
import { hazards } from './en/lazy/hazards';
import { history } from './en/lazy/history';
import { inputNames } from './en/lazy/inputNames';
import { journey } from './en/lazy/journey';
import { league } from './en/lazy/league';
import { pauseMenu } from './en/lazy/pauseMenu';
import { photo } from './en/lazy/photo';
import { platform } from './en/lazy/platform';
import { raftHud } from './en/lazy/raftHud';
import { readWater } from './en/lazy/readWater';
import { runResults } from './en/lazy/runResults';
import { settingsPanel } from './en/lazy/settingsPanel';
import { todaysRiver } from './en/lazy/todaysRiver';
import { touchControls } from './en/lazy/touchControls';
import { userRivers } from './en/lazy/userRivers';
import { workshop } from './en/lazy/workshop';

const lazy = { captions, coach, expedition, inputNames, hazards, history, journey, league, pauseMenu, photo, platform, raftHud, readWater, runResults, settingsPanel, todaysRiver, touchControls, userRivers, workshop };

/** `alsoUnder`: a folder of modules only the owner imports, so they ride in its chunk (#559 C). */
const OWNER: Record<keyof typeof lazy, { file: string; alsoNames?: string[]; alsoUnder?: string | string[] }> = {
  captions: { file: 'src/components/CaptionLayer.tsx' },
  coach: {
    file: 'src/ui/coach/coachStrings.ts',
    // PauseMenu names the controls page's button, and imports coachStrings for it.
    alsoNames: ['src/components/PauseMenu.tsx'],
    alsoUnder: 'src/ui/coach/',
  },
  // The panel, the HUD and the results each import it: whichever chunk is first in registers it.
  expedition: { file: 'src/ui/expedition/expeditionStrings.ts', alsoUnder: 'src/ui/expedition/' },
  inputNames: { file: 'src/ui/settingsPanel/bindingLabel.ts' },
  hazards: { file: 'src/components/HazardBanner.tsx' },
  history: {
    file: 'src/ui/HistoryPanel.tsx',
    alsoNames: ['src/components/ChallengeCard.tsx', 'src/ui/settingsPanel/DataSection.tsx'],
  },
  journey: { file: 'src/ui/JourneyPanel.tsx' },
  league: { file: 'src/ui/league/LeaguePanel.tsx', alsoUnder: 'src/ui/league/' },
  settingsPanel: {
    file: 'src/ui/SettingsPanel.tsx',
    alsoNames: ['src/systems/settings/settingsDerive.ts'],
    alsoUnder: 'src/ui/settingsPanel/',
  },
  pauseMenu: { file: 'src/components/PauseMenu.tsx' },
  photo: { file: 'src/ui/PhotoPanel.tsx' },
  platform: { file: 'src/ui/ServiceWorkerToast.tsx' },
  raftHud: { file: 'src/components/hud/RaftModeHud.tsx' },
  readWater: { file: 'src/components/hud/WaterReadingHud.tsx' },
  runResults: { file: 'src/components/RunResultsPanel.tsx' },
  touchControls: { file: 'src/components/TouchControls.tsx' },
  todaysRiver: { file: 'src/components/TodaysRiverCard.tsx' },
  userRivers: { file: 'src/components/UserRiverPanel.tsx', alsoNames: ['src/components/RiverPreviewCard.tsx'] },
  workshop: { file: 'src/workshop/Workshop.tsx', alsoUnder: ['src/workshop/placement/', 'src/workshop/preview/', 'src/workshop/share/', 'src/workshop/timeline/', 'src/workshop/verify/'] },
};

const sources = execSync("git ls-files -co --exclude-standard 'src/**/*.ts' 'src/**/*.tsx'", { encoding: 'utf8' })
  .trim()
  .split('\n')
  .filter((f) => !/\.(test|spec)\.tsx?$/.test(f) && !f.startsWith('src/i18n/'))
  .map((file) => ({ file, text: readFileSync(file, 'utf8') }));

describe('lazy English parts', () => {
  for (const [name, part] of Object.entries(lazy) as [keyof typeof lazy, Record<string, unknown>][]) {
    const { file, alsoNames = [], alsoUnder } = OWNER[name];
    const allowed = new Set([file, ...alsoNames]);
    const folders = [alsoUnder ?? []].flat();

    it(`${name} is registered by ${file}`, () => {
      const text = readFileSync(file, 'utf8');
      expect(text).toContain(`registerEnglish(${name})`);
    });

    it(`${name}'s keys are used only in its chunk`, () => {
      const offenders: string[] = [];
      for (const key of Object.keys(part)) {
        const prefixes = key.split('.').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('.') + '.');
        for (const { file: f, text } of sources) {
          if (allowed.has(f) || folders.some((dir) => f.startsWith(dir))) continue;
          if (text.includes(`'${key}'`) || prefixes.some((p) => text.includes('`' + p + '${'))) offenders.push(`${key} in ${f}`);
        }
      }
      expect(offenders).toEqual([]);
    });
  }
});
