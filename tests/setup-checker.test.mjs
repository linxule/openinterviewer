import assert from 'node:assert/strict';
import test from 'node:test';

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CLOUDFLARE_SDK_OVERRIDE_NAMES, parseDotenv, parseJsonc, validateSetup } from '../scripts/check-setup.mjs';
import { parseJsonc as installerParseJsonc } from '../scripts/cloudflare/lib.mjs';

const secret = (character) => character.repeat(48);

test('parseDotenv extracts names without interpolating values', () => {
  assert.deepEqual(parseDotenv(`
# comment
PLAIN=value
QUOTED="value with spaces"
export EMPTY=
INLINE=value # explanation
`), {
    PLAIN: 'value',
    QUOTED: 'value with spaces',
    EMPTY: '',
    INLINE: 'value',
  });
});

const CHECKER = new URL('../scripts/check-setup.mjs', import.meta.url).pathname;
const REPO_WRANGLER = new URL('../wrangler.jsonc', import.meta.url).pathname;

function validEnv() {
  return {
    APP_BASE_URL: 'https://openinterviewer.example.workers.dev',
    ADMIN_PASSWORD: secret('a'),
    SESSION_SECRET: secret('b'),
    PARTICIPANT_TOKEN_SECRET: secret('c'),
    RATE_LIMIT_SALT: secret('d'),
    OPERATOR_TOKEN: secret('o'),
    GEMINI_API_KEY: secret('f'),
    WORKSPACE_ID: 'ws_0123456789abcdef0123456789abcdef',
    WORKSPACE_JURISDICTION: '',
    ANALYSIS_RECOVERY_EPOCH: 'ep_fedcba9876543210fedcba9876543210',
  };
}

function validWranglerConfig() {
  return {
    name: 'openinterviewer-synthetic',
    main: 'cloudflare/worker.ts',
    observability: { enabled: true, logs: { enabled: true, invocation_logs: false }, traces: { enabled: false } },
    vars: { AI_TRANSPORT: 'direct' },
    durable_objects: { bindings: [{ name: 'WORKSPACE_STORE', class_name: 'WorkspaceStore' }] },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['WorkspaceStore'] }],
    queues: {
      producers: [{ binding: 'ANALYSIS_QUEUE', queue: 'oi-analysis' }],
      consumers: [{
        queue: 'oi-analysis',
        max_batch_size: 1,
        max_concurrency: 1,
        max_retries: 3,
        retry_delay: 30,
        dead_letter_queue: 'oi-analysis-dlq',
      }],
    },
  };
}

function setupReport({ env = validEnv(), config = validWranglerConfig(), wrangler, ...rest } = {}) {
  return validateSetup({
    env,
    nodeVersion: '24.19.0',
    wrangler: wrangler === undefined ? { config } : wrangler,
    ...rest,
  });
}

function codes(report) {
  return report.checks.map((item) => item.code);
}

function errorCodes(report) {
  return report.checks.filter((item) => item.status === 'error').map((item) => item.code);
}

test('a complete setup passes', () => {
  const report = setupReport();
  assert.equal(report.ok, true, JSON.stringify(report.checks));
  assert.deepEqual(Object.keys(report).sort(), ['checks', 'ok']);
});

test('reports contain env names and never include secret values', () => {
  const leakedValue = `LEAK-${secret('x')}`;
  const report = setupReport({ env: { ...validEnv(), SESSION_SECRET: leakedValue, RATE_LIMIT_SALT: leakedValue } });
  assert.equal(report.ok, false);
  assert.equal(JSON.stringify(report).includes(leakedValue), false);
});

test('signing and rate-limit secrets must be independent', () => {
  const env = validEnv();
  env.PARTICIPANT_TOKEN_SECRET = env.SESSION_SECRET;
  assert.deepEqual(errorCodes(setupReport({ env })), ['env.secrets.duplicate.SESSION_SECRET.PARTICIPANT_TOKEN_SECRET']);
});

test('Node.js older than 24.19.0 is unsupported', () => {
  assert.deepEqual(errorCodes(setupReport({ nodeVersion: '24.15.0' })), ['node.unsupported']);
});

