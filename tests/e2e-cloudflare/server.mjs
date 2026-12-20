#!/usr/bin/env node
// Cloudflare production-artifact browser harness (6.0).
//
// Runs the prebuilt Worker bundle from dist/cloudflare/artifact inside local
// workerd through wrangler's createTestHarness — real OpenNext fetch, real
// Cloudflare Access RS256 verification against the JWKS fixture, real
// WorkspaceStore SQLite, real alarms and a real local Queue consumer — and
// exposes it on a fixed port for Playwright.
//
// Usage: node tests/e2e-cloudflare/server.mjs <port>

import http from 'node:http';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { scrubCredentials, scrubNotice } from '../../scripts/cloudflare/credential-env.mjs';
import {
  CLOSING_TURN,
  COMPARISON,
  CONTINUE_TURN,
  EXPLORATION,
  FOLLOWUP_STUDY,
  OPENING_TURN,
  READING,
} from './fixtureData.mjs';
import {
  ACCESS_AUD,
  ACCESS_CERTS_URL,
  OPENAI_GATEWAY_URL,
  OWNER_EMAIL,
  SERVED_MODEL,
  createSyntheticAccessIssuer,
} from '../cloudflare-restart/synthetic.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.argv[2] || 3200);
const ARTIFACT_WORKER_DIR = path.join(ROOT, 'dist/cloudflare/artifact/worker');
const CONFIG = path.join(ROOT, 'cloudflare/test/wrangler.artifact.jsonc');

const scrubbed = scrubCredentials(process.env);
if (scrubbed.length > 0) console.error(scrubNotice('cloudflare e2e server', scrubbed));

if (!existsSync(ARTIFACT_WORKER_DIR)) {
  console.error('Build the Cloudflare artifact first: npm run build:cloudflare');
  process.exit(2);
}
const { createTestHarness } = await import('wrangler');

const OPERATOR_TOKEN = 'e2e-cloudflare-operator-token-00000000000001';
const accessIssuer = createSyntheticAccessIssuer();

const QUEUED_FAILURES = {
  reject: { status: 400, error: { message: 'Synthetic rejection', type: 'invalid_request_error' } },
  'server-error': { status: 500, error: { message: 'Synthetic server error', type: 'server_error' } },
};

const fixture = {
  calls: [],
  refused: [],
  readingFailures: [],
  holdReading: false,
  heldReleases: [],
  concludeOnAnswer: true,
  inbound: [],
  rpc: [],
  lostRpcReplies: 0,
};

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function operationOf(body, raw) {
  const properties = body?.text?.format?.schema?.properties ?? {};
  if ('findings' in properties) return 'exploration';
  if ('patterns' in properties && 'divergences' in properties) return 'comparison';
  if ('summary' in properties && 'passages' in properties) return 'reading';
  if ('rationale' in properties && 'guide' in properties) return 'followup';
  if ('next' in properties && 'text' in properties) {
    return raw.includes('Nothing yet. What you write opens the interview.') ? 'opening' : 'answer';
  }
  return 'unclassified';
}

const OPENAI_CHAT_COMPLETIONS_GATEWAY_URL = OPENAI_GATEWAY_URL.replace(/\/responses$/, '/chat/completions');
const OPENAI_MODELS_GATEWAY_URL = OPENAI_GATEWAY_URL.replace(/\/responses$/, '/models');
// Four consecutive 417-byte MPEG-1 Layer III (128 kbps, 44.1 kHz) frames so FFmpegDemuxer in Chromium decodes cleanly.
const SILENT_MP3_FRAME = [0xff, 0xfb, 0x90, 0x64, ...Array(413).fill(0)];
const SILENT_MP3_BASE64 = Buffer.from([
  ...SILENT_MP3_FRAME,
  ...SILENT_MP3_FRAME,
  ...SILENT_MP3_FRAME,
  ...SILENT_MP3_FRAME,
]).toString('base64');

