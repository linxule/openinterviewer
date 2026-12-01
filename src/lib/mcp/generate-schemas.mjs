// Build-time reflection only. Neither TypeScript nor the UI/store modules behind
// their type declarations are imported by the Worker.
import ts from 'typescript';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const file = resolve(root, 'src/lib/mcp/contracts.ts');
const output = resolve(root, 'src/lib/mcp/schemas.generated.json');

export function generateSchemas(check = false) {
  const config = ts.readConfigFile(resolve(root, 'tsconfig.json'), ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  const program = ts.createProgram([file], options);
  const checker = program.getTypeChecker();
  const declaration = program.getSourceFile(file).statements.find(n => n.name?.text === 'OperationContracts');
  const contracts = checker.getTypeAtLocation(declaration);
  const defs = Object.create(null);
  const named = new Map();
  const flags = ts.TypeFlags;
  function reference(t) {
    if (!named.has(t)) {
      const symbol = t.aliasSymbol?.name ?? t.symbol?.name;
      const base = symbol && /^\w+$/.test(symbol) && !symbol.startsWith('__') && symbol !== 'Omit' && symbol !== 'Pick' ? symbol : 'Shape';
      let name = base, n = 1;
      while (Object.hasOwn(defs, name)) name = base + (++n);
      named.set(t, name); defs[name] = null;
      defs[name] = shape(t, true);
    }
    return { $ref: '#/$defs/' + named.get(t) };
  }
  function shape(t, inline = false) {
    if (t.flags & (flags.Any | flags.Unknown)) return {};
    if (t.flags & flags.Never) return { not: {} };
    if (t.flags & flags.StringLiteral || t.flags & flags.NumberLiteral) return { const: t.value };
    if (t.flags & flags.BooleanLiteral) return { const: t.intrinsicName === 'true' };
    if (t.flags & flags.String) return { type: 'string' };
    if (t.flags & flags.Number) return { type: 'number' };
    if (t.flags & flags.Boolean) return { type: 'boolean' };
    if (t.flags & flags.Null) return { type: 'null' };
    if (t.isUnion()) {
      const parts = t.types.filter(v => !(v.flags & flags.Undefined));
      if (parts.length === 1) return shape(parts[0], inline);
      if (parts.every(v => v.isStringLiteral() || v.isNumberLiteral())) return { enum: parts.map(v => v.value) };
      if (!inline && t.aliasSymbol) return reference(t);
      return { anyOf: parts.map(v => shape(v)) };
    }
    if (checker.isArrayType(t)) return { type: 'array', items: shape(checker.getTypeArguments(t)[0]) };
    if (checker.isTupleType(t)) {
      const args = checker.getTypeArguments(t);
      const n = t.target.fixedLength;
      return { type: 'array', minItems: t.target.minLength, prefixItems: args.slice(0, n).map(v => shape(v)),
        ...(n < args.length ? { items: shape(args[n]) } : { maxItems: n }) };
    }
    if (!(t.flags & (flags.Object | flags.Intersection))) throw Error('Unsupported wire type: ' + checker.typeToString(t));
    if (!inline) return reference(t);
    const properties = Object.create(null), required = [];
    for (const prop of checker.getPropertiesOfType(t)) {
      const type = checker.getTypeOfSymbolAtLocation(prop, declaration);
      if (type.flags & flags.Undefined) continue;
      properties[prop.name] = shape(type);
      if (!(prop.flags & ts.SymbolFlags.Optional)) required.push(prop.name);
    }
    const index = checker.getIndexTypeOfType(t, ts.IndexKind.String);
    return { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: index ? shape(index) : false };
  }
  const ops = Object.create(null);
  for (const prop of checker.getPropertiesOfType(contracts)) {
    const operation = checker.getTypeOfSymbolAtLocation(prop, declaration);
    const field = name => shape(checker.getTypeOfSymbolAtLocation(operation.getProperty(name), declaration), true);
    ops[prop.name] = { inputSchema: field('input'), replySchema: field('reply') };
  }
  // One definition/operation per line keeps changes reviewable without shipping whitespace.
  const table = o => '{\n' + Object.entries(o).map(([k, v]) => '  ' + JSON.stringify(k) + ': ' + JSON.stringify(v)).join(',\n') + '\n}';
  const content = '{\n"operations": ' + table(ops) + ',\n"$defs": ' + table(defs) + '\n}\n';
  if (!check) writeFileSync(output, content);
  else if (readFileSync(output, 'utf8') !== content) throw Error('Operation schemas are stale: node src/lib/mcp/generate-schemas.mjs');
}
if (import.meta.main) generateSchemas(process.argv.includes('--check'));