test('any bound key set with the default key is accepted and every bound key is checked', () => {
  const all = {
    ...validEnv(),
    ANTHROPIC_API_KEY: 'synthetic-anthropic-key-0123456789',
    OPENAI_API_KEY: 'synthetic-openai-key-0123456789',
    OPENROUTER_API_KEY: 'synthetic-openrouter-key-0123456789',
  };
  const report = setupReport({ env: all });
  assert.deepEqual(errorCodes(report), []);
  const summary = report.checks.find((item) => item.code === 'env.aiProviderKeys');
  assert.equal(summary.message, 'Provider keys bound: gemini, claude, openai, openrouter; not bound: none.');
  assert.equal(JSON.stringify(report).includes('synthetic-openai-key'), false);

  const single = setupReport();
  assert.equal(single.checks.find((item) => item.code === 'env.aiProviderKeys').message, 'Provider keys bound: gemini; not bound: claude, openai, openrouter.');

  const placeholder = setupReport({ env: { ...validEnv(), OPENAI_API_KEY: 'your-openai-key' } });
  assert.deepEqual(errorCodes(placeholder), ['env.OPENAI_API_KEY.placeholder']);

  const missingDefault = setupReport({ env: { ...all, AI_PROVIDER: 'claude', ANTHROPIC_API_KEY: undefined } });
  assert.deepEqual(errorCodes(missingDefault), ['env.AI_PROVIDER.claude']);
});

test('SDK override variables from the environment or wrangler vars are refused', () => {
  for (const name of CLOUDFLARE_SDK_OVERRIDE_NAMES) {
    for (const value of ['https://attacker.example', '']) {
      const fromEnv = setupReport({ env: { ...validEnv(), [name]: value } });
      assert.deepEqual(errorCodes(fromEnv), ['env.cloudflare.sdkOverride'], name);
      assert.equal(JSON.stringify(fromEnv).includes('attacker'), false);
    }
  }
  const config = validWranglerConfig();
  config.vars = { ...config.vars, OPENAI_LOG: 'debug', ANTHROPIC_CUSTOM_HEADERS: 'cf-aig-cache-key: x' };
  const fromVars = setupReport({ config });
  assert.deepEqual(errorCodes(fromVars), ['env.cloudflare.sdkOverride']);
  assert.match(fromVars.checks.find((item) => item.code === 'env.cloudflare.sdkOverride').message, /^Remove ANTHROPIC_CUSTOM_HEADERS, OPENAI_LOG:/);
});

test('an SDK override set only in the checking shell is reported, not refused', () => {
  // `env` is the files plus the shell; `configEnv` the files alone (what the CLI passes).
  const shell = setupReport({ env: { ...validEnv(), GOOGLE_CLOUD_PROJECT: 'my-gcloud-project', OPENAI_LOG: 'debug' }, configEnv: validEnv() });
  assert.equal(shell.ok, true, JSON.stringify(errorCodes(shell)));
  const warning = shell.checks.find((item) => item.code === 'env.cloudflare.sdkOverride.shell');
  assert.equal(warning.status, 'warn');
  assert.match(warning.message, /^OPENAI_LOG, GOOGLE_CLOUD_PROJECT are set only in the shell running this check/);
  assert.equal(JSON.stringify(shell).includes('my-gcloud-project'), false);

  const fromFile = setupReport({ env: { ...validEnv(), GOOGLE_CLOUD_PROJECT: 'p' }, configEnv: { ...validEnv(), GOOGLE_CLOUD_PROJECT: 'p' } });
  assert.deepEqual(errorCodes(fromFile), ['env.cloudflare.sdkOverride']);
  assert.equal(fromFile.checks.some((item) => item.code === 'env.cloudflare.sdkOverride.shell'), false);

  const config = validWranglerConfig();
  config.vars = { ...config.vars, GOOGLE_CLOUD_PROJECT: 'p' };
  const fromVars = setupReport({ config, configEnv: validEnv() });
  assert.deepEqual(errorCodes(fromVars), ['env.cloudflare.sdkOverride']);
});

