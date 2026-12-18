import { serializedBytes } from '@/lib/byteSize';

export const STIMULUS_MILESTONE_KINDS = [
  'ready',
  'step',
  'action',
  'stuck',
  'completed',
  'custom',
] as const;

export type StimulusMilestoneKind = (typeof STIMULUS_MILESTONE_KINDS)[number];

export interface StimulusMilestoneEvent {
  atMs: number;
  kind: StimulusMilestoneKind;
  label: string;
  detail: string | null;
}

export const MAX_STIMULUS_EVENTS_PER_TURN = 50;
export const MAX_STIMULUS_LABEL_CHARS = 160;
export const MAX_STIMULUS_DETAIL_CHARS = 400;
export const MAX_STIMULUS_TURN_BYTES = 8_192;
export const STIMULUS_ID = /^[A-Za-z0-9_-]{1,200}$/;

const MAX_EXTERNAL_URL_CHARS = 4_096;
const BOOTSTRAP_ATTR = 'data-oi-stimulus-bootstrap';

const HEAD_OPEN_RE = /<head(?:\s[^>]*)?>/i;
const HTML_OPEN_RE = /<html(?:\s[^>]*)?>/i;
const DOCTYPE_RE = /^\s*<!doctype[^>]*>/i;

const BOOTSTRAP_SCRIPT_BODY = [
  '(function(){',
  'function installStorage(name){',
  'try{',
  'var nativeStore=window[name];',
  'if(nativeStore&&typeof nativeStore.getItem==="function"&&typeof nativeStore.setItem==="function"){',
  'var probe="__oi_storage_probe__";',
  'if(nativeStore.getItem(probe)===null){nativeStore.setItem(probe,"1");nativeStore.removeItem(probe);}',
  'return;',
  '}',
  '}catch(_err){}',
  'var data=Object.create(null);',
  'var mem={',
  'get length(){return Object.keys(data).length;},',
  'clear:function(){data=Object.create(null);},',
  'getItem:function(k){var s=String(k);return Object.prototype.hasOwnProperty.call(data,s)?data[s]:null;},',
  'key:function(i){var ks=Object.keys(data);var n=Number(i);var idx=Number.isFinite(n)?Math.trunc(n):0;return idx>=0&&idx<ks.length?ks[idx]:null;},',
  'removeItem:function(k){delete data[String(k)];},',
  'setItem:function(k,v){data[String(k)]=String(v);}',
  '};',
  'try{Object.defineProperty(window,name,{configurable:true,enumerable:true,get:function(){return mem;}});}catch(_err2){}',
  '}',
  'installStorage("localStorage");',
  'installStorage("sessionStorage");',
  'var host=window.openinterviewer&&typeof window.openinterviewer==="object"?window.openinterviewer:{};',
  'host.milestone=function(label,detail,kind){',
  'if(typeof label!=="string"||!label.trim())return;',
  'var payload={',
  'openinterviewer:"stimulus-event",',
  'kind:typeof kind==="string"&&kind.length>0?kind:"custom",',
  'label:label,',
  'detail:detail===undefined||detail===null?null:String(detail)',
  '};',
  'try{if(window.parent&&typeof window.parent.postMessage==="function"){window.parent.postMessage(payload,"*");}}catch(_err3){}',
  '};',
  'window.openinterviewer=host;',
  '})();',
].join('');

const BOOTSTRAP_TAG = `<script ${BOOTSTRAP_ATTR}>${BOOTSTRAP_SCRIPT_BODY}</script>`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStimulusMilestoneKind(value: unknown): value is StimulusMilestoneKind {
  return (
    typeof value === 'string' &&
    (STIMULUS_MILESTONE_KINDS as readonly string[]).includes(value)
  );
}

export function hasLoneSurrogate(value: string): boolean {
  return /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
    value
  );
}

function hasControlOrLoneSurrogate(value: string): boolean {
  return /[\u0000-\u001F\u007F]/.test(value) || hasLoneSurrogate(value);
}

