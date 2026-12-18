import { operations, operationByName } from './catalog';
import { Intrinsics } from './intrinsics';
import { LIMITS, SandboxLimitError, SandboxStop, withWallDeadline } from './limits';
import { parseProgram, type Expr, type Stmt } from './syntax';
import { Callable, caughtValue, copyData, elements, type Fields, invoke, isRecord, json, keyOf, MAX_WORK_BYTES, Meter, Pattern, primitive, record, settle, Thrown } from './values';

export { LIMITS, SandboxLimitError, SandboxSecurityError } from './limits';
export type OperationCallOptions = { signal?: AbortSignal; deadlineAt?: number; deadlineMs?: number };
export type OperationCall = (operation: string, input: Fields, options?: OperationCallOptions) => Promise<unknown>;

class Scope {
  private bindings: Record<string, { value: unknown; mutable: boolean }> = Object.create(null);
  constructor(private parent?: Scope) {}
  bind(name: string, value: unknown, mutable: boolean) {
    if (Object.hasOwn(this.bindings, name)) throw new SyntaxError(`Duplicate binding: ${name}`);
    this.bindings[name] = { value, mutable };
  }
  lookup(name: string): { value: unknown; mutable: boolean } | undefined {
    return this.bindings[name] ?? this.parent?.lookup(name);
  }
  forkIteration() {
    const next = new Scope(this.parent);
    for (const [k, binding] of Object.entries(this.bindings)) next.bind(k, binding.value, binding.mutable);
    return next;
  }
}
class Control {
  constructor(readonly kind: 'return' | 'break' | 'continue', readonly value?: unknown) {}
}
const SHORT = Symbol('optional chain short circuit');
const normal = (v: unknown) => v === SHORT ? undefined : v;

class Interpreter {
  readonly meter: Meter;
  readonly native: Intrinsics;
  readonly root = new Scope();
  constructor(
    args: Fields,
    call: OperationCall,
    private readonly signal?: AbortSignal,
    private readonly deadlineAt?: number,
  ) {
    this.meter = new Meter(deadlineAt);
    this.native = new Intrinsics(this.meter);
    const oi = record();
    const operation = ([name, input = {}]: unknown[]) => {
      const spec = operationByName(name);
      if (!spec || !isRecord(input)) throw new TypeError('Expected a catalog operation and an input object');
      const wire = json(input, MAX_WORK_BYTES, this.meter, 'Working value size')!;
      return this.meter.task(async () => {
        const m = this.meter;
        m.tick();
        if (++m.oiCalls > LIMITS.maxOiCalls) m.stop(new SandboxLimitError('maxOiCalls exceeded'));
        if (spec.paid && ++m.paidCalls > LIMITS.maxPaidCalls) m.stop(new SandboxLimitError('maxPaidCalls exceeded'));
        const remaining = this.deadlineAt === undefined ? undefined : this.deadlineAt - Date.now();
        if (remaining !== undefined && remaining <= 0) throw new SandboxLimitError('maxWallMs exceeded');
        // The only host I/O capability. No thrown host error or method receiver enters guest scope.
        let reply;
        try {
          reply = await call(spec.name, JSON.parse(wire), {
            signal: this.signal,
            ...(this.deadlineAt !== undefined ? { deadlineAt: this.deadlineAt } : {}),
          });
        }
        catch { throw new Error('Research operation unavailable'); }
        m.tick();
        return copyData(reply, m);
      });
    };
    oi.call = new Callable(operation);
    for (const spec of operations) {
      const ns = (oi[spec.category] ??= record()) as Fields;
      ns[spec.method] = new Callable(([input]) => operation([spec.name, input]));
    }
    for (const [name, value] of Object.entries(this.native.globals(oi, copyData(args, this.meter) as Fields))) {
      this.root.bind(name, value, false);
    }
  }
  private async evaluate(e: Expr, s: Scope, depth: number): Promise<unknown> {
    return normal(await this.expr(e, s, depth));
  }
  private async list(items: Expr[], s: Scope, d: number) {
    const values: unknown[] = [];
    for (const item of items) {
      if (item.kind === 'spread') {
        const add = elements(await this.evaluate(item.value, s, d), this.meter);
        this.meter.allocate(8 * add.length);
        for (const v of add) values.push(v);
      } else values.push(await this.evaluate(item, s, d));
    }
    return values;
  }
  private async reference(e: Expr, s: Scope, d: number) {
    if (e.kind === 'name') {
      const binding = s.lookup(e.name);
      if (!binding) throw new ReferenceError(`Unknown name: ${e.name}`);
      return { get: () => binding.value, put: (v: unknown) => {
        if (!binding.mutable) throw new TypeError(`Cannot assign to const ${e.name}`);
        binding.value = v;
      } };
    }
    if (e.kind === 'member' && !e.optional) {
      const base = await this.evaluate(e.base, s, d), key = keyOf(await this.evaluate(e.key, s, d));
      return { get: () => this.native.get(base, key), put: (v: unknown) => this.native.put(base, key, v) };
    }
    throw new SyntaxError('Invalid assignment target');
  }
  /** Object spread and rest copy one metered own property at a time, never an eager array of entries. */
  private copyProperties(target: Fields, source: unknown, omitted?: ReadonlySet<string>) {
    const put = (key: string, value: unknown) => {
      if (!omitted?.has(key)) this.native.put(target, key, value);
    };
    if (typeof source === 'string' || Array.isArray(source)) {
      for (let i = 0; i < source.length; i++) {
        this.meter.tick();
        if (typeof source === 'string' || Object.hasOwn(source, i)) put(String(i), source[i]);
      }
    } else if (isRecord(source)) {
      for (const key in source) {
        if (!Object.hasOwn(source, key)) continue;
        this.meter.tick();
        put(key, source[key]);
      }
    }
  }

