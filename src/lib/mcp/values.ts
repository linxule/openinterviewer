import { LIMITS, safeKey, SandboxLimitError, SandboxStop } from './limits';

export type Fields = Record<string, unknown>;
export const record = (): Fields => Object.create(null) as Fields;
export function isRecord(value: unknown): value is Fields {
  return value !== null && typeof value === 'object' && [null, Object.prototype].includes(Object.getPrototypeOf(value));
}
export class Callable {
  readonly fields = record();
  constructor(readonly run: (args: unknown[], depth: number) => unknown, readonly constructible = false) {}
}
// The native promise itself never enters the guest object graph.
export class Task {
  constructor(readonly promise: Promise<unknown>) {}
}
export async function settle(value: unknown): Promise<unknown> {
  const seen = new Set<Task>();
  while (value instanceof Task) {
    if (seen.has(value)) throw new TypeError('Circular promise');
    seen.add(value);
    value = await value.promise;
  }
  return value;
}
export class Thrown {
  constructor(readonly value: unknown) {}
}
export function caughtValue(error: unknown) {
  return error instanceof Thrown ? error.value : { name: 'Error', message: error instanceof Error ? error.message : 'Operation failed' };
}

export const MAX_WORK_BYTES = 32 * LIMITS.maxResultBytes;
const encoder = new TextEncoder();
export const bytes = (s: string) => encoder.encode(s).length;
export class Meter {
  readonly start = Date.now();
  readonly deadlineAt: number;
  steps = 0;
  oiCalls = 0;
  paidCalls = 0;
  private allocated = 0;
  private stopped?: SandboxStop;
  private pending = new Set<Promise<void>>();
  constructor(deadlineAt?: number) {
    this.deadlineAt = Math.min(this.start + LIMITS.maxWallMs, deadlineAt ?? Infinity);
  }
  task(work: () => Promise<unknown>) {
    this.tick();
    const promise = work();
    const done = promise.then(() => {}, error => {
      if (error instanceof SandboxStop) this.stopped = error;
    }).finally(() => { this.pending.delete(done); });
    this.pending.add(done);
    return new Task(promise);
  }
  async drain() {
    while (this.pending.size) { this.tick(); await Promise.all(this.pending); }
  }
  close() { this.stopped ??= new SandboxStop('Execution ended'); }
  stop(error: SandboxStop): never { this.stopped = error; throw error; }
  tick(n = 1) {
    if (this.stopped) throw this.stopped;
    if (Date.now() >= this.deadlineAt) this.stop(new SandboxLimitError('maxWallMs exceeded'));
    this.steps += n;
    if (this.steps > LIMITS.maxSteps) this.stop(new SandboxLimitError('maxSteps exceeded'));
  }
  allocate(n: number) {
    if (!Number.isSafeInteger(n) || n < 0) this.stop(new SandboxLimitError('Invalid allocation size'));
    this.allocated += n;
    if (!Number.isSafeInteger(this.allocated) || this.allocated > MAX_WORK_BYTES) this.stop(new SandboxLimitError('Working memory limit exceeded'));
  }
  size(n: number) {
    if (!Number.isSafeInteger(n) || n > MAX_WORK_BYTES) this.stop(new SandboxLimitError('Working value too large'));
  }
}
export function primitive(v: unknown): string | number | boolean | null | undefined {
  if (v == null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  throw new TypeError('Expected a primitive value');
}
/** No guest write can mutate an argument, a store reply or an isolate-wide
 * status constant. Only data crosses this boundary, never host callables. */
export function copyData(value: unknown, m: Meter, depth = 0): unknown {
  if (depth > 256) m.stop(new SandboxLimitError('Data nesting limit exceeded'));
  if (value === null || typeof value !== 'object') {
    const scalar = primitive(value);
    if (typeof scalar === 'string') m.allocate(scalar.length);
    return scalar;
  }
  if (Array.isArray(value)) {
    m.allocate(value.length * 8);
    const out: unknown[] = [];
    for (const item of value) {
      m.tick();
      out.push(copyData(item, m, depth + 1));
    }
    return out;
  }
  if (!isRecord(value)) throw new TypeError('Expected JSON data');
  const result = record();
  for (const [k, child] of Object.entries(value)) {
    m.tick();
    m.allocate(k.length + 16);
    result[k] = copyData(child, m, depth + 1);
  }
  return result;
}
export function keyOf(v: unknown) { return safeKey(String(primitive(v))); }
export function elements(v: unknown, m: Meter): unknown[] {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string' || v instanceof Set || v instanceof Map) {
    m.allocate((typeof v === 'string' ? v.length : v.size) * 16);
    return Array.from(v as Iterable<unknown>);
  }
  throw new TypeError('Expected an iterable');
}
export async function invoke(fn: unknown, args: unknown[], depth: number, m: Meter) {
  m.tick();
  if (depth > LIMITS.maxCallDepth) m.stop(new SandboxLimitError('maxCallDepth exceeded'));
  if (!(fn instanceof Callable)) throw new TypeError('Not callable');
  return fn.run(args, depth);
}