function sliceUtf16Safe(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  let end = maxChars;
  if (end > 0) {
    const last = value.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  }
  return value.slice(0, end);
}

function normalizeInlineText(value: string, maxChars: number): string {
  const cleaned = value
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .trim();
  return sliceUtf16Safe(cleaned, maxChars).trimEnd();
}

/**
 * Validates and normalizes an untrusted wire array of stimulus milestone events
 * (enforcing count, character, control/surrogate, timestamp, and UTF-8 JSON byte bounds).
 */
export function validateStimulusMilestoneEvents(
  value: unknown
): StimulusMilestoneEvent[] | null {
  if (!Array.isArray(value) || value.length > MAX_STIMULUS_EVENTS_PER_TURN) {
    return null;
  }
  const events: StimulusMilestoneEvent[] = [];
  for (const item of value) {
    if (!isRecord(item)) return null;
    if (
      typeof item.atMs !== 'number' ||
      !Number.isFinite(item.atMs) ||
      item.atMs < 0 ||
      Math.trunc(item.atMs) > Number.MAX_SAFE_INTEGER
    ) {
      return null;
    }
    if (!isStimulusMilestoneKind(item.kind)) return null;
    if (
      typeof item.label !== 'string' ||
      item.label.trim().length === 0 ||
      item.label.length > MAX_STIMULUS_LABEL_CHARS ||
      hasControlOrLoneSurrogate(item.label)
    ) {
      return null;
    }
    let detail: string | null = null;
    if (item.detail !== null && item.detail !== undefined) {
      if (
        typeof item.detail !== 'string' ||
        item.detail.length > MAX_STIMULUS_DETAIL_CHARS ||
        hasControlOrLoneSurrogate(item.detail)
      ) {
        return null;
      }
      const trimmedDetail = item.detail.trim();
      detail = trimmedDetail.length > 0 ? trimmedDetail : null;
    }
    events.push({
      atMs: Math.trunc(item.atMs),
      kind: item.kind,
      label: item.label.trim(),
      detail,
    });
  }
  if (
    serializedBytes(events) > MAX_STIMULUS_TURN_BYTES ||
    serializedBytes(value) > MAX_STIMULUS_TURN_BYTES
  ) {
    return null;
  }
  return events;
}

/**
 * Validates an untrusted `window.postMessage` payload from a stimulus iframe
 * (`{ openinterviewer: 'stimulus-event', kind?, label, detail? }`).
 */
export function parseStimulusPostMessage(
  data: unknown,
  atMs: number
): StimulusMilestoneEvent | null {
  if (typeof atMs !== 'number' || !Number.isFinite(atMs) || atMs < 0) {
    return null;
  }
  if (!isRecord(data) || data.openinterviewer !== 'stimulus-event') {
    return null;
  }

  let kind: StimulusMilestoneKind = 'custom';
  if (data.kind !== undefined) {
    if (!isStimulusMilestoneKind(data.kind)) return null;
    kind = data.kind;
  }

  if (typeof data.label !== 'string') return null;
  const label = normalizeInlineText(data.label, MAX_STIMULUS_LABEL_CHARS);
  if (label.length === 0) return null;

  let detail: string | null = null;
  if (data.detail !== undefined && data.detail !== null) {
    if (typeof data.detail !== 'string') return null;
    const cleanedDetail = normalizeInlineText(data.detail, MAX_STIMULUS_DETAIL_CHARS);
    detail = cleanedDetail.length > 0 ? cleanedDetail : null;
  }

  return { atMs, kind, label, detail };
}

function trimEventsToBounds(
  candidates: readonly StimulusMilestoneEvent[]
): StimulusMilestoneEvent[] {
  let start = Math.max(0, candidates.length - MAX_STIMULUS_EVENTS_PER_TURN);
  let sliced = candidates.slice(start);
  while (sliced.length > 0 && serializedBytes(sliced) > MAX_STIMULUS_TURN_BYTES) {
    start += 1;
    sliced = candidates.slice(start);
  }
  return sliced;
}