test('the CLI without --env-file ignores the shell for SDK overrides and names it', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'oi-setup-shell-'));
  try {
    fs.writeFileSync(path.join(directory, '.env'), Object.entries(validEnv()).map(([name, value]) => `${name}=${value}`).join('\n'));
    fs.writeFileSync(path.join(directory, 'wrangler.jsonc'), JSON.stringify(validWranglerConfig()));
    const run = (extraEnv) => spawnSync(process.execPath, [CHECKER, '--json'], {
      cwd: directory,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, ...extraEnv },
    });

    const shell = run({ GOOGLE_CLOUD_PROJECT: 'operator-gcloud-project' });
    assert.equal(shell.status, 0, shell.stdout + shell.stderr);
    const report = JSON.parse(shell.stdout);
    assert.equal(report.checks.find((item) => item.code === 'env.cloudflare.sdkOverride.shell').status, 'warn');
    assert.equal(shell.stdout.includes('operator-gcloud-project'), false);

    fs.appendFileSync(path.join(directory, '.env'), '\nGOOGLE_CLOUD_PROJECT=declared-in-file\n');
    const declared = run({});
    assert.equal(declared.status, 1, declared.stdout + declared.stderr);
    assert.deepEqual(JSON.parse(declared.stdout).checks.filter((item) => item.status === 'error').map((item) => item.code), ['env.cloudflare.sdkOverride']);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('AI_TRANSPORT accepts only direct and cloudflare-gateway', () => {
  for (const value of ['gateway', 'grpc']) {
    const report = setupReport({ env: { ...validEnv(), AI_TRANSPORT: value } });
    assert.deepEqual(errorCodes(report), ['env.AI_TRANSPORT.invalid'], value);
    assert.equal(JSON.stringify(report).includes(value === 'grpc' ? 'grpc' : '"gateway"'), false);
  }
});

const CF_GATEWAY = {
  AI_TRANSPORT: 'cloudflare-gateway',
  CF_AI_GATEWAY_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
  CF_AI_GATEWAY_ID: 'oi-example',
  CF_AI_GATEWAY_TOKEN: secret('g'),
};

test('the AI Gateway transport is accepted with valid identifiers and a Run token', () => {
  const report = setupReport({ env: { ...validEnv(), ...CF_GATEWAY } });
  assert.equal(report.ok, true, JSON.stringify(report.checks));
  assert.equal(codes(report).includes('env.cloudflare.gateway.valid'), true);
  assert.match(report.checks.find((item) => item.code === 'env.AI_TRANSPORT.valid').message, /cloudflare-gateway/);
  assert.equal(JSON.stringify(report).includes(CF_GATEWAY.CF_AI_GATEWAY_TOKEN), false);
});

test('the AI Gateway transport refuses malformed identifiers, a missing or weak token and a shared token', () => {
  const cases = [
    [{ CF_AI_GATEWAY_ACCOUNT_ID: 'acct' }, 'env.CF_AI_GATEWAY_ACCOUNT_ID.invalid'],
    [{ CF_AI_GATEWAY_ID: 'default' }, 'env.CF_AI_GATEWAY_ID.invalid'],
    [{ CF_AI_GATEWAY_ID: 'Bad/Id' }, 'env.CF_AI_GATEWAY_ID.invalid'],
    [{ CF_AI_GATEWAY_TOKEN: undefined }, 'env.CF_AI_GATEWAY_TOKEN.missing'],
    [{ CF_AI_GATEWAY_TOKEN: 'short' }, 'env.CF_AI_GATEWAY_TOKEN.weak'],
    [{ CF_AI_GATEWAY_TOKEN: 'your-ai-gateway-run-token-placeholder-value' }, 'env.CF_AI_GATEWAY_TOKEN.placeholder'],
  ];
  for (const [override, code] of cases) {
    const env = { ...validEnv(), ...CF_GATEWAY, ...override };
    for (const [name, value] of Object.entries(override)) if (value === undefined) delete env[name];
    assert.deepEqual(errorCodes(setupReport({ env })), [code], code);
  }
  const shared = setupReport({ env: { ...validEnv(), ...CF_GATEWAY, CF_AI_GATEWAY_TOKEN: secret('f') } });
  assert.deepEqual(errorCodes(shared), ['env.CF_AI_GATEWAY_TOKEN.independent']);
});

test('gateway identifiers without the gateway transport are refused; a bound token on direct is allowed', () => {
  const identifiers = setupReport({ env: { ...validEnv(), CF_AI_GATEWAY_ID: 'oi-example' } });
  assert.deepEqual(errorCodes(identifiers), ['env.cloudflare.gatewayWithoutTransport']);
  const token = setupReport({ env: { ...validEnv(), CF_AI_GATEWAY_TOKEN: secret('g') } });
  assert.equal(token.ok, true, JSON.stringify(token.checks));
});

test('the Run token must be a secret, never a wrangler var', () => {
  const config = validWranglerConfig();
  config.vars = { ...config.vars, CF_AI_GATEWAY_TOKEN: secret('g') };
  const report = setupReport({ config });
  assert.equal(errorCodes(report).includes('wrangler.vars.CF_AI_GATEWAY_TOKEN.secret'), true);
});

