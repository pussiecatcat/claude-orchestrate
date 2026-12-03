import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SKILL_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
// Read lazily so tests (and child processes) can point these at temp dirs via env.
export const orchHome = () => process.env.ORCH_HOME ?? join(homedir(), '.claude', 'orchestrator');
export const vendorDir = () => process.env.ORCH_VENDOR_DIR ?? join(orchHome(), 'vendor', 'delegate-skills');

export const TYPES = ['read-visual', 'read-text', 'write', 'code', 'review', 'plan', 'copy', 'browse'];
export const LEVELS = ['easy', 'medium', 'hard'];

export function loadRouting(file = process.env.ORCH_ROUTING ?? join(SKILL_DIR, 'config', 'routing.json')) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

// model_overrides: { <type>: { <executor>: { <level>: { model?, effort? } } } } replaces the
// executor's per-level setting for that task type only.
export function execSpec(routing, executor, level, type) {
  const e = routing.executors[executor];
  if (!e) throw new Error(`unknown executor: ${executor}`);
  const lv = routing.model_overrides?.[type]?.[executor]?.[level] ?? e.levels?.[level] ?? {};
  const spec = { executor, relay: e.relay, paid: !!e.paid, vision: !!e.vision };
  if (lv.model) spec.model = lv.model;
  if (lv.effort) spec.effort = lv.effort;
  if (e.bin_dir) spec.binDir = e.bin_dir;
  return spec;
}

export function resolveChain(routing, type, level, { exclude = [], needsVision = false } = {}) {
  const route = routing.routes[type];
  if (!route) throw new Error(`unknown type: ${type}`);
  if (!LEVELS.includes(level)) throw new Error(`unknown level: ${level}`);
  const order = route[level] ?? route['*'] ?? [];
  const vision = needsVision || (routing.vision_types ?? []).includes(type);
  return order
    .filter((name) => !exclude.includes(name))
    .map((name) => execSpec(routing, name, level, type))
    .filter((s) => !vision || s.vision);
}
