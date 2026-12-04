// Decide whether a failed relay run means "this executor's quota is used up" (fall back)
// or a real failure (stop and let Claude look). Only error channels are searched, never the
// executor's own answer, so a report that quotes an error message is not misread.

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// Dated form, e.g. "try again at Dec 5th, 2026 3:04 PM" (resets on another day, such as weekly limits).
function parseDatedReset(text) {
  const m = /try again at ([A-Za-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4}),? (\d{1,2}):(\d{2})\s?([AP]M)/i.exec(text ?? '');
  if (!m) return null;
  const month = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
  if (month === -1) return null;
  let h = Number(m[4]) % 12;
  if (m[6].toUpperCase() === 'PM') h += 12;
  return new Date(Number(m[3]), month, Number(m[2]), h, Number(m[5]), 0, 0);
}

export function parseResetTime(text, now, pattern = 'try again at (\\d{1,2}:\\d{2}\\s?[AP]M)') {
  const dated = parseDatedReset(text);
  if (dated) return dated;
  if (!pattern || !text) return null;
  const m = new RegExp(pattern, 'i').exec(text);
  if (!m || typeof m[1] !== 'string') return null;
  const t = /^(\d{1,2}):(\d{2})\s?([AP]M)$/i.exec(m[1].trim());
  if (!t) return null;
  let h = Number(t[1]) % 12;
  if (t[3].toUpperCase() === 'PM') h += 12;
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, Number(t[2]), 0, 0);
  if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
  return d;
}

function errorLines(eventsText, isError) {
  const out = [];
  for (const line of (eventsText || '').split('\n')) {
    if (!line.trim()) continue;
    try {
      const ev = JSON.parse(line);
      if (isError(ev)) out.push(line);
    } catch { /* not JSON: ignore */ }
  }
  return out.join('\n');
}

function errorChannelText(relayKind, a) {
  const events = relayKind === 'codex'
    ? errorLines(a.eventsText, (ev) => ev.type === 'error' || ev.type === 'turn.failed')
    : errorLines(a.eventsText, (ev) => String(ev.type ?? '').includes('error') || ev.is_error === true);
  return [events, a.stderrText ?? '', a.errorText ?? ''].join('\n');
}

export function classifyFailure(relayKind, artifacts, patterns, now, defaultRetryMinutes = 60) {
  const a = artifacts;
  if (a.status === 'completed') return { kind: 'ok', resetAt: null, reason: 'completed' };
  if (String(a.status).endsWith('_unavailable')) return { kind: 'unavailable', resetAt: null, reason: a.status };
  // agy only prints its answer on exit, so an empty finalMessage says nothing. A stall counts as a
  // quota/eligibility problem only when agy.log shows it never made a model request.
  if (relayKind === 'agy' && a.status === 'stalled' && a.modelCalls === 0) {
    return { kind: 'quota', resetAt: new Date(now.getTime() + defaultRetryMinutes * 60e3), reason: 'stall-no-model-call' };
  }
  const p = patterns?.[relayKind];
  const text = errorChannelText(relayKind, a);
  const hit = p?.match?.find((needle) => text.toLowerCase().includes(needle.toLowerCase()));
  if (hit) {
    const resetAt = parseResetTime(text, now, p.reset) ?? new Date(now.getTime() + defaultRetryMinutes * 60e3);
    return { kind: 'quota', resetAt, reason: `matched "${hit}"` };
  }
  return { kind: 'other', resetAt: null, reason: a.status ?? 'unknown' };
}
