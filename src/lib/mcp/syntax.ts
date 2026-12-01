import { LIMITS, safeKey, SandboxLimitError } from './limits';

type Token = { kind: 'id' | 'number' | 'string' | 'regex' | 'text' | 'symbol' | 'end'; text: string; at: number };
type Property = { key?: Expr; value: Expr };
export type Expr =
  | { kind: 'literal'; value: string | number | boolean | null }
  | { kind: 'name' | 'regex'; name: string }
  | { kind: 'group' | 'spread'; value: Expr }
  | { kind: 'array' | 'template'; items: Expr[] }
  | { kind: 'object'; properties: Property[] }
  | { kind: 'fn'; name?: string; params: Expr[]; body: Stmt; async: boolean }
  | { kind: 'member'; base: Expr; key: Expr; optional: boolean }
  | { kind: 'call'; base: Expr; args: Expr[]; optional: boolean; construct?: boolean }
  | { kind: 'unary'; op: string; value: Expr; post?: boolean }
  | { kind: 'binary' | 'assign'; op: string; left: Expr; right: Expr }
  | { kind: 'conditional'; test: Expr; yes: Expr; no: Expr };
type Declaration = { kind: 'declare'; mutable: boolean; bindings: { pattern: Expr; init?: Expr }[] };
export type Stmt =
  | { kind: 'block'; statements: Stmt[] }
  | { kind: 'function'; name: string; value: Expr }
  | Declaration
  | { kind: 'expression' | 'throw'; value: Expr }
  | { kind: 'return'; value?: Expr }
  | { kind: 'break' | 'continue' | 'empty' }
  | { kind: 'if'; test: Expr; yes: Stmt; no?: Stmt }
  | { kind: 'for'; init?: Stmt; test?: Expr; update?: Expr; body: Stmt }
  | { kind: 'each'; declaration: Declaration; values: Expr; body: Stmt }
  | { kind: 'try'; body: Stmt; caught?: { pattern?: Expr; body: Stmt }; final?: Stmt };

const operators = /^(?:===|!==|>>>|\*\*=|&&=|\|\|=|\?\?=|=>|==|!=|<=|>=|&&|\|\||\?\?|\?\.|\+\+|--|\*\*|<<|>>|\+=|-=|\*=|\/=|%=|\.\.\.|[{}()[\];,.?:~!+\-*/%<>=&|^])/;
const precedence: Record<string, number> = {
  '??': 1, '||': 2, '&&': 3, '|': 4, '^': 5, '&': 6,
  '===': 7, '!==': 7, '==': 7, '!=': 7, '<': 8, '>': 8, '<=': 8, '>=': 8, in: 8,
  '<<': 9, '>>': 9, '>>>': 9, '+': 10, '-': 10, '*': 11, '/': 11, '%': 11, '**': 12,
};
const assignments = new Set(['=', '+=', '-=', '*=', '/=', '%=', '**=', '??=', '||=', '&&=']);