/** Serializes incrementally: repeated references cannot expand into an unbounded native stringify. */
export function json(value: unknown, limit: number, m: Meter, label: string, indent = 0): string | undefined {
  const active = new Set<object>();
  const chunks: string[] = [];
  let length = 0;
  function emit(s: string) {
    length += bytes(s);
    if (length > limit) m.stop(new SandboxLimitError(`${label} exceeded`));
    if (chunks.length && chunks[chunks.length - 1].length + s.length <= 2048) chunks[chunks.length - 1] += s;
    else chunks.push(s);
  }
  function line(level: number) { if (indent) emit('\n' + ' '.repeat(level * indent)); }
  function omitted(v: unknown) { return v === undefined || v instanceof Callable; }
  function write(v: unknown, level: number) {
    if (level > 256) m.stop(new SandboxLimitError('Data nesting limit exceeded'));
    if (typeof v === 'string' && v.length > limit - length) m.stop(new SandboxLimitError(`${label} exceeded`));
    if (v === null || typeof v !== 'object') { emit(JSON.stringify(v) ?? 'null'); return; }
    if (v instanceof Task) throw new TypeError('Await the promise before returning JSON');
    if (v instanceof Date) { emit(JSON.stringify(v.toJSON())); return; }
    if (active.has(v)) throw new TypeError('Circular JSON value');
    active.add(v);
    if (Array.isArray(v)) {
      emit('[');
      for (let i = 0; i < v.length; i++) {
        if (i) emit(','); line(level + 1);
        write(omitted(v[i]) ? null : v[i], level + 1);
      }
      if (v.length) line(level);
      emit(']');
    } else {
      emit('{');
      let first = true;
      if (isRecord(v)) for (const [k, child] of Object.entries(v)) {
        if (omitted(child)) continue;
        safeKey(k);
        if (!first) emit(',');
        first = false; line(level + 1);
        emit(JSON.stringify(k)); emit(indent ? ': ' : ':'); write(child, level + 1);
      }
      if (!first) line(level);
      emit('}');
    }
    active.delete(v);
  }
  if (omitted(value)) return undefined;
  write(value, 0);
  m.allocate(length);
  return chunks.join('');
}

// Patterns go to the native engine only after checking a conservative upper
// bound on its search space. No backreferences, lookaround or repeated groups.
export class Pattern {
  readonly re: RegExp;
  private readonly repeats: number;
  private readonly width: number;
  constructor(source: string, flags: string) {
    if (source.length > 256 || !/^[gimsuy]*$/.test(flags)) throw new TypeError('Unsupported regular expression or flags');
    if (/\\[1-9k]|\(\?(?!:)/.test(source)) throw new TypeError('Backreferences and lookaround are not supported');
    let structural = source.replace(/\\.|\[(?:\\.|[^\]\\])*\]/g, 'x').replaceAll('(?:', '(');
    if (/\)[?*+{]/.test(structural)) throw new TypeError('Repeated groups are not supported');
    structural = structural.replace(/\{(\d+)\}/g, (_match, count: string) => {
      if (Number(count) > 128) throw new TypeError('Fixed regex repeats are limited to 128');
      return 'x'.repeat(Number(count));
    });
    if (structural.includes('{')) throw new TypeError('Only fixed counted repeats are supported');
    let depth = 0;
    for (const c of structural) {
      if (c === '(') depth++;
      if (c === ')') depth--;
      if (c === '|' && depth) throw new TypeError('Alternation inside a group is not supported');
    }
    this.repeats = (structural.match(/[*+?]/g) ?? []).length;
    this.width = Math.max(1, structural.length);
    this.re = new RegExp(source, flags);
  }
  bounded(s: string, m: Meter) {
    const work = (s.length + 1) ** (1 + this.repeats) * this.width;
    m.tick(Math.ceil(work / 32));
    return this.re;
  }
}
