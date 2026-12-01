import { LIMITS, safeKey, SandboxLimitError, SandboxStop } from './limits';
import { bytes, Callable, caughtValue, elements, type Fields, invoke, isRecord, json, keyOf, MAX_WORK_BYTES, Meter, Pattern, primitive, record, settle, Thrown } from './values';

const number = (v: unknown) => Number(primitive(v));
const string = (v: unknown) => String(primitive(v));
const fn = (run: Callable['run']) => new Callable(run);
const obj = (entries: Fields) => Object.assign(record(), entries);
const indexKey = /^(0|[1-9]\d*)$/;
function entries(v: unknown): [string, unknown][] {
  if (!isRecord(v) && !Array.isArray(v) && typeof v !== 'string') throw new TypeError('Expected an object');
  const result = Object.entries(v);
  for (const [k] of result) safeKey(k);
  return result;
}

export class Intrinsics {
  readonly logs: string[] = [];
  private logBytes = 2; // JSON array brackets
  constructor(readonly m: Meter) {}

  async arrayMethod(a: unknown[], key: string, args: unknown[], depth: number): Promise<unknown> {
    const [arg, second] = args;
    const m = this.m;
    const length = a.length;
    m.tick(['includes', 'indexOf', 'slice', 'reverse', 'shift', 'unshift', 'join'].includes(key) ? 1 + Math.ceil(length / 64) : 1);
    switch (key) {
      case 'at': return a.at(number(arg));
      case 'includes': return a.includes(arg, number(second));
      case 'indexOf': return a.indexOf(arg, number(second));
      case 'slice': m.allocate(length * 8); return a.slice(number(arg), second === undefined ? undefined : number(second));
      case 'reverse': return a.reverse();
      case 'pop': return a.pop();
      case 'shift': return a.shift();
      case 'push': case 'unshift':
        m.allocate(args.length * 8);
        return a[key](...args);
      case 'join': {
        const separator = arg === undefined ? ',' : string(arg);
        const parts = a.map(item => item == null ? '' : string(item));
        m.allocate(parts.reduce((n, p) => n + p.length, 0) + Math.max(0, length - 1) * separator.length);
        return parts.join(separator);
      }
      case 'concat': {
        const size = args.reduce<number>((n, x) => n + (Array.isArray(x) ? x.length : 1), length);
        m.allocate(size * 8); return a.concat(...args);
      }
      case 'sort': {
        // Stable mergesort; a guest comparator runs through the same depth and step meter.
        m.allocate(length * 16);
        let from = a.slice(), to = new Array<unknown>(length);
        for (let width = 1; width < length; width *= 2) {
          for (let start = 0; start < length; start += 2 * width) {
            const middle = Math.min(start + width, length), end = Math.min(start + 2 * width, length);
            let l = start, r = middle;
            for (let i = start; i < end; i++) {
              m.tick();
              const left = r >= end || (l < middle && (arg === undefined ? string(from[l]) <= string(from[r])
                : number(await invoke(arg, [from[l], from[r]], depth + 1, m)) <= 0));
              to[i] = left ? from[l++] : from[r++];
            }
          }
          [from, to] = [to, from];
        }
        for (let i = 0; i < length; i++) a[i] = from[i];
        return a;
      }
    }
    if (key === 'reduce' && !length && args.length < 2) throw new TypeError('Reduce of empty array without an initial value');
    const result: unknown[] = [];
    let acc = args.length >= 2 ? second : a[0];
    for (let i = key === 'reduce' && args.length < 2 ? 1 : 0; i < length; i++) {
      const current = a[i];
      const next = await invoke(arg, key === 'reduce' ? [acc, current, i, a] : [current, i, a], depth + 1, m);
      if (key === 'reduce') acc = next;
      if (key === 'some' && next) return true;
      if (key === 'every' && !next) return false;
      if (key === 'find' && next) return current;
      if (key === 'findIndex' && next) return i;
      if (key === 'map' || (key === 'filter' && next)) { m.allocate(8); result.push(key === 'map' ? next : current); }
      if (key === 'flatMap') {
        const part = Array.isArray(next) ? next : [next];
        m.allocate(part.length * 8);
        for (const item of part) result.push(item);
      }
    }
    switch (key) {
      case 'reduce': return acc;
      case 'some': return false;
      case 'every': return true;
      case 'findIndex': return -1;
      case 'find': case 'forEach': return undefined;
      default: return result;
    }
  }

