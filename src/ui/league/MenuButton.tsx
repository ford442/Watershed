/** MenuButton — the start menu's way to the Ghost League's boards. Its own chunk, so its label rides with it. */
import { registerEnglish } from '../../i18n/i18n';
import { league } from '../../i18n/en/lazy/league';
import { useT } from '../../i18n/useT';

registerEnglish(league);

export default function MenuButton({ onOpen, onPreload }: { onOpen: () => void; onPreload: () => void }) {
  const t = useT();
  return (
    <button
      type="button"
      className="start-menu-settings-btn start-menu-league-btn"
      onClick={onOpen}
      onPointerEnter={onPreload}
      onFocus={onPreload}
    >
      {t('league.menu')}
    </button>
  );
}
