/**
 * Workshop.tsx — the River Workshop: the player-facing river editor, opened
 * from the start menu (River Workshop A). One lazy chunk (`build-budget.json`
 * `workshopMaxBytes`); nothing here rides the entry.
 *
 *   - Segment Inspector (left), 3D viewport (centre), Biome Selector (right),
 *     validation (bottom), as the 2025 dev editor had them;
 *   - state in `workshopStore` — `LevelData` as the source of truth, zundo
 *     undo / redo (toolbar, Ctrl/Cmd+Z, Shift+Z / Ctrl+Y, gamepad LB / RB);
 *   - Test run plays the draft as a player river and comes back here, to the
 *     same level, history and camera;
 *   - Verify follows every edit (verify/), live water shows the selected reach
 *     (preview/, a chunk of its own), and Share, open only while the river as
 *     drawn is verified, makes a `#river=` link or a `.wsriver` (share/).
 *
 * The Workshop is drawn over the game (which idles in its menu state under
 * it), on its own Canvas with the game's renderer contract.
 */

import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Canvas } from '@react-three/fiber';
// The templates are the bundled rivers, and this chunk opens at any time (`?editor=1` at boot).
import '../maps/levelsSync';
import { EDITOR_ONLY, WorkshopOrbitControls } from './viewportPrimitives';
import { CameraMemory } from './CameraMemory';
import { DifficultyLegend } from './DifficultyLegend';
import { SegmentInspector } from './SegmentInspector';
import { BiomeSelector } from './BiomeSelector';
import { ErrorPanel } from './ErrorPanel';
import { PathVisualizer } from './PathVisualizer';
import type { EditorSegmentConfig } from './editorSegments';
import { levelToEditorSegments } from './editorSegments';
import { createGameRenderer } from '../rendering/createRenderer';
import {
  deriveEditorContextOptions,
  shadowModeToCanvasProp,
} from '../rendering/deriveRendererContextOptions';
import { validateEditorLevel } from './levelEditorValidator';
import type { LevelData } from '../systems/map/MapSystem.types';
import type { UserRiver } from '../systems/map/userRiverSession';
import { parseRiverText, rememberRiver, riverIdFromName } from '../systems/map/userRiverImport';
import { createUserRiver } from '../systems/map/userRiverSession';
import { parseAndValidateUserLevel } from '../systems/map/userLevelStore';
import { ShareDialog, type WorkshopModal } from './share/ShareDialog';
import { ThumbnailRig } from './share/ThumbnailRig';
import { saveWorkshopRiver, shareWorkshopRiver } from './share/shareWorkshopRiver';
import { selectSegments, useWorkshop, useWorkshopHistory, workshopStore } from './workshopStore';
import { useHistoryInput } from './useHistoryInput';
import { createBlankRiver, levelFromCampaignMap, listStartFromMaps } from './workshopTemplates';
import { RiverTimeline } from './timeline/RiverTimeline';
import { LaunchHourAxis } from './timeline/LaunchHourAxis';
import { setSegmentValue } from './schemaForm/segmentPatch';
import { greenVerify, useVerifyRiver } from './verify/useVerifyRiver';
import { VerifyRibbon } from './verify/VerifyRibbon';
import { VerifyStatus } from './verify/VerifyStatus';
import { registerEnglish } from '../i18n/i18n';
import { workshop } from '../i18n/en/lazy/workshop';
import { useT } from '../i18n/useT';
import { lazyComponent } from '../utils/lazyComponent';
import { PlacementBar, PlacementReadout } from './placement/PlacementBar';
import { onPlacementKeyDown, onPlacementKeyUp } from './placement/placementKeys';
import { gizmoBusy } from './placement/dragState';
import { PreviewBar } from './preview/PreviewBar';
import { usePreview } from './preview/previewStore';

registerEnglish(workshop);

/**
 * The 3D gizmo is its own chunk: three's TransformControls is ~20 kB minified and
 * only matters once a river is open, so the start-from screen never pays for it.
 */
const GizmoChunk = lazyComponent(() => import('./placement/PlacementGizmo'));

