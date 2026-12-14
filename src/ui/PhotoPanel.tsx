/**
 * PhotoPanel.tsx — Photo mode's controls (E.1), a lazy chunk over the paused run.
 *
 * The camera itself is `components/PhotoStage.tsx` inside the Canvas; this is the DOM half: a
 * full-screen pointer surface (drag to look, wheel / pinch to dolly), a drawer of settings
 * (FOV, exposure, depth of field, time of day) and the save buttons, plus on-screen move buttons
 * for touch. The sim stays paused the whole time: the pause phase is never left, and the sky
 * clock is put back on exit (`photoSky.ts`).
 *
 * Keyboard: Tab / arrows walk the drawer, the sliders step on ← →; the camera flies on W A S D / Q E
 * (the arrow keys belong to the drawer while focus is in it). Gamepad: d-pad walks and steps the
 * drawer, A presses, B leaves, Y saves ×1, X hides the drawer; the sticks and triggers fly the camera.
 * Touch: one finger drags the view, two pinch it forward and back, the six buttons fly.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useMenuFocus } from '../hooks/useMenuFocus';
import { registerEnglish } from '../i18n/i18n';
import { photo } from '../i18n/en/lazy/photo';
import { useT } from '../i18n/useT';
import { formatFixed, formatLaunchHour, formatNumber } from '../i18n/format';
import { listFocusable, nudgeRange } from '../input/menuFocusImpl';
import { PAD_BUTTON } from '../input/sources/gamepadMapping';
import { currentPhotoHour } from '../systems/photo/photoSky';
import {
  PHOTO_EV_MAX,
  PHOTO_FOCUS_MAX,
  PHOTO_FOCUS_MIN,
  PHOTO_FOV_MAX,
  PHOTO_FOV_MIN,
  clearPhotoInput,
  photoInput,
  usePhotoStore,
} from '../systems/photo/photoState';

registerEnglish(photo);

interface PhotoPanelProps {
  onClose: () => void;
}

/** Pad buttons that act once per press: d-pad walk / step, A, B, X, Y. */
const EDGE_BUTTONS = [PAD_BUTTON.UP, PAD_BUTTON.DOWN, PAD_BUTTON.LEFT, PAD_BUTTON.RIGHT, PAD_BUTTON.A, PAD_BUTTON.B, PAD_BUTTON.X, PAD_BUTTON.Y];

/** A hold-to-move touch button. */
function MoveButton({
  axis,
  sign,
  label,
  glyph,
}: {
  axis: 'right' | 'forward' | 'up';
  sign: 1 | -1;
  label: string;
  glyph: string;
}) {
  const press = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    photoInput[axis] = sign;
  };
  const release = () => {
    if (photoInput[axis] === sign) photoInput[axis] = 0;
  };
  return (
    <button
      type="button"
      className="photo-move-btn"
      aria-label={label}
      onPointerDown={press}
      onPointerUp={release}
      onPointerCancel={release}
      onPointerLeave={release}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span aria-hidden="true">{glyph}</span>
    </button>
  );
}