  private async bind(p: Expr, value: unknown, mutable: boolean, s: Scope, d: number): Promise<void> {
    this.meter.tick();
    if (p.kind === 'name') { s.bind(p.name, value, mutable); return; }
    if (p.kind === 'assign' && p.op === '=') {
      return this.bind(p.left, value === undefined ? await this.evaluate(p.right, s, d) : value, mutable, s, d);
    }
    if (p.kind === 'array') {
      const array = elements(value, this.meter);
      for (const [i, child] of p.items.entries()) {
        if (child.kind === 'spread') {
          this.meter.allocate(Math.max(0, array.length - i) * 8);
          await this.bind(child.value, array.slice(i), mutable, s, d);
        } else await this.bind(child, array[i], mutable, s, d);
      }
      return;
    }
    if (p.kind === 'object') {
      const used = new Set<string>();
      for (const field of p.properties) {
        if (field.key) {
          const key = keyOf(await this.evaluate(field.key, s, d)); used.add(key);
          await this.bind(field.value, this.native.get(value, key), mutable, s, d);
        } else {
          const rest = record();
          if (!isRecord(value) && !Array.isArray(value)) throw new TypeError('Expected an object');
          this.copyProperties(rest, value, used);
          await this.bind(field.value, rest, mutable, s, d);
        }
      }
      return;
    }
    throw new SyntaxError('Invalid binding pattern');
  }