/** The live reach preview (#658 B): its session, water and flood line are a chunk of their own too. */
const PreviewChunk = lazyComponent(() => import('./preview/PreviewStage'));

/**
 * The editor Canvas honours the same renderer contract as the game Canvas
 * (#337): one derive function, one apply function, so a change to the contract
 * cannot silently skip the editor. It pins the `high` preset — an authoring
 * tool wants the default look, not whatever the player last chose for
 * performance — and allows software GL, because a slow editor beats an editor
 * that will not boot.
 */
const EDITOR_CONTEXT_OPTIONS = deriveEditorContextOptions();

export interface WorkshopProps {
  /** A river to open (a shared link's "Open in Workshop"); replaces the draft, undoably. */
  seed?: LevelData | null;
  onClose: () => void;
  /** Play the draft; the host brings the Workshop back when the run ends. */
  onTestRun: (river: UserRiver) => void;
}

const toolbarButtonStyle: React.CSSProperties = {
  padding: '6px 14px',
  background: '#1a1a1a',
  border: '1px solid #333',
  borderRadius: '4px',
  color: '#ccc',
  fontSize: '12px',
  cursor: 'pointer',
};

const disabledStyle: React.CSSProperties = { opacity: 0.4, cursor: 'not-allowed' };

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).replace(/^\[MAP_REGISTRY\]\s*/, '');
}

/** Field-level diff of an inspector edit: only what changed is written back. */
function changedFields(before: EditorSegmentConfig, after: EditorSegmentConfig): Partial<EditorSegmentConfig> {
  const out: Partial<EditorSegmentConfig> = {};
  for (const key of Object.keys(after) as Array<keyof EditorSegmentConfig>) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
      (out as Record<string, unknown>)[key] = after[key];
    }
  }
  return out;
}

function openFilePicker(onText: (text: string, name: string) => void) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.wsriver,.json,application/json';
  input.onchange = () => {
    const file = input.files?.[0];
    if (!file) return;
    file.text().then(
      (text) => onText(text, file.name),
      (err: unknown) => console.error('[Workshop] could not read file', err),
    );
  };
  input.click();
}

/** The draft as a playable river, or why it is not one. */
function readDraft(draft: LevelData): UserRiver {
  const id = riverIdFromName(draft.metadata?.name || 'river');
  return createUserRiver(id, parseAndValidateUserLevel(draft, id));
}

/** For Verify, which runs by itself: a draft that does not validate is not run, and the Validation panel says why. */
function verifiableDraft(draft: LevelData): UserRiver | null {
  if (validateEditorLevel(levelToEditorSegments(draft)).errors.length > 0) return null;
  try {
    return readDraft(draft);
  } catch {
    return null;
  }
}