/**
 * Appends a milestone event while enforcing both `MAX_STIMULUS_EVENTS_PER_TURN`
 * and `MAX_STIMULUS_TURN_BYTES` (UTF-8 JSON bytes), dropping oldest events first
 * so the latest interactions before the participant's answer are kept.
 */
export function appendBoundedStimulusEvent(
  events: readonly StimulusMilestoneEvent[],
  next: StimulusMilestoneEvent
): StimulusMilestoneEvent[] {
  if (serializedBytes([next]) > MAX_STIMULUS_TURN_BYTES) {
    return trimEventsToBounds(events);
  }
  return trimEventsToBounds([...events, next]);
}

/**
 * Checks that an external stimulus URL uses `https:`, carries no credentials,
 * names a valid host, and does not frame the OpenInterviewer installation's
 * own origin when `appOrigin` is supplied.
 */
export function isSafeExternalStimulusUrl(
  rawUrl: string,
  appOrigin?: string
): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_EXTERNAL_URL_CHARS ||
    /[\u0000-\u0020\u007F]/.test(trimmed)
  ) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') return false;
  if (parsed.username !== '' || parsed.password !== '') return false;

  const host = parsed.hostname;
  if (
    host.length === 0 ||
    host.startsWith('.') ||
    host.endsWith('.') ||
    host.includes('..') ||
    parsed.origin === 'null'
  ) {
    return false;
  }

  if (appOrigin !== undefined) {
    let parsedApp: URL;
    try {
      parsedApp = new URL(appOrigin);
    } catch {
      return false;
    }
    if (parsedApp.origin === 'null' || parsed.origin === parsedApp.origin) {
      return false;
    }
  }

  return true;
}

/**
 * Injects an inline bootstrap script at the top of `<head>` (or the document
 * root) that polyfills `localStorage` and `sessionStorage` when a `null`-origin
 * sandboxed `srcdoc` iframe throws `SecurityError`, and exposes
 * `window.openinterviewer.milestone(label, detail, kind)`.
 */
export function injectStimulusBootstrap(html: string): string {
  if (html.includes(BOOTSTRAP_ATTR)) return html;

  if (HEAD_OPEN_RE.test(html)) {
    return html.replace(HEAD_OPEN_RE, (match) => `${match}${BOOTSTRAP_TAG}`);
  }
  if (HTML_OPEN_RE.test(html)) {
    return html.replace(
      HTML_OPEN_RE,
      (match) => `${match}<head>${BOOTSTRAP_TAG}</head>`
    );
  }
  if (DOCTYPE_RE.test(html)) {
    return html.replace(DOCTYPE_RE, (match) => `${match}${BOOTSTRAP_TAG}`);
  }
  return `${BOOTSTRAP_TAG}${html}`;
}

/**
 * Renders observed stimulus milestone events as plain-fact lines for the
 * interviewer prompt, or returns `''` when no milestones were recorded.
 */
export function formatStimulusObservations(
  events: readonly StimulusMilestoneEvent[]
): string {
  if (events.length === 0) return '';

  const lines: string[] = [];

  for (const event of events) {
    if (!isStimulusMilestoneKind(event.kind) || typeof event.label !== 'string') {
      continue;
    }
    const label = normalizeInlineText(event.label, MAX_STIMULUS_LABEL_CHARS);
    if (label.length === 0) continue;

    const detail =
      typeof event.detail === 'string'
        ? normalizeInlineText(event.detail, MAX_STIMULUS_DETAIL_CHARS)
        : '';
    lines.push(`- (${event.kind}) ${label}${detail ? `: ${detail}` : ''}`);
  }

  if (lines.length === 0) return '';
  return ['STIMULUS OBSERVATIONS', ...lines].join('\n');
}
