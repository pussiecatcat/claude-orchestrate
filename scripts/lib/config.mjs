import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SKILL_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const orchHome = () => process.env.ORCH_HOME ?? join(homedir(), '.claude', 'orchestrator');
export const vendorDir = () => process.env.ORCH_VENDOR_DIR ?? join(orchHome(), 'vendor', 'delegate-skills');
export const TYPES = ['read-visual', 'read-text', 'write', 'code', 'review', 'plan', 'copy', 'browse'];
export const LEVELS = ['easy', 'medium', 'hard'];
export const DURATION = /^(?=\d)(\d+h)?(\d+m)?(\d+s)?$/;
export const durationSeconds = (s) => [...s.matchAll(/(\d+)([hms])/g)].reduce((n, m) => n + Number(m[1]) * ({ h: 3600, m: 60, s: 1 })[m[2]], 0);
const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

export function deepMerge(base, override) {
  if (!object(base) || !object(override)) return structuredClone(override);
  const out = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error(`非法配置键 ${key}`);
    out[key] = object(value) && object(base[key]) ? deepMerge(base[key], value) : structuredClone(value);
  }
  return out;
}

export function validateRouting(r) {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  check(object(r) && r.version === 1, 'version 必须为 1');
  check(object(r.executors) && Object.keys(r.executors).length > 0, 'executors 必须为非空对象');
  const knownType = (t) => check(TYPES.includes(t), `未知任务类型 ${t}`);
  const knownExecutor = (e) => check(Object.hasOwn(r.executors, e), `未知执行者 ${e}`);
  const levels = (entries, path) => {
    check(object(entries), `${path} 必须为对象`);
    for (const [level, spec] of Object.entries(entries)) {
      check(LEVELS.includes(level), `${path} 未知 level ${level}`);
      check(object(spec), `${path}.${level} 必须为对象`);
      for (const k of ['model', 'effort']) if (k in spec) check(typeof spec[k] === 'string' && spec[k].length > 0, `${path}.${level}.${k} 必须为非空字符串`);
    }
  };
  for (const [name, e] of Object.entries(r.executors)) {
    check(object(e) && ['codex', 'agy', 'claude'].includes(e.relay), `executors.${name}.relay 只能是 codex/agy/claude`);
    levels(e.levels, `executors.${name}.levels`);
  }
  check(object(r.routes), 'routes 必须为对象');
  for (const type of TYPES) check(object(r.routes[type]), `缺少 routes.${type}`);
  for (const [type, routes] of Object.entries(r.routes)) {
    knownType(type);
    check(object(routes), `routes.${type} 必须为对象`);
    for (const [level, names] of Object.entries(routes)) {
      check(level === '*' || LEVELS.includes(level), `routes.${type} 未知 level ${level}`);
      check(Array.isArray(names), `routes.${type}.${level} 必须为数组`);
      names.forEach(knownExecutor);
    }
  }
  for (const key of ['read_only_types', 'vision_types', 'network_types']) {
    check(key === 'network_types' && r[key] === undefined || Array.isArray(r[key]), `${key} 必须为数组`);
    (r[key] ?? []).forEach(knownType);
  }
  for (const [type, executors] of Object.entries(r.model_overrides ?? {})) {
    knownType(type);
    check(object(executors), `model_overrides.${type} 必须为对象`);
    for (const [name, entries] of Object.entries(executors)) {
      knownExecutor(name);
      levels(entries, `model_overrides.${type}.${name}`);
    }
  }
  for (const [key, value] of Object.entries(r)) {
    if (key.endsWith('_timeout')) check(typeof value === 'string' && DURATION.test(value), `${key} 时长格式错误`);
  }
  for (const key of ['default_timeout', 'agy_stall_timeout']) check(typeof r[key] === 'string' && DURATION.test(r[key]), `${key} 时长格式错误`);
  const positive = (key, { integer = false, optional = false } = {}) => {
    const v = r[key];
    if (optional && v === undefined) return;
    check(typeof v === 'number' && Number.isFinite(v) && v > 0 && (!integer || Number.isInteger(v)), `${key} 必须为正${integer ? '整' : ''}数`);
  };
  positive('summary_max_chars', { integer: true });
  positive('default_retry_minutes');
  positive('staging_max_mb', { optional: true });
  check(typeof r.deepseek_daily_budget_cny === 'number' && Number.isFinite(r.deepseek_daily_budget_cny) && r.deepseek_daily_budget_cny > 0, 'deepseek_daily_budget_cny 必须为正数');
  check(object(r.quota_patterns), 'quota_patterns 必须为对象');
  for (const [relay, p] of Object.entries(r.quota_patterns)) {
    check(['codex', 'agy', 'claude'].includes(relay), `quota_patterns 未知 relay ${relay}`);
    check(object(p) && Array.isArray(p.match) && p.match.every((x) => typeof x === 'string'), `quota_patterns.${relay}.match 必须为字符串数组`);
    if (p.reset != null) {
      check(typeof p.reset === 'string', `quota_patterns.${relay}.reset 必须为正则字符串`);
      let re;
      try { re = new RegExp(`${p.reset}|`, 'i'); } catch (err) { throw new Error(`quota_patterns.${relay}.reset 正则错误：${err.message}`); }
      // The reset time is read from the first capture group, so the pattern must have one.
      check(re.exec('').length > 1, `quota_patterns.${relay}.reset 必须有一个捕获组，框住恢复时间`);
    }
  }
  return r;
}

export function loadRouting(file = process.env.ORCH_ROUTING ?? join(SKILL_DIR, 'config', 'routing.json')) {
  const local = process.env.ORCH_ROUTING_LOCAL ?? join(orchHome(), 'routing.local.json');
  let r;
  try { r = JSON.parse(readFileSync(file, 'utf8')); } catch (err) { throw new Error(`配置 ${file}：${err.message}`); }
  try {
    let content;
    try { content = readFileSync(local, 'utf8'); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    if (content !== undefined) {
      const override = JSON.parse(content);
      if (!object(override)) throw new Error('覆盖配置必须为对象');
      r = deepMerge(r, override);
    }
    return validateRouting(r);
  } catch (err) { throw new Error(`配置 ${file}（个人覆盖 ${local}）：${err.message}`); }
}

export function execSpec(routing, executor, level, type) {
  const e = routing.executors[executor];
  if (!e) throw new Error(`unknown executor: ${executor}`);
  const lv = { ...e.levels?.[level], ...routing.model_overrides?.[type]?.[executor]?.[level] };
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
  const vision = needsVision || (routing.vision_types ?? []).includes(type);
  return (route[level] ?? route['*'] ?? [])
    .filter((name) => !exclude.includes(name))
    .map((name) => execSpec(routing, name, level, type))
    .filter((s) => !vision || s.vision);
}