function StartFrom({ onPick, onOpen, onClose, notice }: {
  onPick: (level: LevelData) => void;
  onOpen: () => void;
  onClose: () => void;
  notice: string | null;
}) {
  const maps = listStartFromMaps();
  return (
    <div className="workshop-start" role="dialog" aria-label="River Workshop — start from">
      <h2>River Workshop</h2>
      <p>Start a new river from a blank template or any campaign map, or open a .wsriver file.</p>
      <div className="workshop-start-grid">
        <button type="button" style={toolbarButtonStyle} onClick={() => onPick(createBlankRiver())}>
          Blank river
        </button>
        {maps.map((m) => (
          <button key={m.id} type="button" style={toolbarButtonStyle} onClick={() => onPick(levelFromCampaignMap(m.id))}>
            {m.label}
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', gap: '12px' }}>
        <button type="button" style={toolbarButtonStyle} onClick={onOpen}>Open file…</button>
        <button type="button" style={toolbarButtonStyle} onClick={onClose}>Back to menu</button>
      </div>
      {notice && <p className="workshop-notice" role="status">{notice}</p>}
    </div>
  );
}

export default function Workshop({ seed, onClose, onTestRun }: WorkshopProps) {
  const level = useWorkshop((s) => s.level);
  const segments = useWorkshop(selectSegments);
  const selectedSegmentIndex = useWorkshop((s) => s.selectedSegmentIndex);
  const viewportMode = useWorkshop((s) => s.viewportMode);
  const canUndo = useWorkshopHistory((h) => h.pastStates.length > 0);
  const canRedo = useWorkshopHistory((h) => h.futureStates.length > 0);
  const [showErrors, setShowErrors] = useState(true);
  const [modal, setModal] = useState<WorkshopModal | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const previewOn = usePreview((s) => s.enabled);
  const t = useT();

  useHistoryInput(true);
  useEffect(() => {
    if (level) GizmoChunk.preload();
  }, [level]);

  // A seed (shared link) opens once per seed object.
  const seeded = useRef<LevelData | null>(null);
  useEffect(() => {
    if (seed && seeded.current !== seed) {
      seeded.current = seed;
      workshopStore.getState().loadLevel(structuredClone(seed));
    }
  }, [seed]);

  const store = workshopStore.getState();
  const validationResult = validateEditorLevel(segments);
  const hasErrors = validationResult.errors.length > 0;
  const currentSegment = segments.find((s) => s.index === selectedSegmentIndex) ?? null;

  const handleSegmentChange = useCallback((updated: EditorSegmentConfig) => {
    const before = selectSegments(workshopStore.getState()).find((s) => s.index === updated.index);
    if (!before) return;
    const updates = changedFields(before, updated);
    const keys = Object.keys(updates).sort();
    if (keys.length === 0) return;
    workshopStore.getState().updateSegment(updated.index, updates, { coalesce: `seg:${updated.index}:${keys.join(',')}` });
  }, []);

  const handleFieldChange = useCallback((position: number, path: readonly string[], value: unknown) => {
    workshopStore
      .getState()
      .editLevel((l) => setSegmentValue(l, position, path, value), { coalesce: `field:${position}:${path.join('.')}` });
  }, []);

  const { state: verifyState, last: lastVerify, verify } = useVerifyRiver(level, verifiableDraft);
  const green = greenVerify(verifyState, level);

  const handleNavigateToField = useCallback((field: string) => {
    const match = field.match(/segments\[(\d+)\]/);
    if (match) workshopStore.getState().selectSegment(parseInt(match[1], 10));
  }, []);

  const handleOpenFile = useCallback(() => {
    openFilePicker((text, name) => {
      try {
        workshopStore.getState().loadLevel(parseRiverText(text, name).level);
        setNotice(null);
      } catch (err) {
        setNotice(errorText(err));
      }
    });
  }, []);

  const validDraft = useCallback((): UserRiver | null => {
    const draft = workshopStore.getState().level;
    if (!draft) return null;
    try {
      return readDraft(draft);
    } catch (err) {
      setNotice(errorText(err));
      return null;
    }
  }, []);

  const handleTestRun = useCallback(() => {
    const river = validDraft();
    if (!river) return;
    rememberRiver(river);
    setNotice(null);
    onTestRun(river);
  }, [onTestRun, validDraft]);

  const handleSave = useCallback(() => {
    const river = validDraft();
    if (!river) return;
    rememberRiver(river);
    setNotice(`Saved “${river.label}” to Your Rivers.`);
  }, [validDraft]);

  const handleShare = useCallback(() => {
    const river = validDraft();
    if (!river) return;
    shareWorkshopRiver(river, green).then(
      (shared) => {
        if (shared.kind === 'link') {
          setNotice(null);
          setModal({ kind: 'share', url: shared.url, timeSec: shared.timeSec, ...(shared.thumb ? { thumb: shared.thumb } : {}) });
        } else if (shared.kind === 'unverified') setNotice(t('workshop.share.locked'));
        else if (shared.outcome !== 'cancelled') setNotice(t('workshop.share.asFile'));
      },
      (err: unknown) => setNotice(errorText(err)),
    );
  }, [green, t, validDraft]);

  const handleSaveFile = useCallback(() => {
    const draft = workshopStore.getState().level;
    if (!draft) return;
    saveWorkshopRiver(draft, green).catch((err: unknown) => setNotice(errorText(err)));
  }, [green]);

  if (!level) {
    return (
      <div className="workshop-root">
        <StartFrom
          onPick={(l) => store.loadLevel(l)}
          onOpen={handleOpenFile}
          onClose={onClose}
          notice={notice}
        />
      </div>
    );
  }

  return (
    <div className="workshop-root" aria-label="River Workshop">
      {/* Toolbar */}
      <div className="workshop-toolbar" role="toolbar" aria-label="Workshop">
        <span className="workshop-title">RIVER WORKSHOP</span>
        <button type="button" style={toolbarButtonStyle} onClick={() => workshopStore.setState({ level: null })}>
          New
        </button>
        <button type="button" style={toolbarButtonStyle} onClick={handleOpenFile}>Open</button>
        <button type="button" style={toolbarButtonStyle} onClick={handleSave}>Save</button>
        <button type="button" style={toolbarButtonStyle} onClick={handleSaveFile}>Save file</button>
        <div className="workshop-toolbar-sep" />
        <button
          type="button"
          style={{ ...toolbarButtonStyle, ...(canUndo ? {} : disabledStyle) }}
          disabled={!canUndo}
          onClick={() => store.undo()}
          aria-label="Undo"
          title="Undo (Ctrl/Cmd+Z, gamepad LB)"
        >
          ↶ Undo
        </button>
        <button
          type="button"
          style={{ ...toolbarButtonStyle, ...(canRedo ? {} : disabledStyle) }}
          disabled={!canRedo}
          onClick={() => store.redo()}
          aria-label="Redo"
          title="Redo (Ctrl/Cmd+Shift+Z, gamepad RB)"
        >
          ↷ Redo
        </button>
        <div className="workshop-toolbar-sep" />
        <button
          type="button"
          onClick={handleTestRun}
          style={{
            ...toolbarButtonStyle,
            background: hasErrors ? '#333' : '#1a5a1a',
            borderColor: hasErrors ? '#444' : '#3a9a3a',
            ...(hasErrors ? disabledStyle : {}),
          }}
          disabled={hasErrors}
        >
          ▶ Test run
        </button>
        <button
          type="button"
          style={{ ...toolbarButtonStyle, ...(hasErrors || verifyState.status === 'running' ? disabledStyle : {}) }}
          disabled={hasErrors || verifyState.status === 'running'}
          onClick={() => verify(level)}
          title={t('workshop.verify.button')}
        >
          {verifyState.status === 'running' ? 'Verifying…' : '✓ Verify river'}
        </button>
        <button
          type="button"
          style={{ ...toolbarButtonStyle, ...(green ? {} : disabledStyle) }}
          disabled={!green}
          title={t(green ? 'workshop.share.ready' : 'workshop.share.locked')}
          onClick={handleShare}
        >
          Share
        </button>
        <button
          type="button"
          style={toolbarButtonStyle}
          onClick={() => setModal({ kind: 'export', json: JSON.stringify(level, null, 2) })}
        >
          Export JSON
        </button>
        <span className="workshop-toolbar-status" role="status">
          {notice ?? (hasErrors ? 'Fix errors before playing' : '')}
        </span>
        <button type="button" style={toolbarButtonStyle} onClick={onClose} aria-label="Close the Workshop">
          ✕ Close
        </button>
      </div>

      <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
        {/* Left: Segment Inspector. Pointer-up / blur ends the edit gesture (one undo step). */}
        <div
          style={{ display: 'flex' }}
          onPointerUp={() => store.endGesture()}
          onBlur={() => store.endGesture()}
        >
          <SegmentInspector
            level={level}
            segment={currentSegment}
            onChange={handleSegmentChange}
            onFieldChange={handleFieldChange}
            onSelectSegment={(i) => store.selectSegment(i)}
            errors={validationResult.errors}
          />
        </div>

        {/* Centre: 3D viewport */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          <div className="workshop-viewbar">
            {(['3d', 'top', 'side'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => store.setViewportMode(mode)}
                className={viewportMode === mode ? 'workshop-viewbar-btn is-active' : 'workshop-viewbar-btn'}
              >
                {mode}
              </button>
            ))}
            <span style={{ marginLeft: 'auto', fontSize: '11px', color: '#888' }}>
              {level.metadata?.name} • {segments.length} segments
            </span>
          </div>

          <PreviewBar />
          {/* The viewport is one focus stop: G / R / S, arrows and Delete act on the selected item (placementKeys.ts). */}
          <div
            className="workshop-viewport"
            role="group"
            aria-label={t('workshop.place.viewport')}
            tabIndex={0}
            onKeyDown={onPlacementKeyDown}
            onKeyUp={onPlacementKeyUp}
            onBlur={() => store.endGesture()}
            onPointerDown={(e) => e.currentTarget.focus({ preventScroll: true })}
          >
          <PlacementBar />
          <div className="workshop-canvas-wrap">
            <PlacementReadout />
            <DifficultyLegend />
            <Canvas
              camera={{ position: [50, 50, 50], fov: 50, up: [0, 1, 0], near: 0.5, far: 10000 }}
              dpr={[1, EDITOR_CONTEXT_OPTIONS.dprCeiling]}
              shadows={shadowModeToCanvasProp(EDITOR_CONTEXT_OPTIONS.shadowMode)}
              gl={async (props) =>
                createGameRenderer(props, {
                  preference: 'webgl',
                  contextOptions: EDITOR_CONTEXT_OPTIONS,
                  surface: 'tool',
                })
              }
            >
              <ambientLight intensity={0.5} />
              <directionalLight position={[10, 20, 10]} intensity={1} />
              <group userData={{ [EDITOR_ONLY]: true }}>
                {/* Plain line grids: the node renderer draws LineBasicMaterial, not drei's shader grid. */}
                <gridHelper args={[2000, 200, '#333', '#333']} position={[0, -5, 0]} />
                <gridHelper args={[2000, 40, '#444', '#444']} position={[0, -5, 0]} />
                <PathVisualizer
                  level={level}
                  segments={segments}
                  selectedSegment={selectedSegmentIndex}
                  onSelectSegment={(i) => {
                    // A drag's own pointer-up lands on these planes too: it is not a pick.
                    if (!gizmoBusy()) store.selectSegment(i);
                  }}
                />
                {lastVerify && <VerifyRibbon result={lastVerify.result} level={level} stale={lastVerify.level !== level} />}
                <Suspense fallback={null}>
                  <GizmoChunk.Component />
                </Suspense>
              </group>
              <ThumbnailRig />
              <Suspense fallback={null}>
                {previewOn && <PreviewChunk.Component />}
              </Suspense>
              <WorkshopOrbitControls
                enableRotate={viewportMode === '3d'}
                minDistance={10}
                maxDistance={4000}
              />
              <CameraMemory />
            </Canvas>
          </div>
          </div>

          <VerifyStatus state={verifyState} level={level} blocked={hasErrors} />
          <RiverTimeline
            level={level}
            selectedIndex={selectedSegmentIndex}
            verify={lastVerify && { result: lastVerify.result, stale: lastVerify.level !== level }}
          />
          <LaunchHourAxis level={level} />

          {showErrors && (
            <div className="workshop-errors">
              <div className="workshop-errors-head">
                <span style={{ fontSize: '12px', fontWeight: 600 }}>Validation</span>
                <button type="button" className="workshop-icon-btn" onClick={() => setShowErrors(false)} aria-label="Hide validation">
                  ×
                </button>
              </div>
              <ErrorPanel
                errors={validationResult.errors}
                warnings={validationResult.warnings}
                onNavigateToField={handleNavigateToField}
              />
            </div>
          )}
        </div>

        {/* Right: Biome Selector */}
        <BiomeSelector
          selectedBiome={level.world.biome.baseType}
          onSelect={(biome) => store.setWorldBiome(biome)}
          onApplyToAll={() => store.setWorldBiome(level.world.biome.baseType, { clearOverrides: true })}
          onApplyToSegment={() =>
            store.updateSegment(selectedSegmentIndex, { biomeOverride: level.world.biome.baseType })
          }
        />
      </div>

      {modal && (
        <ShareDialog modal={modal} onClose={() => setModal(null)} onCopied={(what) => setNotice(t(`workshop.share.copied.${what}`))} />
      )}
    </div>
  );
}