  private stringMethod(s: string, key: string, args: unknown[]) {
    const [first, second] = args;
    const m = this.m;
    m.tick(1 + Math.ceil(s.length / 128));
    if (key === 'repeat' || key === 'padStart' || key === 'padEnd') {
      const n = Math.trunc(number(first));
      m.allocate(key === 'repeat' ? s.length * Math.max(0, n) : Math.max(s.length, n));
      return key === 'repeat' ? s.repeat(n) : s[key](n, second === undefined ? ' ' : string(second));
    }
    if (['match', 'search', 'replace', 'replaceAll', 'split'].includes(key)) {
      const pattern = first instanceof Pattern ? first.bounded(s, m) : first === undefined ? undefined : string(first);
      if (key === 'match' || key === 'search') {
        const re = pattern instanceof RegExp ? pattern : new Pattern(pattern ?? '', '').bounded(s, m);
        m.allocate((s.length + 1) * (key === 'match' ? 16 : 1)); return key === 'match' ? s.match(re) : s.search(re);
      }
      if (key === 'split') {
        const captures = pattern instanceof RegExp ? (pattern.source.match(/\(/g) ?? []).length : 0;
        m.allocate((s.length + 1) * (captures + 1) * 16);
        return pattern === undefined ? [s].slice(0, second === undefined ? 1 : number(second) >>> 0) : s.split(pattern, second === undefined ? undefined : number(second));
      }
      const sub = string(second);
      // Context substitutions can copy the entire input once per match.
      const unit = sub.length + (/\$[&'`0-9]/.test(sub) ? s.length * sub.length : 0);
      m.size(s.length + unit * (key === 'replaceAll' || (pattern instanceof RegExp && pattern.global) ? s.length + 1 : 1));
      const out = s[key === 'replaceAll' ? 'replaceAll' : 'replace'](pattern ?? 'undefined', sub);
      m.allocate(out.length); return out;
    }
    const primitives = args.map(primitive);
    const method = String.prototype[key as keyof String] as (...a: unknown[]) => unknown;
    const result = method.apply(s, primitives);
    if (typeof result === 'string') m.allocate(result.length);
    return result;
  }

  get(base: unknown, key: string): unknown {
    safeKey(key);
    if (base == null) throw new TypeError(`Cannot read ${key} of ${base}`);
    if (base instanceof Callable) base = base.fields;
    if (isRecord(base)) return Object.hasOwn(base, key) ? base[key] : undefined;
    if (Array.isArray(base)) {
      if (key === 'length') return base.length;
      if (indexKey.test(key)) return base[Number(key)];
      if (ARRAY_METHODS.has(key)) return fn((args, depth) => this.arrayMethod(base, key, args, depth));
    }
    if (typeof base === 'string') {
      if (key === 'length') return base.length;
      if (indexKey.test(key)) return base[Number(key)];
      if (STRING_METHODS.has(key)) return fn(args => this.stringMethod(base, key, args));
    }
    if (base instanceof Map || base instanceof Set) {
      if (key === 'size') return base.size;
      if (key === 'has') return fn(([v]) => base.has(v));
      if (key === 'delete') return fn(([v]) => base.delete(v));
      if (key === 'clear') return fn(() => base.clear());
      if (key === 'entries' || key === 'keys' || key === 'values') return fn(() => {
        this.m.allocate(base.size * 16); return [...base[key]()];
      });
      if (base instanceof Map && key === 'get') return fn(([v]) => base.get(v));
      if (base instanceof Map && key === 'set') return fn(([k, v]) => { this.m.allocate(32); return base.set(k, v); });
      if (base instanceof Set && key === 'add') return fn(([v]) => { this.m.allocate(16); return base.add(v); });
    }
    if (base instanceof Pattern) {
      if (key === 'source' || key === 'flags' || key === 'lastIndex') return base.re[key];
      if (key === 'test' || key === 'exec') return fn(([v]) => {
        const s = string(v); return base.bounded(s, this.m)[key](s);
      });
    }
    if (base instanceof Date && (key === 'toISOString' || key === 'getTime' || key === 'toJSON')) return fn(() => base[key]());
    if (typeof base === 'number' && ['toFixed', 'toPrecision', 'toString'].includes(key)) return fn(([v]) =>
      Number.prototype[key as 'toFixed'].call(base, v === undefined ? undefined : number(v)));
    return undefined;
  }

  put(base: unknown, key: string, value: unknown) {
    safeKey(key);
    if (Array.isArray(base) && indexKey.test(key)) {
      const index = Number(key);
      this.m.allocate(Math.max(0, index + 1 - base.length) * 8);
      base[index] = value;
    } else if (isRecord(base)) {
      if (!Object.hasOwn(base, key)) this.m.allocate(key.length + 16);
      Object.defineProperty(base, key, { value, writable: true, enumerable: true, configurable: true });
    } else throw new TypeError('Only data objects and array indices are writable');
  }

  globals(oi: Fields, args: Fields): Fields {
    const m = this.m;
    function built(run: Callable['run'], fields: Fields = {}) {
      const out = new Callable(run, true); Object.assign(out.fields, fields); return out;
    }
    const math = record();
    for (const key of Object.getOwnPropertyNames(Math)) {
      const value = Math[key as keyof Math];
      math[key] = typeof value === 'function' ? fn(a => (value as (...numbers: number[]) => number)(...a.map(number))) : value;
    }
    const objectEntries = (v: unknown) => {
      if (Array.isArray(v) || typeof v === 'string') m.size(v.length * 32);
      const pairs = entries(v);
      m.allocate(pairs.length * 32);
      return pairs;
    };
    const fromEntries = (v: unknown) => {
      const result = record();
      for (const pair of elements(v, m)) {
        if (!Array.isArray(pair)) throw new TypeError('Expected a key/value pair');
        this.put(result, keyOf(pair[0]), pair[1]);
      }
      return result;
    };
    const printer = (level: string) => fn(a => {
      let minimum = this.logBytes + level.length + 2 + Math.max(0, a.length - 1);
      const items = a.map(v => {
        const item = typeof v === 'string' ? v : json(v, LIMITS.maxLogBytes, m, 'maxLogBytes') ?? 'undefined';
        minimum += item.length;
        if (minimum > LIMITS.maxLogBytes) m.stop(new SandboxLimitError('maxLogBytes exceeded'));
        return item;
      });
      const line = level + items.join(' ');
      this.logBytes += bytes(JSON.stringify(line)) + (this.logs.length ? 1 : 0);
      if (this.logBytes > LIMITS.maxLogBytes) m.stop(new SandboxLimitError('maxLogBytes exceeded'));
      this.logs.push(line);
    });
    const combined = (v: unknown, allSettled: boolean) => m.task(async () => {
      const result = [];
      for (const item of elements(v, m)) {
        m.tick();
        try { const value = await settle(item); result.push(allSettled ? { status: 'fulfilled', value } : value); }
        catch (error) {
          if (!allSettled || error instanceof SandboxStop) throw error;
          result.push({ status: 'rejected', reason: caughtValue(error) });
        }
      }
      return result;
    });
    return obj({
      undefined, NaN, Infinity, oi, args,
      console: obj({ log: printer(''), warn: printer('warn: '), error: printer('error: ') }),
      Math: math,
      JSON: obj({
        parse: fn(([s]) => { const text = string(s); m.allocate(text.length * 4); return JSON.parse(text); }),
        stringify: fn(([v, , space]) => json(v, MAX_WORK_BYTES, m, 'Working value size', Math.min(10, Math.max(0, Math.trunc(number(space)) || 0)))),
      }),
      Object: built(([v]) => v ?? record(), {
        keys: fn(([v]) => objectEntries(v).map(([k]) => k)), values: fn(([v]) => objectEntries(v).map(([, x]) => x)),
        entries: fn(([v]) => objectEntries(v)), fromEntries: fn(([v]) => fromEntries(v)),
        assign: fn(([target, ...sources]) => {
          if (!isRecord(target)) throw new TypeError('Expected an object target');
          for (const source of sources) if (source != null) {
            for (const [k, v] of objectEntries(source)) this.put(target, k, v);
          }
          return target;
        }),
        hasOwn: fn(([v, k]) => (isRecord(v) || Array.isArray(v)) && Object.hasOwn(v, keyOf(k))),
      }),
      Array: built(a => {
        if (a.length !== 1 || typeof a[0] !== 'number') return a;
        m.allocate(a[0] * 8); return Array(a[0]).fill(undefined);
      }, {
        isArray: fn(([v]) => Array.isArray(v)), of: fn(a => a),
        from: fn(async ([v, cb], depth) => {
          const values = elements(v, m);
          if (cb !== undefined) return this.arrayMethod(values, 'map', [cb], depth);
          m.allocate(values.length * 8); return values.slice();
        }),
      }),
      String: built(a => a.length ? string(a[0]) : ''),
      Number: built(a => a.length ? number(a[0]) : 0, {
        isFinite: fn(([v]) => Number.isFinite(v)), isInteger: fn(([v]) => Number.isInteger(v)),
        isSafeInteger: fn(([v]) => Number.isSafeInteger(v)), isNaN: fn(([v]) => Number.isNaN(v)),
        parseInt: fn(([v, radix]) => parseInt(string(v), number(radix))), parseFloat: fn(([v]) => parseFloat(string(v))),
      }),
      Boolean: built(([v]) => Boolean(v)),
      Map: built(([v]) => {
        const pairs = v == null ? [] : elements(v, m); m.allocate(pairs.length * 32);
        return new Map(pairs.map(p => { if (!Array.isArray(p)) throw new TypeError('Expected a pair'); return [p[0], p[1]]; }));
      }),
      Set: built(([v]) => { const items = v == null ? [] : elements(v, m); m.allocate(items.length * 16); return new Set(items); }),
      RegExp: built(([source, flags]) => new Pattern(source === undefined ? '' : string(source), flags === undefined ? '' : string(flags))),
      Date: built(a => a.length ? new Date(typeof a[0] === 'number' ? a[0] : string(a[0])) : new Date(), {
        now: fn(() => Date.now()), parse: fn(([v]) => Date.parse(string(v))),
      }),
      Promise: obj({ all: fn(([v]) => combined(v, false)), allSettled: fn(([v]) => combined(v, true)),
        resolve: fn(([v]) => m.task(async () => v)), reject: fn(([v]) => m.task(async () => { throw new Thrown(v); })) }),
      Error: built(([msg]) => obj({ name: 'Error', message: msg === undefined ? '' : string(msg) })),
      encodeURIComponent: fn(([v]) => { const s = string(v); m.allocate(s.length * 9); return encodeURIComponent(s); }),
      decodeURIComponent: fn(([v]) => { const s = string(v); m.allocate(s.length); return decodeURIComponent(s); }),
    });
  }
}
const ARRAY_METHODS = new Set('at includes indexOf slice reverse pop shift push unshift join concat sort reduce some every find findIndex map filter forEach flatMap'.split(' '));
const STRING_METHODS = new Set('at charAt charCodeAt codePointAt includes startsWith endsWith indexOf lastIndexOf slice substring trim trimStart trimEnd toLowerCase toUpperCase normalize repeat padStart padEnd match search replace replaceAll split'.split(' '));
