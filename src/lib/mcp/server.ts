import { utf8Bytes } from '@/lib/byteSize';
import { noStoreJson } from '@/lib/noStoreJson';
import { RELEASE } from '@/lib/release';
import { readBoundedBytes } from '@/lib/requestBody';
import { resolveResearcherActor } from '@/lib/researcherActor';
import { INTERVIEW_DEADLINE_MS } from '@/lib/providers/shared';
import { currentWorkerInvocation, type WorkerEnv } from '@/lib/runtime/workerInvocation';
import { researcherBridge } from './bridge';
import { searchOperations } from './catalog';
import { MAX_RESULT_BYTES, MAX_WALL_MS, WALL_EXCEEDED_MESSAGE, withWallDeadline } from './limits';
import { packedSkills } from './packedSkills.generated';
import { executeSandbox, type OperationCall } from './sandbox';
import { isRecord, type Fields } from './values';

export const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_BATCH = 16;
const RESULT_TOO_LARGE = 'Result exceeds 256 KiB; project, paginate, or slice in execute';
const WALL_EXCEEDED = WALL_EXCEEDED_MESSAGE;
const headers = { 'Cache-Control': 'no-store' };
const text = (value: string) => ({ content: [{ type: 'text', text: value }] });
const exceedsResultLimit = (value: string) => value.length > MAX_RESULT_BYTES || utf8Bytes(value) > MAX_RESULT_BYTES;
function toolResult(value: unknown) {
  const content = typeof value === 'string' ? value : JSON.stringify(value);
  if (exceedsResultLimit(content)) throw new Error(RESULT_TOO_LARGE);
  return text(content);
}
const string = { type: 'string' };
const object = { type: 'object', additionalProperties: true };
function tool(name: string, description: string, properties: Fields = {}, required: string[] = []) {
  return { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } };
}
const tools = [
  tool('search', 'Find researcher operations by text, namespace or write status. Resolve input/reply schema references in the returned $defs.', { query: string, category: string, writes: { type: 'boolean' } }),
  tool('execute', 'Run an async JavaScript body with args and oi.call or namespace aliases. Return JSON; logs and execution stats are captured. No imports, network, or TypeScript annotations.', { code: string, args: object }, ['code']),
  tool('call_operation', 'Call one operation from search with your personal project role.', { operation: string, input: object }, ['operation']),
  tool('list_skills', 'List the study design, analysis, Code Mode and installation guides.'),
  tool('read_skill', 'Read a packed skill as Markdown.', { slug: string }, ['slug']),
];
const skills = packedSkills.map(({ markdown: _markdown, ...summary }) => summary);
class RpcError extends Error {
  constructor(readonly code: number, message: string) { super(message); }
}
function invalidParams(): never { throw new RpcError(-32602, 'Invalid params'); }
const toolError = (message: string) => ({ ...text(exceedsResultLimit(message) ? RESULT_TOO_LARGE : message), isError: true });
async function callTool(params: Fields, call: OperationCall, batchDeadlineAt: number) {
  const descriptor = tools.find(t => t.name === params.name);
  if (!descriptor) throw new RpcError(-32602, 'Unknown tool');
  const args = params.arguments === undefined ? {} : params.arguments;
  if (!isRecord(args)) invalidParams();
  const schema = descriptor.inputSchema;
  if (Object.keys(args).some(key => !Object.hasOwn(schema.properties, key)) ||
      schema.required.some(key => !Object.hasOwn(args, key)) ||
      Object.entries(args).some(([key, v]) => {
        const { type } = schema.properties[key] as { type: string };
        return type === 'object' ? !isRecord(v) : typeof v !== type;
      })) invalidParams();
  try {
    switch (descriptor.name) {
      case 'search': return toolResult(searchOperations(args));
      case 'execute': {
        if (Date.now() >= batchDeadlineAt) return toolError(WALL_EXCEEDED);
        return toolResult(await executeSandbox(args.code as string, args.args as Fields ?? {}, call, batchDeadlineAt));
      }
      case 'call_operation': {
        const operation = args.operation as string;
        // Direct tryStudy turns run the full 60s interview deadline; batches still share one deadline.
        const toolMax = operation === 'tryStudy' ? INTERVIEW_DEADLINE_MS : MAX_WALL_MS;
        const start = Date.now();
        const deadlineAt = Math.min(batchDeadlineAt, start + toolMax);
        const budget = deadlineAt - start;
        if (budget <= 0) return toolError(WALL_EXCEEDED);
        return toolResult(await withWallDeadline(signal => call(operation, args.input as Fields ?? {}, { signal, deadlineAt }), start, budget));
      }
      case 'list_skills': return toolResult({ skills });
      case 'read_skill': {
        const skill = packedSkills.find(s => s.slug === args.slug);
        if (!skill) throw new Error('Unknown skill');
        return toolResult(skill.markdown);
      }
    }
  } catch (error) {
    return toolError(error instanceof Error ? error.message : 'Tool failed');
  }
}
async function dispatch(method: string, params: Fields, call: OperationCall, batchDeadlineAt: number) {
  switch (method) {
    case 'initialize': return {
      protocolVersion: params.protocolVersion === '2024-11-05' ? '2024-11-05' : '2025-03-26',
      capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'openinterviewer', version: RELEASE },
      instructions: 'Search for operations and their schemas, then execute JavaScript with oi and args or call_operation once. Use list_skills and read_skill for worked research workflows.',
    };
    case 'ping': return {};
    case 'tools/list': return { tools };
    case 'tools/call': return callTool(params, call, batchDeadlineAt);
    case 'resources/list': return { resources: skills.map(({ uri, name, description }) => ({ uri, name, description, mimeType: 'text/markdown' })) };
    case 'resources/read': {
      if (typeof params.uri !== 'string') invalidParams();
      const skill = packedSkills.find(s => s.uri === params.uri);
      if (!skill) throw new RpcError(-32002, 'Resource not found');
      return { contents: [{ uri: skill.uri, mimeType: 'text/markdown', text: skill.markdown }] };
    }
    default: throw new RpcError(-32601, 'Method not found');
  }
}
const failure = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });
async function message(raw: unknown, call: OperationCall, batchDeadlineAt: number) {
  if (!isRecord(raw) || raw.jsonrpc !== '2.0' || typeof raw.method !== 'string' ||
      (raw.id != null && typeof raw.id !== 'string' && !Number.isFinite(raw.id))) return failure(null, -32600, 'Invalid Request');
  const { id } = raw;
  try {
    if (raw.params !== undefined && !isRecord(raw.params)) invalidParams();
    const result = await dispatch(raw.method, raw.params ?? {}, call, batchDeadlineAt);
    return id === undefined ? null : { jsonrpc: '2.0', id, result };
  } catch (error) {
    if (id === undefined) return null;
    return error instanceof RpcError ? failure(id, error.code, error.message) : failure(id, -32603, 'Internal error');
  }
}
export async function postMcp(request: Request) {
  const env = currentWorkerInvocation()?.env ?? (process.env as WorkerEnv);
  const auth = await resolveResearcherActor(request, env, { allowBearer: true });
  if (auth.status === 'unauthenticated') return noStoreJson({ status: 'signed-out' }, 401, { 'WWW-Authenticate': 'Bearer realm="OpenInterviewer MCP"' });
  if (auth.status === 'service-token') return noStoreJson({ status: 'forbidden' }, 403);
  if (auth.status !== 'person') return noStoreJson({ status: 'unavailable' }, 503);
  // A browser origin cannot borrow a loopback persona or ambient Access sign-in.
  const origin = request.headers.get('origin');
  const expectedOrigin = currentWorkerInvocation()?.requestOrigin ?? new URL(request.url).origin;
  if (origin !== null && origin !== expectedOrigin) return noStoreJson({ status: 'forbidden' }, 403);

  const body = await readBoundedBytes(request, MAX_BODY_BYTES);
  if (!body.ok) return noStoreJson(failure(null, -32700, body.status === 413 ? 'Request body too large' : 'Parse error'), body.status);
  let value: unknown;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body.bytes)); }
  catch { return noStoreJson(failure(null, -32700, 'Parse error'), 400); }
  const batch = Array.isArray(value);
  const messages: unknown[] = Array.isArray(value) ? value : [value];
  if (!messages.length || messages.length > MAX_BATCH) return noStoreJson(failure(null, -32600, 'Batch must contain 1–16 messages'), 400);
  const call = researcherBridge(auth.actor, env);
  // One wall budget for the whole batch: later messages never extend the deadline already spent.
  const hasDirectTry = messages.some(raw => isRecord(raw) && raw.method === 'tools/call' && isRecord(raw.params) &&
    raw.params.name === 'call_operation' && isRecord(raw.params.arguments) && raw.params.arguments.operation === 'tryStudy');
  const batchDeadlineAt = Date.now() + (hasDirectTry ? INTERVIEW_DEADLINE_MS : MAX_WALL_MS);
  const responses = [];
  for (const raw of messages) {
    const reply = await message(raw, call, batchDeadlineAt);
    if (reply !== null) responses.push(reply);
  }
  if (!responses.length) return new Response(null, { status: 202, headers });
  return noStoreJson(batch ? responses : responses[0]);
}
export function methodNotAllowed() { return new Response(null, { status: 405, headers: { ...headers, Allow: 'POST' } }); }
