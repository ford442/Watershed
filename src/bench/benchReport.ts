/**
 * benchReport.ts — a finished benchmark as plain text for an issue (#683 A).
 *
 * English whatever the player's language, since it is pasted to be read by someone else. Of the
 * machine it names the graphics adapter and nothing more: no user agent, no OS, no screen beyond
 * the size of the picture that was drawn.
 */
import { RENDER_SCALE_MIN } from '../rendering/renderScale';
import type { BenchPoseId } from './benchPlan';
import type { BenchCell, Recommendation, Spread } from './benchStats';

export interface BenchReport {
  version: number;
  /** Build identity (short SHA and stamps). */
  build: string;
  /** What the renderer runs on, e.g. "WebGPU". */
  backend: string;
  /** The graphics adapter, as the browser describes it. */
  adapter: string;
  /** A GPU timer resolved at least one frame. */
  gpuTimed: boolean;
  /** `?bench=quick`: too few frames to mean anything. */
  quick: boolean;
  cells: readonly BenchCell[];
  recommendation: Recommendation;
}

const POSE_NAMES: Record<BenchPoseId, string> = {
  waterfall: 'Waterfall',
  storm: 'Storm rain',
  slot: 'Slot canyon',
  delta: 'Delta water',
};

const PRESET_NAMES = { low: 'Low', med: 'Medium', medium: 'Medium', high: 'High', ultra: 'Ultra' } as const;

const ms = (s: Spread | null): string => (s ? `${s.p50.toFixed(1)} / ${s.p95.toFixed(1)}` : 'n/a');
const fps = (frameMs: number): string => (frameMs > 0 ? (1000 / frameMs).toFixed(0) : '0');
export const scaleText = (held: number | null): string => (held === null ? `<${RENDER_SCALE_MIN.toFixed(1)}` : held.toFixed(1));

const COLUMNS = ['Pose', 'Preset', 'FPS', '1% low', 'Frame ms', 'GPU ms', 'CPU ms', 'Scale held', 'AA', 'Size'] as const;

function row(cell: BenchCell): string[] {
  return [
    POSE_NAMES[cell.pose],
    PRESET_NAMES[cell.preset],
    fps(cell.frame.p50),
    cell.low1Fps.toFixed(0),
    ms(cell.frame),
    ms(cell.gpu),
    ms(cell.cpu),
    scaleText(cell.heldScale),
    cell.aa,
    `${cell.width}x${cell.height}`,
  ];
}

const VERDICTS: Record<Recommendation['verdict'], string> = {
  holds: '',
  strained: ' (at a reduced resolution)',
  slow: ' (below 60 FPS even so)',
};

/** The report as text, its table aligned for a fixed-width font. */
export function reportText(report: BenchReport): string {
  const rows = [[...COLUMNS], ...report.cells.map(row)];
  const widths = COLUMNS.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
  const table = rows.map((r) => r.map((text, i) => text.padEnd(widths[i] ?? 0)).join('  ').trimEnd());
  return [
    `Watershed benchmark v${report.version}${report.quick ? ' (quick: numbers mean nothing)' : ''}`,
    `Build:       ${report.build}`,
    `Backend:     ${report.backend}`,
    `Adapter:     ${report.adapter}`,
    `GPU timer:   ${report.gpuTimed ? 'yes' : 'no'}`,
    `Recommended: ${PRESET_NAMES[report.recommendation.preset]}${VERDICTS[report.recommendation.verdict]}`,
    '',
    ...table,
    '',
    'Times are p50 / p95 at render scale 1.0. Frame ms is never under the display interval; compare GPU ms.',
    'Scale held: where the render-scale valve comes to rest. A preset with no row was skipped as too slow.',
  ].join('\n');
}