export default function PhotoPanel({ onClose }: PhotoPanelProps) {
  const t = useT();
  const s = usePhotoStore();
  const [hidden, setHidden] = useState(false);
  const [hour, setHourLocal] = useState(() => currentPhotoHour());
  const panelRef = useRef<HTMLDivElement>(null);
  const showRef = useRef<HTMLButtonElement>(null);
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;
  const captureOnce = () => usePhotoStore.getState().capture(1);

  // Open Photo mode with this panel; close it (and the sky, the look) with it.
  useEffect(() => {
    usePhotoStore.getState().begin(70);
    return () => {
      usePhotoStore.getState().end();
      clearPhotoInput();
    };
  }, []);

  useMenuFocus(panelRef, { gamepad: false, onBack: onClose });

  // Escape leaves; H hides the drawer for a clean look at the frame.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (e.code === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.code === 'KeyH' && !(e.target instanceof HTMLInputElement && e.target.type !== 'range')) {
        setHidden((h) => !h);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Gamepad: the d-pad walks and steps the drawer; the sticks belong to the camera (PhotoStage).
  useEffect(() => {
    const was = new Set<number>();
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const pad = typeof navigator !== 'undefined' && navigator.getGamepads ? Array.from(navigator.getGamepads()).find((g) => g?.connected) : undefined;
      if (!pad) return;
      for (const b of EDGE_BUTTONS) {
        const down = Boolean(pad.buttons[b]?.pressed);
        const edge = down && !was.has(b);
        if (down) was.add(b);
        else was.delete(b);
        if (!edge) continue;
        const panel = panelRef.current;
        const active = document.activeElement as HTMLElement | null;
        if (b === PAD_BUTTON.B) onClose();
        else if (b === PAD_BUTTON.Y) captureOnce();
        else if (b === PAD_BUTTON.X) setHidden((h) => !h);
        else if (hiddenRef.current) showRef.current?.focus();
        else if (panel && (b === PAD_BUTTON.UP || b === PAD_BUTTON.DOWN)) {
          const items = listFocusable(panel);
          if (items.length === 0) continue;
          const at = active ? items.indexOf(active) : -1;
          const next = b === PAD_BUTTON.DOWN ? (at + 1) % items.length : (at <= 0 ? items.length : at) - 1;
          items[next]?.focus();
        } else if (b === PAD_BUTTON.LEFT || b === PAD_BUTTON.RIGHT) {
          if (active instanceof HTMLInputElement && active.type === 'range') nudgeRange(active, b === PAD_BUTTON.RIGHT ? 1 : -1);
        } else if (b === PAD_BUTTON.A && active && panel?.contains(active)) active.click();
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [onClose]);

  // The pointer surface: one finger / the mouse drags the view, two fingers pinch, the wheel dollies.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef(0);
  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    pinch.current = 0;
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const now = { x: e.clientX, y: e.clientY };
    if (!Number.isFinite(now.x + now.y)) return;
    pointers.current.set(e.pointerId, now);
    if (pointers.current.size === 1) {
      photoInput.dragDx += now.x - prev.x;
      photoInput.dragDy += now.y - prev.y;
    } else if (pointers.current.size === 2) {
      const [a, b] = Array.from(pointers.current.values());
      const d = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      if (pinch.current) photoInput.dolly += (d - pinch.current) * 0.05;
      pinch.current = d;
    }
  };
  const onUp = (e: React.PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    pinch.current = 0;
  };
  const onWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    photoInput.dolly += -e.deltaY * 0.01;
  };

  const shot = s.lastShot;
  const busy = s.request !== null;
  const wholeHour = Math.floor(hour);

  return (
    <div className="photo-root">
      <div
        className="photo-surface"
        role="img"
        aria-label={t('photo.surface')}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onWheel={onWheel}
      />

      {hidden ? (
        <button ref={showRef} type="button" className="photo-show-btn" onClick={() => setHidden(false)}>
          {t('photo.showPanel')}
        </button>
      ) : (
        <div className="photo-panel" ref={panelRef} role="group" aria-label={t('photo.title')}>
          <h1 className="photo-title">{t('photo.title')}</h1>
          <p className="photo-hint">{t('photo.hint')}</p>

          <div className="photo-row">
            <label htmlFor="photo-fov">
              {t('photo.fov')} <span className="photo-value">{t('photo.fovValue', { value: formatNumber(Math.round(s.fov)) })}</span>
            </label>
            <input id="photo-fov" type="range" min={PHOTO_FOV_MIN} max={PHOTO_FOV_MAX} step={1} value={s.fov} onChange={(e) => s.setFov(Number(e.target.value))} />
          </div>

          <div className="photo-row">
            <label htmlFor="photo-ev">
              {t('photo.exposure')} <span className="photo-value">{t('photo.exposureValue', { value: formatFixed(s.exposureEv, 1) })}</span>
            </label>
            <input id="photo-ev" type="range" min={-PHOTO_EV_MAX} max={PHOTO_EV_MAX} step={0.25} value={s.exposureEv} onChange={(e) => s.setExposureEv(Number(e.target.value))} />
          </div>

          <div className="photo-row">
            <label htmlFor="photo-hour">
              {t('photo.hour')} <span className="photo-value">{formatLaunchHour(wholeHour)}</span>
            </label>
            <input
              id="photo-hour"
              type="range"
              min={0}
              max={23.75}
              step={0.25}
              value={hour}
              onChange={(e) => {
                const v = Number(e.target.value);
                setHourLocal(v);
                s.setHour(v);
              }}
            />
            <p className="photo-note">{t('photo.hourReset')}</p>
          </div>

          <div className="photo-row">
            <button type="button" className="photo-toggle" aria-pressed={s.dofOn} onClick={() => s.setDofOn(!s.dofOn)}>
              {s.dofOn ? t('photo.dofOn') : t('photo.dofOff')}
            </button>
            <label htmlFor="photo-focus">
              {t('photo.focus')} <span className="photo-value">{t('photo.focusValue', { value: formatNumber(Math.round(s.dofFocusM)) })}</span>
            </label>
            <input id="photo-focus" type="range" min={PHOTO_FOCUS_MIN} max={PHOTO_FOCUS_MAX} step={1} value={s.dofFocusM} disabled={!s.dofOn} onChange={(e) => s.setDofFocusM(Number(e.target.value))} />
            <label htmlFor="photo-blur">
              {t('photo.blur')} <span className="photo-value">{t('photo.blurValue', { value: formatNumber(Math.round(s.dofAmount * 100)) })}</span>
            </label>
            <input id="photo-blur" type="range" min={0} max={1} step={0.05} value={s.dofAmount} disabled={!s.dofOn} onChange={(e) => s.setDofAmount(Number(e.target.value))} />
          </div>

          <div className="photo-actions">
            <button type="button" className="photo-capture" disabled={busy} onClick={() => s.capture(1)} aria-label={`${t('photo.capture1')} — ${t('photo.capture1Label')}`}>
              {t('photo.capture1')}
            </button>
            <button type="button" className="photo-capture" disabled={busy} onClick={() => s.capture(2)} aria-label={`${t('photo.capture2')} — ${t('photo.capture2Label')}`}>
              {t('photo.capture2')}
            </button>
            <button type="button" className="photo-toggle" onClick={() => setHidden(true)}>
              {t('photo.hidePanel')}
            </button>
            <button type="button" className="photo-done" onClick={onClose} aria-label={`${t('photo.done')} — ${t('photo.doneLabel')}`}>
              {t('photo.done')}
            </button>
          </div>

          <p className="photo-status" role="status">
            {shot ? (shot.ok ? t('photo.saved', { name: shot.name, width: formatNumber(shot.width), height: formatNumber(shot.height) }) : t('photo.failed')) : ''}
          </p>

          <div className="photo-pad" role="group" aria-label={t('photo.move')}>
            <MoveButton axis="forward" sign={1} glyph="▲" label={t('photo.move.forward')} />
            <MoveButton axis="right" sign={-1} glyph="◀" label={t('photo.move.left')} />
            <MoveButton axis="right" sign={1} glyph="▶" label={t('photo.move.right')} />
            <MoveButton axis="forward" sign={-1} glyph="▼" label={t('photo.move.back')} />
            <MoveButton axis="up" sign={1} glyph="⤒" label={t('photo.move.up')} />
            <MoveButton axis="up" sign={-1} glyph="⤓" label={t('photo.move.down')} />
          </div>
        </div>
      )}
    </div>
  );
}
