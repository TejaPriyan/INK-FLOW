/**
 * Mode registry. Every mode follows the same contract:
 *
 *   id, label, short, icon, tagline, busyTitle
 *   available            false = tab is shown but not selectable yet
 *   controls[]           descriptors rendered by ui/sidebar.js (see ui/controls.js)
 *   presets[]            { id, label, values } quick-start parameter bundles
 *   analyze(image, params, ctx, prev?)  heavy, cancellable, cached by the app (optional)
 *   build(analysis, params, { image })  -> Drawing (see engine/drawOps.js)
 */
import { sketchMode } from './sketch.js';
import { portraitMode } from './portrait.js';
import { painterMode } from './painter.js';
import { onelineMode } from './oneline.js';
import { stringMode } from './string.js';
import { whiteboardMode } from './whiteboard.js';

export const MODES = [
  { ...sketchMode, ink: 'sketch' },
  { ...portraitMode, ink: 'portrait' },
  { ...painterMode, ink: 'painter' },
  { ...onelineMode, ink: 'oneline' },
  { ...stringMode, ink: 'string' },
  { ...whiteboardMode, ink: 'whiteboard' },
];

export const getMode = (id) => MODES.find((m) => m.id === id) || MODES[0];

/**
 * Named cache key for a mode's analysis: changes only when analyze() must re-run.
 * Uses `id=value` pairs so parameter declaration order can never silently collide.
 */
export function analysisKey(mode, image, params) {
  const ids = mode.cacheKeys || mode.controls.filter((c) => c.heavy).map((c) => c.id);
  return `${image.id}|${mode.analysisId || mode.id}|${ids.map((id) => `${id}=${params[id]}`).join(',')}`;
}
