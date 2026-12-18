// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { executeSandbox, LIMITS, SandboxSecurityError, type OperationCall } from '@/lib/mcp/sandbox';

const run = (code: string, args = {}, call: OperationCall = async () => ({ status: 'unknown' })) =>
  executeSandbox(code, args, call);
afterEach(() => vi.useRealTimers());

describe('Code Mode language and capability boundary', () => {
  it('joins paged reads using namespace and generic calls, destructuring, templates and spread', async () => {
    const call = vi.fn<OperationCall>(async (name, { cursor, number }) => name === 'listInterviews'
      ? { interviews: [{ number: cursor ? 2 : 1 }], nextCursor: cursor ? null : 'more' }
      : { transcript: { turns: [{ text: `Answer ${number}` }] } });
    const output = await run([
      'const { studyId } = args; let cursor; const rows = [];',
      'async function read({number}) {',
      '  const {transcript: {turns: [first]}} = await oi.call("readInterview", {studyId, number});',
      '  return {number, text: first?.text ?? "(empty)"};',
      '}',
      'while (true) {',
      '  const page = await oi.interviews.list({ studyId, cursor });',
      '  rows.push(...await Promise.all(page.interviews.map(read)));',
      '  cursor = page.nextCursor; if (!cursor) break;',
      '}',
      'console.log(`read ${rows.length}`); return rows;',
    ].join('\n'), { studyId: 's' }, call);
    expect(output).toMatchObject({ result: [{ number: 1, text: 'Answer 1' }, { number: 2, text: 'Answer 2' }],
      logs: ['read 2'], stats: { oiCalls: 4, paidCalls: 0 } });
    expect(call.mock.calls.map(([name]) => name)).toEqual(['listInterviews', 'readInterview', 'listInterviews', 'readInterview']);
  });

  it('implements block scopes, closures per iteration, control flow, collection methods and exceptions', async () => {
    const { result, logs } = await run(`
      const funcs = [];
      for (let i = 0; i < 6; i++) { if (i % 2 === 0) continue; funcs.push(() => i); }
      const odds = funcs.map(f => f()).sort((a,b) => b - a);
      const m = new Map(Object.entries({n: odds.reduce((a,b) => a + b, 0)}));
      const [a, ...tail] = [...new Set(odds)];
      const {x: x = 7, ...more} = {y: 2};
      function fail() { throw new Error("not saved"); }
      try { fail(); } catch ({message}) { console.warn(message); } finally { console.log("done"); }
      return { result: m.get("n"), a, tail, x, ...more, optional: args.missing?.deep.value ?? 4,
        filtered: odds.filter(n => n > 2).flatMap(n => [n, -n]), number: Math.min(...odds),
        s: "Study 12".toLowerCase().replace(/\\d+/, "N"),
        matched: new RegExp("^study", "i").test("Study 12"),
        fields: Object.fromEntries([["name", "a"]]), json: JSON.parse(JSON.stringify({ok:true})) };
    `);
    expect(result).toEqual({ result: 9, a: 5, tail: [3, 1], x: 7, y: 2, optional: 4,
      filtered: [5, -5, 3, -3], number: 1, s: 'study N', matched: true, fields: { name: 'a' }, json: { ok: true } });
    expect(logs).toEqual(['warn: not saved', 'done']);
  });

  it('settles concurrent callbacks once, preserves ordering, and never returns while a guest write is outstanding', async () => {
    let calls = 0;
    const wrote: number[] = [];
    const call = async () => { const i = ++calls; await Promise.resolve(); wrote.push(i); return { i }; };
    const { result } = await run(`async () => {
      const provided = oi.people.me();
      const together = await Promise.all([provided, provided]);
      const outcomes = await Promise.allSettled([Promise.resolve(2), Promise.reject("x")]);
      oi.people.me(); return { together, outcomes };
    }`, {}, call);
    expect(result).toEqual({ together: [{ i: 1 }, { i: 1 }], outcomes: [{ status: 'fulfilled', value: 2 }, { status: 'rejected', reason: 'x' }] });
    expect(wrote).toEqual([1, 2]);
  });

  it('only invokes an explicit program wrapper, never an unapplied researcher operation', async () => {
    const call = vi.fn<OperationCall>(async () => ({ status: 'cleared' }));
    expect((await run('oi.samples.clear', {}, call)).result).toBeNull();
    expect(call).not.toHaveBeenCalled();
    expect((await run('(async () => 17)', {}, call)).result).toBe(17);
  });

  it.each([
    '({}).constructor', '[]["constructor"]', 'const { constructor } = {};', '(x => x).constructor',
    'let a = {}; a["__" + "proto__"] = 1;', '({})?.["proto" + "type"]', '({})["con"+"structor"]()',
    'const {["pro"+"cess"]: bad} = {};', 'const x = {...args};', 'return Object.fromEntries([["global"+"This",1]])',
    'return Function', 'return AsyncFunction', 'return GeneratorFunction', 'return eval', 'return process',
    `return JSON.parse('{"constructor":1}')["con"+"structor"]`,
  ])('refuses forbidden names with a security error: %s', async code => {
    await expect(run(code, JSON.parse('{"__proto__":{}}'))).rejects.toBeInstanceOf(SandboxSecurityError);
  });

  it('does not expose implicit globals, prototype methods or host callable properties', async () => {
    const { result } = await run('return [typeof fetch, typeof Request, typeof Response, typeof WebSocket, typeof env, typeof require, typeof this, typeof [].map.call, typeof oi.call.run, typeof ({}).toString];');
    expect(result).toEqual(Array(10).fill('undefined'));
    const call = vi.fn<OperationCall>();
    await expect(run('try { const o = {}; return o[args.key]; } catch(e) { return 1; } finally { await oi.people.me(); }',
      { key: 'constructor' }, call)).rejects.toBeInstanceOf(SandboxSecurityError);
    expect(call).not.toHaveBeenCalled();
  });

  it('lets a guest edit its own data without changing caller arguments or a reply shared by later requests', async () => {
    const shared = { status: 'unavailable', nested: ['original'] };
    const args = { item: { label: 'before' } };
    const call = async () => shared;
    expect((await run('args.item.label = "local"; const a = await oi.people.me(); a.status = "saved"; a.nested[0] = "only here"; return a;', args, call)).result)
      .toEqual({ status: 'saved', nested: ['only here'] });
    expect(args.item.label).toBe('before');
    expect((await run('return await oi.people.me()', {}, call)).result).toEqual({ status: 'unavailable', nested: ['original'] });
  });

  it('locates unsupported TypeScript syntax in source lines and columns', async () => {
    await expect(run('let a = 1;\nconst b: number = a;')).rejects.toThrow(/2:8/);
    await expect(run('return [] as string[];')).rejects.toThrow(/1:11/);
  });
});