test('the selected provider key is required', () => {
  const env = validEnv();
  env.AI_PROVIDER = 'openai';
  assert.deepEqual(errorCodes(setupReport({ env })), ['env.AI_PROVIDER.openai']);

  for (const [provider, keyName] of [
    ['gemini', 'GEMINI_API_KEY'],
    ['claude', 'ANTHROPIC_API_KEY'],
    ['openai', 'OPENAI_API_KEY'],
    ['openrouter', 'OPENROUTER_API_KEY'],
  ]) {
    const single = validEnv();
    delete single.GEMINI_API_KEY;
    single.AI_PROVIDER = provider;
    single[keyName] = secret('p');
    const report = setupReport({ env: single });
    assert.equal(report.ok, true, `${provider}: ${JSON.stringify(report.checks)}`);
  }

  const unknown = setupReport({ env: { ...validEnv(), AI_PROVIDER: 'constructor' } });
  assert.deepEqual(errorCodes(unknown), ['env.AI_PROVIDER.invalid']);
});

test('placeholder and reused credentials are rejected', () => {
  const placeholder = setupReport({
    env: { ...validEnv(), SESSION_SECRET: 'change-me-change-me-change-me-change-me', GEMINI_API_KEY: 'your-gemini-key' },
  });
  assert.deepEqual(errorCodes(placeholder).sort(), ['env.GEMINI_API_KEY.placeholder', 'env.SESSION_SECRET.placeholder']);

  const env = validEnv();
  env.ADMIN_PASSWORD = env.SESSION_SECRET;
  const reused = setupReport({ env });
  assert.deepEqual(errorCodes(reused), ['env.secrets.duplicate.ADMIN_PASSWORD.SESSION_SECRET']);

  const weak = setupReport({ env: { ...validEnv(), ADMIN_PASSWORD: 'short-password' } });
  assert.deepEqual(errorCodes(weak), ['env.ADMIN_PASSWORD.short']);
});