function syntax(source: string, at: number, message: string): never {
  const lines = source.slice(0, at).split('\n');
  throw new SyntaxError(`${message} at ${lines.length}:${lines.at(-1)!.length + 1} (use JavaScript, not TypeScript annotations)`);
}
function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let pos = 0;
  let template = false;
  const interpolations: number[] = [];
  function add(kind: Token['kind'], text: string, at = pos) { tokens.push({ kind, text, at }); }
  function escaped(): string {
    const ch = source[pos++];
    if (ch === undefined) syntax(source, pos, 'Unterminated escape');
    if (ch === 'u' || ch === 'x') {
      const n = ch === 'u' ? 4 : 2;
      const digits = source.slice(pos, pos + n);
      if (digits.length !== n || /[^0-9a-f]/i.test(digits)) syntax(source, pos, 'Invalid character escape');
      pos += n;
      return String.fromCharCode(parseInt(digits, 16));
    }
    const escapes: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', '0': '\0', '\n': '' };
    return escapes[ch] ?? ch;
  }
  while (pos < source.length) {
    const at = pos;
    if (template) {
      let text = '';
      while (pos < source.length && source[pos] !== '`' && !source.startsWith('${', pos)) {
        const ch = source[pos++];
        text += ch === '\\' ? escaped() : ch;
      }
      add('text', text, at);
      template = false;
      if (source[pos] === '`') { add('symbol', 'template-end'); pos++; }
      else if (pos < source.length) { add('symbol', '${'); pos += 2; interpolations.push(0); }
      else syntax(source, at, 'Unterminated template');
      continue;
    }
    const ch = source[pos];
    if (/\s/.test(ch)) { pos++; continue; }
    if (source.startsWith('//', pos)) {
      const end = source.indexOf('\n', pos + 2);
      pos = end < 0 ? source.length : end;
      continue;
    }
    if (source.startsWith('/*', pos)) {
      const end = source.indexOf('*/', pos + 2);
      if (end < 0) syntax(source, at, 'Unterminated comment');
      pos = end + 2;
      continue;
    }
    if (ch === '`') { add('symbol', 'template-start'); pos++; template = true; continue; }
    if (ch === '"' || ch === "'") {
      let value = '';
      pos++;
      while (pos < source.length && source[pos] !== ch) {
        const c = source[pos++];
        if (c === '\n') syntax(source, pos - 1, 'Unterminated string');
        value += c === '\\' ? escaped() : c;
      }
      if (source[pos++] !== ch) syntax(source, at, 'Unterminated string');
      add('string', value, at);
      continue;
    }
    if (ch === '/' && canStartRegex(tokens.at(-1))) {
      let inClass = false;
      pos++;
      while (pos < source.length) {
        const c = source[pos++];
        if (c === '\\') { pos++; continue; }
        if (c === '[') inClass = true;
        if (c === ']') inClass = false;
        if (c === '/' && !inClass) break;
        if (c === '\n') syntax(source, at, 'Unterminated regular expression');
      }
      if (source[pos - 1] !== '/') syntax(source, at, 'Unterminated regular expression');
      while (/[a-z]/i.test(source[pos] ?? ' ')) pos++;
      add('regex', source.slice(at, pos), at);
      continue;
    }
    const id = /^[A-Za-z_$][\w$]*/.exec(source.slice(pos));
    if (id) { add('id', safeKey(id[0])); pos += id[0].length; continue; }
    const number = /^(?:0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/.exec(source.slice(pos));
    if (number) { add('number', number[0]); pos += number[0].length; continue; }
    const symbol = operators.exec(source.slice(pos));
    if (!symbol) syntax(source, pos, 'Unexpected character');
    add('symbol', symbol[0]);
    pos += symbol[0].length;
    if (interpolations.length) {
      const i = interpolations.length - 1;
      if (ch === '{') interpolations[i]++;
      if (ch === '}' && interpolations[i]-- === 0) { interpolations.pop(); template = true; }
    }
  }
  add('end', '');
  return tokens;
}
function canStartRegex(last?: Token) {
  if (!last) return true;
  if (last.kind === 'id') return ['return', 'throw', 'await', 'of', 'else'].includes(last.text);
  return last.kind === 'symbol' && ![')', ']', '}', '++', '--', 'template-end'].includes(last.text);
}

