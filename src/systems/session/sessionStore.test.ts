import { useGameStore } from '../GameState';
import { useSessionStore } from '../session/sessionStore';
import { RENDER_SCALE_MAX, RENDER_SCALE_MIN } from '../../rendering/renderScale';

describe('sessionStore.renderScale — the adaptive valve (#419 phase C)', () => {
  beforeEach(() => {
    useSessionStore.getState().setRenderScale(RENDER_SCALE_MAX);
  });

  it('starts wide open', () => {
    expect(useSessionStore.getState().renderScale).toBe(RENDER_SCALE_MAX);
  });

  it('clamps and quantizes on the way in', () => {
    const { setRenderScale } = useSessionStore.getState();

    setRenderScale(0.7);
    expect(useSessionStore.getState().renderScale).toBe(0.7);

    setRenderScale(0.73);
    expect(useSessionStore.getState().renderScale).toBe(0.7);

    setRenderScale(0.01);
    expect(useSessionStore.getState().renderScale).toBe(RENDER_SCALE_MIN);

    setRenderScale(4);
    expect(useSessionStore.getState().renderScale).toBe(RENDER_SCALE_MAX);

    setRenderScale(Number.NaN);
    expect(useSessionStore.getState().renderScale).toBe(RENDER_SCALE_MAX);
  });

  it('survives a run reset — the valve describes the machine, not the run', () => {
    useSessionStore.getState().setRenderScale(0.6);
    useGameStore.getState().resetGameState();
    expect(useSessionStore.getState().renderScale).toBe(0.6);
  });

  it('is not a setting: the quality preset and the valve move independently', () => {
    useSessionStore.getState().setRenderScale(0.6);
    useSessionStore.getState().setSettings({ quality: 'ultra' });
    expect(useSessionStore.getState().settings.quality).toBe('ultra');
    expect(useSessionStore.getState().renderScale).toBe(0.6);
    expect(useSessionStore.getState().settings).not.toHaveProperty('renderScale');
  });
});