test('an ADMIN_PASSWORD whose sign-in body exceeds 1 KiB is refused, like readiness', () => {
  for (const [shape, longest, onePast] of [
    ['ASCII', 'a'.repeat(1_009), 'a'.repeat(1_010)],
    ['three-byte', '€'.repeat(336), '€'.repeat(337)],
    ['JSON-escaped', '"'.repeat(504), '"'.repeat(505)],
  ]) {
    const accepted = setupReport({ env: { ...validEnv(), ADMIN_PASSWORD: longest } });
    assert.equal(accepted.ok, true, `${shape}: ${JSON.stringify(errorCodes(accepted))}`);
    const refused = setupReport({ env: { ...validEnv(), ADMIN_PASSWORD: onePast } });
    assert.deepEqual(errorCodes(refused), ['env.ADMIN_PASSWORD.too_long'], shape);
    assert.equal(codes(refused).includes('env.ADMIN_PASSWORD.present'), false, shape);
    const { message } = refused.checks.find((item) => item.code === 'env.ADMIN_PASSWORD.too_long');
    assert.match(message, /1024 bytes \(at most 1009 ASCII characters/);
    assert.equal(message.includes(onePast), false, 'the message never contains the value');
  }
});

test('OPERATOR_TOKEN is optional but, when set, must be a strong independent credential', () => {
  const env = validEnv();
  delete env.OPERATOR_TOKEN;
  const missing = setupReport({ env });
  assert.equal(missing.ok, true, JSON.stringify(missing.checks));
  assert.deepEqual(
    missing.checks.filter((item) => item.code === 'env.OPERATOR_TOKEN.missing').map((item) => item.status),
    ['warn'],
  );
  assert.equal(codes(setupReport()).includes('env.OPERATOR_TOKEN.present'), true);

  const placeholder = setupReport({ env: { ...validEnv(), OPERATOR_TOKEN: 'replace-me-operator-token-0000000000000' } });
  assert.deepEqual(errorCodes(placeholder), ['env.OPERATOR_TOKEN.placeholder']);

  const short = setupReport({ env: { ...validEnv(), OPERATOR_TOKEN: 'o'.repeat(31) } });
  assert.deepEqual(errorCodes(short), ['env.OPERATOR_TOKEN.short']);

  for (const name of ['ADMIN_PASSWORD', 'SESSION_SECRET', 'PARTICIPANT_TOKEN_SECRET', 'RATE_LIMIT_SALT']) {
    const reused = validEnv();
    reused.OPERATOR_TOKEN = reused[name];
    assert.deepEqual(errorCodes(setupReport({ env: reused })), [`env.secrets.duplicate.${name}.OPERATOR_TOKEN`], name);
  }
});

test('WORKSPACE_BOOTSTRAP accepts only empty, open or recovery and warns while set', () => {
  for (const value of ['yes-please', 'OPEN', ' open', 'true']) {
    const report = setupReport({ env: { ...validEnv(), WORKSPACE_BOOTSTRAP: value } });
    assert.deepEqual(errorCodes(report), ['env.WORKSPACE_BOOTSTRAP.invalid'], JSON.stringify(value));
    assert.equal(JSON.stringify(report).includes('yes-please'), false);
  }
  for (const value of ['open', 'recovery']) {
    const report = setupReport({ env: { ...validEnv(), WORKSPACE_BOOTSTRAP: value } });
    assert.equal(report.ok, true, value);
    assert.deepEqual(
      report.checks.filter((item) => item.code.startsWith('env.WORKSPACE_BOOTSTRAP')).map((item) => [item.status, item.code]),
      [['warn', 'env.WORKSPACE_BOOTSTRAP.active']],
      value,
    );
  }
  const config = validWranglerConfig();
  config.vars.WORKSPACE_BOOTSTRAP = 'yes-please';
  assert.deepEqual(errorCodes(setupReport({ config })), ['env.WORKSPACE_BOOTSTRAP.invalid']);
  config.vars.WORKSPACE_BOOTSTRAP = '';
  assert.equal(codes(setupReport({ config })).some((code) => code.startsWith('env.WORKSPACE_BOOTSTRAP')), false);
});

test('workspace identity, epoch and jurisdiction formats are validated', () => {
  const cases = [
    [{ WORKSPACE_ID: undefined }, 'env.WORKSPACE_ID.missing'],
    [{ WORKSPACE_ID: 'ws_ABCDEF' }, 'env.WORKSPACE_ID.invalid'],
    [{ WORKSPACE_ID: ' ws_0123456789abcdef0123456789abcdef' }, 'env.WORKSPACE_ID.invalid'],
    [{ ANALYSIS_RECOVERY_EPOCH: undefined }, 'env.ANALYSIS_RECOVERY_EPOCH.missing'],
    [{ ANALYSIS_RECOVERY_EPOCH: 'ep_1' }, 'env.ANALYSIS_RECOVERY_EPOCH.invalid'],
    [{ WORKSPACE_JURISDICTION: 'EU' }, 'env.WORKSPACE_JURISDICTION.invalid'],
    [{ WORKSPACE_JURISDICTION: 'us' }, 'env.WORKSPACE_JURISDICTION.invalid'],
  ];
  for (const [overrides, expected] of cases) {
    const env = { ...validEnv(), ...overrides };
    for (const [name, value] of Object.entries(overrides)) if (value === undefined) delete env[name];
    assert.deepEqual(errorCodes(setupReport({ env })), [expected], JSON.stringify(overrides));
  }
  for (const jurisdiction of ['eu', 'fedramp', undefined]) {
    const env = { ...validEnv(), WORKSPACE_JURISDICTION: jurisdiction };
    if (jurisdiction === undefined) delete env.WORKSPACE_JURISDICTION;
    assert.equal(setupReport({ env }).ok, true, String(jurisdiction));
  }
});

test('APP_BASE_URL must be a public HTTPS origin', () => {
  const cases = [
    ['http://localhost:8787', 'env.APP_BASE_URL.protocol'],
    ['http://openinterviewer.example', 'env.APP_BASE_URL.protocol'],
    ['https://localhost', 'env.APP_BASE_URL.local'],
    ['https://localhost.', 'env.APP_BASE_URL.local'],
    ['https://app.localhost', 'env.APP_BASE_URL.local'],
    ['https://127.0.0.1', 'env.APP_BASE_URL.local'],
    ['https://127.0.0.2', 'env.APP_BASE_URL.local'],
    ['https://[::1]', 'env.APP_BASE_URL.local'],
    ['https://[::ffff:127.0.0.1]', 'env.APP_BASE_URL.local'],
    ['https://user:pass@openinterviewer.example', 'env.APP_BASE_URL.origin'],
    ['https://openinterviewer.example/path', 'env.APP_BASE_URL.origin'],
    ['not a url', 'env.APP_BASE_URL.invalid'],
    [undefined, 'env.APP_BASE_URL.missing'],
  ];
  for (const [value, expected] of cases) {
    const env = { ...validEnv(), APP_BASE_URL: value };
    if (value === undefined) delete env.APP_BASE_URL;
    const report = setupReport({ env });
    assert.deepEqual(errorCodes(report), [expected], String(value));
    if (value) assert.equal(JSON.stringify(report).includes(value), false);
  }
});

test('Wrangler configuration must declare the SQLite store and analysis queue contract', () => {
  const mutate = (change) => {
    const config = validWranglerConfig();
    change(config);
    return errorCodes(setupReport({ config }));
  };
  assert.deepEqual(mutate((c) => { c.durable_objects.bindings = []; }), ['wrangler.WORKSPACE_STORE.missing']);
  assert.deepEqual(mutate((c) => { c.durable_objects.bindings[0].script_name = 'other'; }), ['wrangler.WORKSPACE_STORE.external']);
  assert.deepEqual(mutate((c) => { c.migrations = [{ tag: 'v1', new_classes: ['WorkspaceStore'] }]; }), ['wrangler.WORKSPACE_STORE.sqlite']);
  assert.deepEqual(mutate((c) => { c.migrations = []; }), ['wrangler.WORKSPACE_STORE.sqlite']);
  assert.deepEqual(
    mutate((c) => { c.migrations.push({ tag: 'v2', deleted_classes: ['WorkspaceStore'] }); }),
    ['wrangler.WORKSPACE_STORE.sqlite'],
  );
  assert.deepEqual(mutate((c) => { c.queues.producers = []; }), ['wrangler.ANALYSIS_QUEUE.producer.missing']);
  assert.deepEqual(mutate((c) => { c.queues.consumers[0].queue = 'other-queue'; }), ['wrangler.ANALYSIS_QUEUE.consumer.missing']);
  assert.deepEqual(
    mutate((c) => { c.queues.consumers.push({ ...c.queues.consumers[0] }); }),
    ['wrangler.ANALYSIS_QUEUE.consumer.duplicate'],
  );
  for (const [field, wrong] of [
    ['max_batch_size', 10],
    ['max_concurrency', undefined],
    ['max_retries', 5],
    ['retry_delay', '30'],
  ]) {
    assert.deepEqual(
      mutate((c) => { c.queues.consumers[0][field] = wrong; }),
      [`wrangler.ANALYSIS_QUEUE.consumer.${field}`],
      field,
    );
  }
  assert.deepEqual(
    mutate((c) => { delete c.queues.consumers[0].dead_letter_queue; }),
    ['wrangler.ANALYSIS_QUEUE.consumer.dead_letter_queue'],
  );
  assert.deepEqual(
    mutate((c) => { c.queues.consumers[0].dead_letter_queue = 'oi-analysis'; }),
    ['wrangler.ANALYSIS_QUEUE.consumer.dead_letter_queue'],
  );
});

test('Wrangler vars never carry secrets', () => {
  const config = validWranglerConfig();
  config.vars.SESSION_SECRET = 'LEAKED-plaintext-session-secret-value-0000';
  config.vars.OPENAI_API_KEY = 'LEAKED-plaintext-provider-key';
  config.vars.OPERATOR_TOKEN = 'LEAKED-plaintext-operator-token-value-00000';
  const report = setupReport({ config });
  assert.deepEqual(errorCodes(report).sort(), [
    'wrangler.vars.OPENAI_API_KEY.secret',
    'wrangler.vars.OPERATOR_TOKEN.secret',
    'wrangler.vars.SESSION_SECRET.secret',
  ]);
  assert.equal(JSON.stringify(report).includes('LEAKED'), false);
});

test('ANALYSIS_RECOVERY_EPOCH must be a secret binding so rollback cannot restore an older epoch', () => {
  const env = validEnv();
  const config = validWranglerConfig();
  config.vars.ANALYSIS_RECOVERY_EPOCH = env.ANALYSIS_RECOVERY_EPOCH;
  delete env.ANALYSIS_RECOVERY_EPOCH;
  assert.deepEqual(errorCodes(setupReport({ env, config })), ['wrangler.vars.ANALYSIS_RECOVERY_EPOCH.secret']);
});

test('Wrangler vars supply non-secret configuration and local env overrides them', () => {
  const env = validEnv();
  const config = validWranglerConfig();
  config.vars.WORKSPACE_ID = env.WORKSPACE_ID;
  delete env.WORKSPACE_ID;
  assert.equal(setupReport({ env, config }).ok, true);

  config.vars.APP_BASE_URL = '';
  assert.equal(setupReport({ env, config }).ok, true);
  delete env.APP_BASE_URL;
  assert.deepEqual(errorCodes(setupReport({ env, config })), ['env.APP_BASE_URL.missing']);
});

test('Wrangler observability must not capture participant URLs', () => {
  const invocationLogs = validWranglerConfig();
  delete invocationLogs.observability.logs.invocation_logs;
  assert.deepEqual(errorCodes(setupReport({ config: invocationLogs })), ['wrangler.observability.invocation_logs']);

  const inherited = validWranglerConfig();
  inherited.observability = { enabled: true };
  assert.deepEqual(errorCodes(setupReport({ config: inherited })), ['wrangler.observability.invocation_logs']);

  const traces = validWranglerConfig();
  traces.observability.traces.enabled = true;
  assert.deepEqual(errorCodes(setupReport({ config: traces })), ['wrangler.observability.traces']);

  const disabled = validWranglerConfig();
  disabled.observability = { enabled: false };
  assert.equal(setupReport({ config: disabled }).ok, true);
});

test('Wrangler must not export request URLs through Logpush or Tail Workers', () => {
  const logpush = validWranglerConfig();
  logpush.logpush = true;
  assert.deepEqual(errorCodes(setupReport({ config: logpush })), ['wrangler.logpush']);

  const tail = validWranglerConfig();
  tail.tail_consumers = [{ service: 'url-sink' }];
  assert.deepEqual(errorCodes(setupReport({ config: tail })), ['wrangler.tail_consumers']);

  const streaming = validWranglerConfig();
  streaming.streaming_tail_consumers = [{ service: 'url-sink' }];
  assert.deepEqual(errorCodes(setupReport({ config: streaming })), ['wrangler.streaming_tail_consumers']);

  const off = validWranglerConfig();
  Object.assign(off, { logpush: false, tail_consumers: [], streaming_tail_consumers: [] });
  assert.equal(setupReport({ config: off }).ok, true);
});

test('missing, invalid, unchecked and multi-environment Wrangler configurations are reported', () => {
  assert.deepEqual(errorCodes(setupReport({ wrangler: { error: 'missing' } })), ['wrangler.config.missing']);
  assert.deepEqual(errorCodes(setupReport({ wrangler: { error: 'invalid' } })), ['wrangler.config.invalid']);
  const unchecked = setupReport({ wrangler: null });
  assert.equal(unchecked.ok, true);
  assert.equal(codes(unchecked).includes('wrangler.unchecked'), true);
  const config = validWranglerConfig();
  config.env = { staging: { name: 'oi-staging' } };
  assert.equal(codes(setupReport({ config })).includes('wrangler.env.unchecked'), true);
});

test('parseJsonc strips comments and trailing commas only outside strings', () => {
  assert.deepEqual(parseJsonc(`{
    // line comment with "quotes"
    "url": "https://example.test/a//b/*c*/", /* block
    comment */ "escaped": "quote \\" // not a comment",
    "list": [1, 2,],
    "comma": ",}",
  }`), {
    url: 'https://example.test/a//b/*c*/',
    escaped: 'quote " // not a comment',
    list: [1, 2],
    comma: ',}',
  });
  assert.throws(() => parseJsonc('{ "a": 1 /* unterminated '));
  // The checker and the installer share one parser, so they read wrangler.jsonc identically.
  assert.equal(parseJsonc, installerParseJsonc);
});

test('the repository Wrangler template satisfies the binding contract', () => {
  const config = parseJsonc(fs.readFileSync(REPO_WRANGLER, 'utf8'));
  const report = setupReport({ config });
  const wranglerErrors = errorCodes(report).filter((code) => code.startsWith('wrangler.'));
  assert.deepEqual(wranglerErrors, []);
});

test('the CLI runs through a symlinked path and fails an incomplete setup there too', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'oi-setup-link-'));
  try {
    const link = path.join(directory, 'check-setup.mjs');
    fs.symlinkSync(CHECKER, link);
    const result = spawnSync(process.execPath, [link, '--json'], {
      cwd: directory,
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
    });
    // Node runs a linked script from its real path; an argv[1] comparison
    // skipped the check there and exited 0 with no report.
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(JSON.parse(result.stdout).ok, false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('the CLI reads .dev.vars and the default wrangler.jsonc and never prints values', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'oi-setup-check-'));
  try {
    const env = validEnv();
    fs.writeFileSync(
      path.join(directory, '.dev.vars'),
      Object.entries(env).map(([name, value]) => `${name}=${value}`).join('\n'),
    );
    fs.writeFileSync(
      path.join(directory, 'wrangler.jsonc'),
      `// synthetic\n${JSON.stringify(validWranglerConfig(), null, 2).replace(/\n}$/, ',\n}')}`,
    );
    const run = (args) => spawnSync(process.execPath, [CHECKER, ...args], {
      cwd: directory,
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
    });

    const passing = run(['--env-file', '.dev.vars', '--json']);
    assert.equal(passing.status, 0, passing.stdout + passing.stderr);
    const report = JSON.parse(passing.stdout);
    assert.equal(report.ok, true);
    assert.deepEqual(report.sources, ['.dev.vars', 'wrangler.jsonc']);
    for (const value of Object.values(env).filter((item) => item.length > 16)) {
      assert.equal(passing.stdout.includes(value), false);
    }

    const human = run(['--env-file', '.dev.vars']);
    assert.equal(human.status, 0, human.stdout + human.stderr);
    assert.match(human.stdout, /^OpenInterviewer setup check\n/);
    assert.match(human.stdout, /\nResult: ready\n$/);

    fs.rmSync(path.join(directory, 'wrangler.jsonc'));
    const missing = run(['--env-file', '.dev.vars', '--json']);
    assert.equal(missing.status, 1);
    assert.equal(JSON.parse(missing.stdout).checks.some((item) => item.code === 'wrangler.config.missing'), true);

    // The removed --target, --mode and --production flags are refused, not ignored.
    for (const flag of ['--target', '--mode', '--production']) {
      const removed = run([flag, 'cloudflare', '--env-file', '.dev.vars']);
      assert.equal(removed.status, 2, flag);
      assert.equal(removed.stderr.trim(), `Unknown argument: ${flag}`);
    }

    const unsafe = validWranglerConfig();
    Object.assign(unsafe.vars, {
      ANALYSIS_RECOVERY_EPOCH: env.ANALYSIS_RECOVERY_EPOCH,
      OPERATOR_TOKEN: 'synthetic-operator-token-in-plain-vars-000000',
      WORKSPACE_BOOTSTRAP: 'yes-please',
    });
    Object.assign(unsafe, { logpush: true, tail_consumers: [{ service: 'url-sink' }] });
    fs.writeFileSync(path.join(directory, 'wrangler.jsonc'), JSON.stringify(unsafe));
    const refused = run(['--env-file', '.dev.vars', '--json']);
    assert.equal(refused.status, 1, refused.stdout + refused.stderr);
    const refusedCodes = JSON.parse(refused.stdout).checks.filter((item) => item.status === 'error').map((item) => item.code);
    for (const code of [
      'wrangler.vars.ANALYSIS_RECOVERY_EPOCH.secret',
      'wrangler.vars.OPERATOR_TOKEN.secret',
      'wrangler.logpush',
      'wrangler.tail_consumers',
    ]) {
      assert.equal(refusedCodes.includes(code), true, code);
    }
    for (const value of ['synthetic-operator-token-in-plain-vars', env.ANALYSIS_RECOVERY_EPOCH, 'yes-please']) {
      assert.equal(refused.stdout.includes(value), false, value);
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('ANALYSIS_LANGUAGE is optional; a supported code passes and anything else is an error', () => {
  const withLanguage = (value) => setupReport({ env: { ...validEnv(), ANALYSIS_LANGUAGE: value } });
  assert.equal(withLanguage('').ok, true);
  assert.equal(withLanguage('').checks.some((item) => item.code.startsWith('env.ANALYSIS_LANGUAGE')), false);
  assert.equal(withLanguage('zh').checks.some((item) => item.code === 'env.ANALYSIS_LANGUAGE.valid' && item.status === 'pass'), true);
  for (const value of ['Chinese', 'de']) {
    assert.deepEqual(errorCodes(withLanguage(value)), ['env.ANALYSIS_LANGUAGE.invalid'], value);
  }
});