class Parser {
  private at = 0;
  private count = 0;
  constructor(private source: string, private tokens: Token[]) {}
  private get token() { return this.tokens[this.at]; }
  private is(text: string, offset = 0) {
    const t = this.tokens[this.at + offset];
    return t && (t.kind === 'id' || t.kind === 'symbol') && t.text === text;
  }
  private take(text: string) { if (!this.is(text)) return false; this.at++; return true; }
  private need(text: string) { if (!this.take(text)) this.fail(`Expected '${text}'`); }
  private fail(message: string): never { return syntax(this.source, this.token.at, message); }
  private id() { if (this.token.kind !== 'id') this.fail('Expected a name'); return this.tokens[this.at++].text; }
  private node<T extends Expr | Stmt>(node: T): T {
    if (++this.count > LIMITS.maxAstNodes) throw new SandboxLimitError('maxAstNodes exceeded');
    return node;
  }
  block(braced: boolean): Stmt {
    const statements: Stmt[] = [];
    if (braced) this.need('{');
    while (this.token.kind !== 'end' && !(braced && this.is('}'))) statements.push(this.statement());
    if (braced) this.need('}');
    return this.node({ kind: 'block', statements });
  }
  private end() {
    if (this.take(';') || this.is('}') || this.token.kind === 'end') return;
    if (!this.source.slice(this.tokens[this.at - 1].at, this.token.at).includes('\n')) this.fail("Expected ';'");
  }
  private declaration(): Declaration {
    const mutable = this.take('let');
    if (!mutable) this.need('const');
    const bindings: Declaration['bindings'] = [];
    do {
      const pattern = this.atom();
      const init = this.take('=') ? this.expr() : undefined;
      bindings.push({ pattern, init });
    } while (this.take(','));
    return this.node({ kind: 'declare', mutable, bindings });
  }
  private parens() { this.need('('); const test = this.expr(); this.need(')'); return test; }
  private statement(): Stmt {
    if (this.take(';')) return this.node({ kind: 'empty' });
    if (this.is('{')) return this.block(true);
    if (this.is('const') || this.is('let')) { const d = this.declaration(); this.end(); return d; }
    if (this.is('function') || (this.is('async') && this.is('function', 1))) {
      const async = this.take('async');
      this.need('function');
      const name = this.id();
      const fn = this.fn(name, async);
      return this.node({ kind: 'function', name, value: fn });
    }
    if (this.take('return')) {
      const newline = this.source.slice(this.tokens[this.at - 1].at, this.token.at).includes('\n');
      const value = newline || this.is(';') || this.is('}') || this.token.kind === 'end' ? undefined : this.expr();
      this.end();
      return this.node({ kind: 'return', value });
    }
    if (this.is('break') || this.is('continue')) {
      const kind = this.take('break') ? 'break' : (this.need('continue'), 'continue');
      this.end(); return this.node({ kind });
    }
    if (this.take('throw')) { const value = this.expr(); this.end(); return this.node({ kind: 'throw', value }); }
    if (this.take('if')) {
      const test = this.parens(), yes = this.statement();
      return this.node({ kind: 'if', test, yes, no: this.take('else') ? this.statement() : undefined });
    }
    if (this.take('while')) return this.node({ kind: 'for', test: this.parens(), body: this.statement() });
    if (this.take('for')) {
      this.need('(');
      const init = this.is(';') ? undefined : this.is('const') || this.is('let')
        ? this.declaration() : this.node({ kind: 'expression', value: this.expr() });
      if (this.take('of')) {
        if (init?.kind !== 'declare' || init.bindings.length !== 1 || init.bindings[0].init) this.fail('Expected a for-of binding');
        const values = this.expr(); this.need(')');
        return this.node({ kind: 'each', declaration: init, values, body: this.statement() });
      }
      this.need(';'); const test = this.is(';') ? undefined : this.expr(); this.need(';');
      const update = this.is(')') ? undefined : this.expr(); this.need(')');
      return this.node({ kind: 'for', init, test, update, body: this.statement() });
    }
    if (this.take('try')) {
      const body = this.block(true);
      let caught;
      if (this.take('catch')) {
        const pattern = this.is('(') ? this.parens() : undefined;
        caught = { pattern, body: this.block(true) };
      }
      const final = this.take('finally') ? this.block(true) : undefined;
      if (!caught && !final) this.fail('Expected catch or finally');
      return this.node({ kind: 'try', body, caught, final });
    }
    const value = this.expr(); this.end(); return this.node({ kind: 'expression', value });
  }
  private expr(): Expr {
    let left = this.binary(1);
    if (this.take('?')) {
      const yes = this.expr(); this.need(':');
      left = this.node({ kind: 'conditional', test: left, yes, no: this.expr() });
    }
    if (this.token.kind === 'symbol' && assignments.has(this.token.text)) {
      const op = this.tokens[this.at++].text;
      left = this.node({ kind: 'assign', op, left, right: this.expr() });
    }
    return left;
  }
  private binary(min: number): Expr {
    let left = this.unary();
    while (this.token.kind === 'symbol' || this.token.kind === 'id') {
      const op = this.token.text;
      if (!Object.hasOwn(precedence, op) || precedence[op] < min) break;
      this.at++;
      left = this.node({ kind: 'binary', op, left, right: this.binary(precedence[op] + (op === '**' ? 0 : 1)) });
    }
    return left;
  }
  private unary(): Expr {
    if (['!', '~', '-', '+', 'typeof', 'await', '++', '--', 'void'].some(op => this.is(op))) {
      const op = this.tokens[this.at++].text;
      return this.node({ kind: 'unary', op, value: this.unary() });
    }
    let construct = this.take('new');
    let base = this.atom();
    for (;;) {
      const optional = this.take('?.');
      if (this.is('(')) {
        base = this.node({ kind: 'call', base, args: this.list('(', ')'), optional, construct }); construct = false;
      } else if (this.take('[')) {
        const key = this.expr(); this.need(']');
        base = this.node({ kind: 'member', base, key, optional });
      } else if (optional || this.take('.')) {
        base = this.node({ kind: 'member', base, key: this.node({ kind: 'literal', value: this.id() }), optional });
      } else break;
    }
    if (construct) this.fail('A constructor needs parentheses');
    if (this.is('++') || this.is('--')) base = this.node({ kind: 'unary', op: this.tokens[this.at++].text, value: base, post: true });
    return base;
  }
  private list(open: string, close: string): Expr[] {
    this.need(open);
    const items: Expr[] = [];
    while (!this.is(close)) {
      items.push(this.take('...') ? this.node({ kind: 'spread', value: this.expr() }) : this.expr());
      if (!this.take(',')) break;
    }
    this.need(close); return items;
  }
  private fn(name: string | undefined, async: boolean): Expr {
    return this.node({ kind: 'fn', name, async, params: this.list('(', ')'), body: this.block(true) });
  }
  private arrow(params: Expr[], async: boolean): Expr {
    this.need('=>');
    const body = this.is('{') ? this.block(true) : this.node({ kind: 'return', value: this.expr() });
    return this.node({ kind: 'fn', params, body, async });
  }
  private atom(): Expr {
    const token = this.token;
    if (this.take('template-start')) {
      const items: Expr[] = [];
      while (!this.take('template-end')) {
        if (this.token.kind === 'text') items.push(this.node({ kind: 'literal', value: this.tokens[this.at++].text }));
        else { this.need('${'); items.push(this.expr()); this.need('}'); }
      }
      return this.node({ kind: 'template', items });
    }
    if (this.is('[')) return this.node({ kind: 'array', items: this.list('[', ']') });
    if (this.take('{')) {
      const properties: Property[] = [];
      while (!this.is('}')) {
        if (this.take('...')) properties.push({ value: this.expr() });
        else {
          let key: Expr;
          let shorthand: string | undefined;
          if (this.take('[')) { key = this.expr(); this.need(']'); }
          else {
            const t = this.token;
            if (!['id', 'string', 'number'].includes(t.kind)) this.fail('Expected an object key');
            this.at++; key = this.node({ kind: 'literal', value: safeKey(t.text) });
            if (t.kind === 'id') shorthand = t.text;
          }
          let value: Expr;
          if (this.take(':')) value = this.expr();
          else {
            if (!shorthand) this.fail('Expected an object value');
            value = this.node({ kind: 'name', name: shorthand });
            if (this.take('=')) value = this.node({ kind: 'assign', op: '=', left: value, right: this.expr() });
          }
          properties.push({ key, value });
        }
        if (!this.take(',')) break;
      }
      this.need('}'); return this.node({ kind: 'object', properties });
    }
    const async = this.take('async');
    if (this.take('function')) return this.fn(this.is('(') ? undefined : this.id(), async);
    if (this.is('(')) {
      const params = this.list('(', ')');
      if (this.is('=>')) return this.arrow(params, async);
      if (async || params.length !== 1) this.fail('Expected an arrow function');
      return this.node({ kind: 'group', value: params[0] });
    }
    if (this.token.kind === 'id') {
      const name = this.id();
      if (name === 'true' || name === 'false' || name === 'null') {
        return this.node({ kind: 'literal', value: name === 'null' ? null : name === 'true' });
      }
      const ident = this.node({ kind: 'name', name });
      if (this.is('=>')) return this.arrow([ident], async);
      if (async) this.fail('Expected an async function');
      return ident;
    }
    if (token.kind === 'string' || token.kind === 'number') {
      this.at++; return this.node({ kind: 'literal', value: token.kind === 'number' ? Number(token.text) : token.text });
    }
    if (token.kind === 'regex') { this.at++; return this.node({ kind: 'regex', name: token.text }); }
    return this.fail('Expected an expression');
  }
}
export function parseProgram(source: string) {
  if (source.length > LIMITS.maxSourceBytes || new TextEncoder().encode(source).length > LIMITS.maxSourceBytes) throw new SandboxLimitError('maxSourceBytes exceeded');
  try { return new Parser(source, tokenize(source)).block(false); }
  catch (error) {
    if (error instanceof RangeError) throw new SandboxLimitError('Syntax nesting limit exceeded');
    throw error;
  }
}