function extractObservations(text) {
  const idx = text.indexOf('STIMULUS OBSERVATIONS');
  if (idx === -1) return null;
  const tail = text.slice(idx);
  const end = tail.indexOf('\n\n');
  return end === -1 ? tail : tail.slice(0, end);
}

async function openAiResponse(request) {
  const raw = await request.text();
  const body = JSON.parse(raw);
  const operation = operationOf(body, raw);
  const failure = operation === 'reading' ? fixture.readingFailures.shift() : undefined;
  const inputText = typeof body.input === 'string'
    ? body.input
    : Array.isArray(body.input) && Array.isArray(body.input[0]?.content)
      ? (body.input[0].content.find((part) => part?.type === 'input_text')?.text ?? '')
      : '';
  const hasImage = Array.isArray(body.input)
    && Array.isArray(body.input[0]?.content)
    && body.input[0].content.some((part) => part?.type === 'input_image' && typeof part.image_url === 'string');
  const observations = inputText ? extractObservations(inputText) : null;
  const call = {
    operation,
    model: body.model,
    at: Date.now(),
    status: QUEUED_FAILURES[failure]?.status ?? 200,
    ...(hasImage ? { hasImage: true } : {}),
    ...(observations ? { observations } : {}),
    ...(raw.includes('SECRET_PII_') ? { leakedSecretInput: true } : {}),
  };
  fixture.calls.push(call);
  if (operation === 'reading') {
    if (fixture.holdReading) {
      await new Promise((resolve) => fixture.heldReleases.push(resolve));
    }
    if (failure) {
      const { status, error } = QUEUED_FAILURES[failure];
      return Response.json({ error }, { status });
    }
  }
  const payload = operation === 'opening'
    ? OPENING_TURN
    : operation === 'answer'
      ? (fixture.concludeOnAnswer ? CLOSING_TURN : CONTINUE_TURN)
      : operation === 'reading'
        ? READING
        : operation === 'comparison'
          ? COMPARISON
          : operation === 'exploration'
            ? EXPLORATION
            : FOLLOWUP_STUDY;
  return Response.json({
    id: 'resp_synthetic',
    object: 'response',
    created_at: 1,
    status: 'completed',
    model: SERVED_MODEL,
    output: [{
      type: 'message',
      id: 'msg_synthetic',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: JSON.stringify(payload), annotations: [] }],
    }],
    usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 },
  });
}

async function openAiSpeechResponse(request) {
  const raw = await request.text();
  const body = parseJson(raw) ?? {};
  fixture.calls.push({ operation: 'speech', model: body.model ?? 'gpt-audio-1.5', at: Date.now(), status: 200 });
  return Response.json({
    id: 'chatcmpl_speech_synthetic',
    object: 'chat.completion',
    created: 1,
    model: body.model ?? 'gpt-audio-1.5',
    choices: [{
      index: 0,
      finish_reason: 'stop',
      message: {
        role: 'assistant',
        content: null,
        audio: {
          id: 'audio_synthetic',
          expires_at: 2_000_000_000,
          data: SILENT_MP3_BASE64,
          transcript: '',
        },
      },
    }],
    usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
  });
}

const realFetch = globalThis.fetch;
let harnessOrigin = '';
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (harnessOrigin && url.origin === harnessOrigin) return realFetch(request);
  const endpoint = `${url.origin}${url.pathname}`;
  if (request.method === 'GET' && endpoint === ACCESS_CERTS_URL) return Response.json(accessIssuer.jwks);
  if (request.method === 'GET' && endpoint === OPENAI_MODELS_GATEWAY_URL) {
    return Response.json({
      object: 'list',
      data: [
        { id: 'gpt-6.2-sol', object: 'model' },
        { id: 'gpt-6-luna', object: 'model' },
        { id: SERVED_MODEL, object: 'model' },
      ],
    });
  }
  if (request.method === 'POST' && endpoint === OPENAI_GATEWAY_URL) return openAiResponse(request);
  if (request.method === 'POST' && endpoint === OPENAI_CHAT_COMPLETIONS_GATEWAY_URL) return openAiSpeechResponse(request);
  fixture.refused.push(`${request.method} ${endpoint}`);
  return new Response('refused by e2e outbound guard', { status: 599 });
};