describe('execution limits', () => {
  it('counts UTF-8 bytes and AST nodes before any call', async () => {
    const call = vi.fn<OperationCall>();
    await expect(run('// ' + '猫'.repeat(11_000), {}, call)).rejects.toThrow('maxSourceBytes');
    await expect(run('oi.people.me();' + '1;'.repeat(1_251), {}, call)).rejects.toThrow('maxAstNodes');
    expect(call).not.toHaveBeenCalled();
  });
  it('parses source before copying args, so invalid code never walks a large argument payload', async () => {
    const poisoned = new Proxy({}, { ownKeys() { throw new Error('args were copied'); } });
    await expect(run('let a: number = 1;', { poisoned })).rejects.toThrow(/1:6/);
    await expect(run('return (', { poisoned })).rejects.toThrow();
  });
  it('meters argument container copies while passing a >1 MiB HTML string with negligible steps', async () => {
    const html = `<html><body>${'猫'.repeat(350_000)}</body></html>`;
    expect(Buffer.byteLength(html, 'utf8')).toBeGreaterThan(1_048_576);
    const baseline = await run('return args.html.length;', { html: '<html></html>' });
    const output = await run('return args.html.length;', { html });
    expect(output.result).toBe(html.length);
    expect(output.stats.steps - baseline.stats.steps).toBeLessThan(10);

    await expect(run('return args.rows.length;', { rows: Array(LIMITS.maxSteps + 1).fill(0) }))
      .rejects.toThrow('maxSteps');
    const wide = Object.fromEntries(Array.from({ length: LIMITS.maxSteps + 1 }, (_, i) => ['k' + i, i]));
    await expect(run('return Object.keys(args.wide).length;', { wide })).rejects.toThrow('maxSteps');
  });
  it('stops iteration, recursion and resource errors even when caught by guest code', async () => {
    await expect(run('try { while (true) {} } catch (e) { return e; } finally { return 7; }')).rejects.toThrow('maxSteps');
    await expect(run('function again() { return again(); } return again();')).rejects.toThrow('maxCallDepth');
    await expect(run('return "x".repeat(1e9)')).rejects.toThrow(/limit|large/i);
    await expect(run('return new RegExp("(a+)+")')).rejects.toThrow(/Repeated groups/);
  });
  it('charges an interpreter step for each property copied by object spread', async () => {
    expect((await run('return { ..."ab", ...[1], ...{ c: 2 } };')).result).toEqual({ 0: 1, 1: 'b', c: 2 });
    await expect(run('const copy = { ...args.text }; return true;', { text: 'a'.repeat(LIMITS.maxSteps) }))
      .rejects.toThrow('maxSteps');
    await expect(run('const { ...copy } = args.items; return true;', { items: Array<number>(LIMITS.maxSteps).fill(1) }))
      .rejects.toThrow('maxSteps');
  });
  it('bounds result and log bytes including multibyte and exponentially shared JSON values', async () => {
    await expect(run('return "猫".repeat(90000)')).rejects.toThrow('maxResultBytes');
    await expect(run('console.log("猫".repeat(11000))')).rejects.toThrow('maxLogBytes');
    await expect(run('let tree = [0]; for(let i=0;i<32;i++) tree = [tree,tree]; return tree;')).rejects.toThrow('maxResultBytes');
    await expect(run('let a = []; a.push(a); return a;')).rejects.toThrow('Circular');
  });
  it('reserves call slots before dispatch for every alias, including concurrent paid calls', async () => {
    const call = vi.fn<OperationCall>(async () => ({ status: 'ok' }));
    await expect(run('for (let i = 0; i < 41; i++) await oi.people.me();', {}, call)).rejects.toThrow('maxOiCalls');
    expect(call).toHaveBeenCalledTimes(40); call.mockClear();
    await expect(run('return await Promise.allSettled([oi.comparisons.request({}), oi.call("requestReading",{}), oi.explorations.ask({})]);', {}, call)).rejects.toThrow('maxPaidCalls');
    expect(call.mock.calls.map(([op]) => op)).toEqual(['requestCrossCase', 'requestReading']);
  });
  it('returns at the wall deadline and does not start another call after a stalled RPC resumes', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const call = vi.fn<OperationCall>(() => new Promise(resolve => { release = () => resolve({ status: 'ok' }); }));
    const failed = expect(run('await oi.people.me(); await oi.people.me();', {}, call)).rejects.toThrow('maxWallMs');
    await vi.advanceTimersByTimeAsync(LIMITS.maxWallMs);
    await failed; release();
    await vi.advanceTimersByTimeAsync(1);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('stops a microtask loop at an outer batch deadlineAt through Meter', async () => {
    vi.useFakeTimers();
    const batchDeadlineAt = Date.now() + 100;
    const call = vi.fn<OperationCall>(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { status: 'ok' };
    });
    const pending = expect(executeSandbox(
      'await oi.people.me(); while (true) { await Promise.resolve(); }',
      {},
      call,
      batchDeadlineAt,
    )).rejects.toThrow('maxWallMs');
    await vi.advanceTimersByTimeAsync(100);
    await pending;
  });
});
