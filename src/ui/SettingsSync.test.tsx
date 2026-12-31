import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { useSessionStore } from '../systems/session/sessionStore';
import { useSettingsStore } from '../systems/settings/useSettingsStore';
import { QualitySync, SettingsSync } from './SettingsSync';

/** As App mounts them: a restart bumps the epoch. */
const Syncs = ({ epoch }: { epoch: number }) => (
  <>
    <QualitySync />
    <SettingsSync key={epoch} />
  </>
);

const quality = () => useSessionStore.getState().settings.quality;

describe('the player’s preset and the session’s', () => {
  const before = { quality: useSettingsStore.getState().quality, _hasHydrated: useSettingsStore.getState()._hasHydrated };
  const sessionBefore = quality();
  beforeEach(() => useSettingsStore.setState({ quality: 'high', _hasHydrated: true }));
  afterEach(() => {
    useSettingsStore.setState(before);
    useSessionStore.getState().setSettings({ quality: sessionBefore });
  });

  it('a restart leaves the preset this session plays at (a software boot’s Low) alone', () => {
    const { rerender } = render(<Syncs epoch={0} />);
    expect(quality()).toBe('high');
    act(() => useSessionStore.getState().setSettings({ quality: 'low' }));
    rerender(<Syncs epoch={1} />);
    expect(quality()).toBe('low');
  });

  it('a change the player makes still applies after one', () => {
    const { rerender } = render(<Syncs epoch={0} />);
    act(() => useSessionStore.getState().setSettings({ quality: 'low' }));
    rerender(<Syncs epoch={1} />);
    act(() => useSettingsStore.setState({ quality: 'med' }));
    expect(quality()).toBe('medium');
  });
});