  private binary(op: string, a: unknown, b: unknown): unknown {
    if (op === '===') return a === b;
    if (op === '!==') return a !== b;
    if (op === '==' || op === '!=') {
      const equal = a === b || (a == null && b == null) ||
        (a != null && b != null && typeof a !== 'object' && typeof b !== 'object' && a == b);
      return op === '==' ? equal : !equal;
    }
    if (op === 'in') {
      const key = keyOf(a);
      return (isRecord(b) || Array.isArray(b)) && Object.hasOwn(b, key);
    }
    const l = primitive(a), r = primitive(b);
    if (op === '+' && (typeof l === 'string' || typeof r === 'string')) {
      this.meter.allocate(String(l).length + String(r).length);
      return String(l) + String(r);
    }
    const x = Number(l), y = Number(r);
    const left = typeof l === 'string' && typeof r === 'string' ? l : x;
    const right = typeof l === 'string' && typeof r === 'string' ? r : y;
    switch (op) {
      case '+': return x + y;
      case '-': return x - y;
      case '*': return x * y;
      case '/': return x / y;
      case '%': return x % y;
      case '**': return x ** y;
      case '<': return left < right;
      case '>': return left > right;
      case '<=': return left <= right;
      case '>=': return left >= right;
      case '&': return x & y;
      case '|': return x | y;
      case '^': return x ^ y;
      case '<<': return x << y;
      case '>>': return x >> y;
      case '>>>': return x >>> y;
      default: throw new SyntaxError(`Unknown operator: ${op}`);
    }
  }
  private async expr(e: Expr, s: Scope, d: number): Promise<unknown> {
    this.meter.tick();
    switch (e.kind) {
      case 'literal': return e.value;
      case 'group': return this.evaluate(e.value, s, d);
      case 'name': {
        const binding = s.lookup(e.name);
        if (!binding) throw new ReferenceError(`Unknown name: ${e.name}`);
        return binding.value;
      }
      case 'regex': {
        const end = e.name.lastIndexOf('/');
        return new Pattern(e.name.slice(1, end), e.name.slice(end + 1));
      }
      case 'spread': throw new SyntaxError('Unexpected spread');
      case 'array': return this.list(e.items, s, d);
      case 'template': {
        const strings = (await this.list(e.items, s, d)).map(v => String(primitive(v)));
        this.meter.allocate(strings.reduce((n, item) => n + item.length, 0));
        return strings.join('');
      }
      case 'object': {
        const out = record();
        for (const p of e.properties) {
          if (p.key) {
            const key = keyOf(await this.evaluate(p.key, s, d));
            this.native.put(out, key, await this.evaluate(p.value, s, d));
          } else {
            this.copyProperties(out, await this.evaluate(p.value, s, d));
          }
        }
        return out;
      }
      case 'member': {
        const base = await this.expr(e.base, s, d);
        if (base === SHORT || (e.optional && base == null)) return SHORT;
        return this.native.get(base, keyOf(await this.evaluate(e.key, s, d)));
      }
      case 'call': {
        const fn = await this.expr(e.base, s, d);
        if (fn === SHORT || (e.optional && fn == null)) return SHORT;
        if (e.construct && !(fn instanceof Callable && fn.constructible)) throw new TypeError('Not a sandbox constructor');
        return invoke(fn, await this.list(e.args, s, d), d + 1, this.meter);
      }
      case 'fn': {
        const fn: Callable = new Callable((args, depth) => {
          const work = async () => {
            this.meter.tick();
            const local = new Scope(s);
            if (e.name) local.bind(e.name, fn, false);
            for (const [i, p] of e.params.entries()) {
              if (p.kind === 'spread') await this.bind(p.value, args.slice(i), true, local, depth);
              else await this.bind(p, args[i], true, local, depth);
            }
            return this.body(e.body, local, depth);
          };
          return e.async ? this.meter.task(work) : work();
        });
        return fn;
      }
      case 'conditional': return this.evaluate(await this.evaluate(e.test, s, d) ? e.yes : e.no, s, d);
      case 'binary': {
        const left = await this.evaluate(e.left, s, d);
        if (e.op === '&&') return left && this.evaluate(e.right, s, d);
        if (e.op === '||') return left || this.evaluate(e.right, s, d);
        if (e.op === '??') return left ?? this.evaluate(e.right, s, d);
        return this.binary(e.op, left, await this.evaluate(e.right, s, d));
      }
      case 'assign': {
        const ref = await this.reference(e.left, s, d);
        const left = e.op === '=' ? undefined : ref.get();
        if ((e.op === '??=' && left != null) || (e.op === '||=' && left) || (e.op === '&&=' && !left)) return left;
        const right = await this.evaluate(e.right, s, d);
        const value = ['=', '??=', '||=', '&&='].includes(e.op) ? right : this.binary(e.op.slice(0, -1), left, right);
        ref.put(value); return value;
      }
      case 'unary': {
        if (e.op === '++' || e.op === '--') {
          const ref = await this.reference(e.value, s, d);
          const old = Number(primitive(ref.get())), value = old + (e.op === '++' ? 1 : -1);
          ref.put(value); return e.post ? old : value;
        }
        if (e.op === 'typeof' && e.value.kind === 'name' && !s.lookup(e.value.name)) return 'undefined';
        const value = await this.evaluate(e.value, s, d);
        switch (e.op) {
          case 'await': return settle(value);
          case '!': return !value;
          case '~': return ~Number(primitive(value));
          case '+': return Number(primitive(value));
          case '-': return -Number(primitive(value));
          case 'typeof': return value instanceof Callable ? 'function' : typeof value;
          default: return undefined;
        }
      }
    }
  }
  private async loopBody(body: Stmt, s: Scope, d: number) {
    try { await this.stmt(body, s, d); }
    catch (e) {
      if (e instanceof Control && e.kind !== 'return') return e.kind !== 'break';
      throw e;
    }
    return true;
  }
  private async stmt(n: Stmt, s: Scope, d: number): Promise<void> {
    this.meter.tick();
    switch (n.kind) {
      case 'empty': return;
      case 'block': {
        const local = new Scope(s);
        for (const child of n.statements) if (child.kind === 'function') await this.stmt(child, local, d);
        for (const child of n.statements) if (child.kind !== 'function') await this.stmt(child, local, d);
        return;
      }
      case 'function': s.bind(n.name, await this.evaluate(n.value, s, d), false); return;
      case 'declare':
        for (const { pattern, init } of n.bindings) await this.bind(pattern, init && await this.evaluate(init, s, d), n.mutable, s, d);
        return;
      case 'expression': await this.evaluate(n.value, s, d); return;
      case 'throw': throw new Thrown(await this.evaluate(n.value, s, d));
      case 'break': case 'continue': throw new Control(n.kind);
      case 'return': throw new Control('return', n.value && await this.evaluate(n.value, s, d));
      case 'if': {
        const branch = await this.evaluate(n.test, s, d) ? n.yes : n.no;
        if (branch) await this.stmt(branch, s, d);
        return;
      }
      case 'for': {
        let local = new Scope(s);
        if (n.init) await this.stmt(n.init, local, d);
        while (!n.test || await this.evaluate(n.test, local, d)) {
          if (!await this.loopBody(n.body, local, d)) break;
          local = local.forkIteration();
          if (n.update) await this.evaluate(n.update, local, d);
        }
        return;
      }
      case 'each': {
        for (const value of elements(await this.evaluate(n.values, s, d), this.meter)) {
          const local = new Scope(s);
          await this.bind(n.declaration.bindings[0].pattern, value, n.declaration.mutable, local, d);
          if (!await this.loopBody(n.body, local, d)) break;
        }
        return;
      }
      case 'try': {
        let fatal = false;
        try {
          try { await this.stmt(n.body, s, d); }
          catch (err) {
            if (err instanceof SandboxStop || err instanceof Control || !n.caught) throw err;
            const local = new Scope(s);
            if (n.caught.pattern) await this.bind(n.caught.pattern, caughtValue(err), false, local, d);
            await this.stmt(n.caught.body, local, d);
          }
        } catch (error) { fatal = error instanceof SandboxStop; throw error; }
        finally { if (n.final && !fatal) await this.stmt(n.final, s, d); }
        return;
      }
    }
  }
  private async body(body: Stmt, scope: Scope, depth: number) {
    try { await this.stmt(body, scope, depth); }
    catch (e) {
      if (!(e instanceof Control)) throw e;
      if (e.kind !== 'return') throw new SyntaxError(`Unexpected ${e.kind} outside a loop`);
      return e.value;
    }
  }
  async run(ast: Stmt) {
    let value;
    if (ast.kind === 'block' && ast.statements.length === 1 && ast.statements[0].kind === 'expression') {
      let expression = ast.statements[0].value;
      while (expression.kind === 'group') expression = expression.value;
      value = await this.evaluate(expression, this.root, 0);
      if (expression.kind === 'fn') value = await invoke(value, [], 1, this.meter);
    } else value = await this.body(ast, this.root, 0);
    const result = await settle(value);
    await this.meter.drain();
    this.meter.tick();
    const wire = json(result, LIMITS.maxResultBytes, this.meter, 'maxResultBytes');
    const output: unknown = wire === undefined ? null : JSON.parse(wire);
    this.meter.tick(0);
    const { steps, oiCalls, paidCalls, start } = this.meter;
    return { result: output, logs: this.native.logs,
      stats: { steps, oiCalls, paidCalls, durationMs: Date.now() - start } };
  }
}

export async function executeSandbox(source: string, args: Fields, call: OperationCall, deadlineAt?: number) {
  const ast = parseProgram(source);
  const controller = new AbortController();
  const start = Date.now();
  const sandboxDeadlineAt = Math.min(start + LIMITS.maxWallMs, deadlineAt ?? Infinity);
  const interpreter = new Interpreter(args, call, controller.signal, sandboxDeadlineAt);
  const budget = Math.max(0, sandboxDeadlineAt - start);
  try {
    return await withWallDeadline(() => interpreter.run(ast), start, budget, controller);
  } catch (error) {
    if (error instanceof Thrown) throw new Error(isRecord(error.value) && typeof error.value.message === 'string'
      ? error.value.message : String(primitive(error.value)));
    throw error;
  } finally { interpreter.meter.close(); }
}