const harness = await createTestHarness({
  workers: [{
    configPath: CONFIG,
    prebuiltWorkerDir: ARTIFACT_WORKER_DIR,
    secrets: {
      PARTICIPANT_TOKEN_SECRET: 'e2e-cloudflare-participant-secret-0000000001',
      RATE_LIMIT_SALT: 'e2e-cloudflare-rate-limit-salt-000000000001',
      OPERATOR_TOKEN,
      OPENAI_API_KEY: 'sk-e2e-cloudflare-synthetic',
      CF_AI_GATEWAY_TOKEN: 'e2e-cloudflare-ai-gateway-run-token-0000001',
    },
  }],
});
const { url: harnessUrl } = await harness.listen();
harnessOrigin = new URL(harnessUrl).origin;

async function bootstrapWorkspace() {
  if (new URL(harnessUrl).port === '9') return;
  const boot = await realFetch(new URL('/api/operator/bootstrap', harnessUrl), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${OPERATOR_TOKEN}`,
      'Cf-Access-Jwt-Assertion': accessIssuer.mintServiceAssertion(),
    },
    body: JSON.stringify({ email: OWNER_EMAIL }),
  });
  await boot.arrayBuffer();
  const named = await realFetch(new URL('/api/rpc', harnessUrl), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Cf-Access-Jwt-Assertion': accessIssuer.mintPersonAssertion(OWNER_EMAIL),
    },
    body: JSON.stringify({ method: 'setName', input: { name: 'Ana Silva' } }),
  });
  await named.arrayBuffer();
}
await bootstrapWorkspace();

function cookieMap(header) {
  const out = new Map();
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    out.set(part.slice(0, idx).trim(), decodeURIComponent(part.slice(idx + 1).trim()));
  }
  return out;
}

function isResearcherPath(pathname) {
  return pathname === '/studies' || pathname.startsWith('/studies/')
    || pathname === '/projects' || pathname.startsWith('/projects/')
    || pathname === '/installation' || pathname.startsWith('/installation/')
    || pathname === '/api/rpc'
    || pathname.startsWith('/api/providers/')
    || pathname.startsWith('/api/studies/')
    || pathname.startsWith('/api/export/')
    || pathname.startsWith('/api/installation/');
}

function control(req, res, pathname) {
  const send = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  if (pathname === '/__fixture/state') {
    return send(200, {
      calls: fixture.calls,
      refused: fixture.refused,
      pendingReadingFailures: fixture.readingFailures.length,
      heldReading: fixture.heldReleases.length,
      inbound: fixture.inbound,
      rpc: fixture.rpc,
    });
  }
  if (pathname === '/__fixture/reset') {
    Object.assign(fixture, {
      calls: [],
      refused: [],
      readingFailures: [],
      holdReading: false,
      concludeOnAnswer: true,
      inbound: [],
      rpc: [],
      lostRpcReplies: 0,
    });
    for (const release of fixture.heldReleases.splice(0)) release();
    return send(200, { ok: true });
  }
  if (pathname === '/__fixture/fail-next-reading') {
    fixture.readingFailures.push('reject');
    return send(200, { ok: true });
  }
  if (pathname === '/__fixture/server-error-next-reading') {
    fixture.readingFailures.push('server-error');
    return send(200, { ok: true });
  }
  if (pathname === '/__fixture/hold-reading') {
    fixture.holdReading = true;
    return send(200, { ok: true });
  }
  if (pathname === '/__fixture/release-reading') {
    fixture.holdReading = false;
    const released = fixture.heldReleases.splice(0);
    for (const release of released) release();
    return send(200, { released: released.length });
  }
  if (pathname === '/__fixture/continue-on-answer') {
    fixture.concludeOnAnswer = false;
    return send(200, { ok: true });
  }
  if (pathname === '/__fixture/lose-next-rpc-reply') {
    fixture.lostRpcReplies += 1;
    return send(200, { ok: true });
  }
  return send(404, { error: 'unknown fixture control' });
}

const server = http.createServer(async (req, res) => {
  const incoming = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
  if (incoming.pathname.startsWith('/__fixture/')) return control(req, res, incoming.pathname);
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined || name === 'host' || name === 'connection') continue;
    headers.set(name, Array.isArray(value) ? value.join(', ') : value);
  }
  if (headers.get('origin') === incoming.origin) {
    headers.set('origin', harnessOrigin);
  }
  const cookies = cookieMap(req.headers.cookie);

  if (incoming.pathname.startsWith('/api/operator/') && headers.get('x-oi-e2e-operator') === '1') {
    headers.delete('x-oi-e2e-operator');
    headers.set('authorization', `Bearer ${OPERATOR_TOKEN}`);
    headers.set('cf-access-jwt-assertion', accessIssuer.mintServiceAssertion());
  } else if (isResearcherPath(incoming.pathname) && !headers.has('cf-access-jwt-assertion')) {
    if (cookies.get('oi-e2e-anon') === '1') {
      // Forward without an assertion so the Worker's Access guard answers 401.
    } else if (cookies.get('oi-e2e-service') === '1') {
      headers.set('cf-access-jwt-assertion', accessIssuer.mintServiceAssertion('oi-e2e-service.access', { aud: ACCESS_AUD }));
    } else {
      const email = cookies.get('oi-e2e-email') || OWNER_EMAIL;
      headers.set('cf-access-jwt-assertion', accessIssuer.mintPersonAssertion(email));
    }
  }

  if (incoming.pathname.startsWith('/api/') || incoming.pathname.startsWith('/p/api/')) {
    fixture.inbound.push(`${req.method} ${incoming.pathname}`);
  }

  try {
    const requestBody = ['GET', 'HEAD'].includes(req.method ?? 'GET') ? undefined : Buffer.concat(chunks);
    const parsedRpc = incoming.pathname === '/api/rpc' && requestBody ? parseJson(requestBody.toString('utf8')) : null;
    const upstream = await realFetch(new URL(incoming.pathname + incoming.search, harnessUrl), {
      method: req.method,
      headers,
      body: requestBody,
      redirect: 'manual',
    });
    const outHeaders = {};
    upstream.headers.forEach((value, name) => {
      if (name === 'set-cookie' || name === 'content-encoding' || name === 'content-length' || name === 'transfer-encoding') return;
      outHeaders[name] = value;
    });
    const setCookies = upstream.headers.getSetCookie();
    if (setCookies.length > 0) outHeaders['set-cookie'] = setCookies;

    if (parsedRpc) {
      const text = await upstream.text();
      const lost = fixture.lostRpcReplies > 0 && parsedRpc.method === 'requestReading';
      if (lost) fixture.lostRpcReplies -= 1;
      fixture.rpc.push({
        method: parsedRpc.method,
        input: parsedRpc.input ?? null,
        status: upstream.status,
        reply: parseJson(text),
        replyLost: lost,
      });
      if (lost) {
        res.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ error: 'Synthetic lost acknowledgement', retryable: true }));
        return;
      }
      res.writeHead(upstream.status, outHeaders);
      res.end(text);
      return;
    }

    res.writeHead(upstream.status, outHeaders);
    if (upstream.body) {
      for await (const chunk of upstream.body) res.write(chunk);
    }
    res.end();
  } catch (error) {
    res.destroy(error instanceof Error ? error : new Error('upstream failed'));
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`cloudflare artifact e2e server ready on http://127.0.0.1:${PORT}`);
});

const shutdown = async () => {
  server.close();
  await harness.close().catch(() => {});
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
