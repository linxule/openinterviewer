// @vitest-environment node

import { afterEach, describe, expect, it } from 'vitest';

import {
  getPublicConfig,
  validateDeploymentConfig,
  workerBindingPresence,
  workspaceReadinessError,
  type WorkerBindingPresence,
} from '@/lib/deploymentConfig';
import { WORKER_INVOCATION_ACCESSOR, type WorkerInvocation } from '@/lib/runtime/workerInvocation';
import { SDK_ENV_OVERRIDE_NAMES } from '@/lib/providers/endpoint';

const ADMIN = 'synthetic-admin-password-1';
const SESSION = 'synthetic-session-secret-0123456789abcdefgh';
const PARTICIPANT = 'synthetic-participant-secret-0123456789abcd';
const SALT = 'synthetic-rate-limit-salt-0123456789abcdef';
const OPERATOR = 'synthetic-operator-token-0123456789abcdefg';
const GEMINI = 'synthetic-gemini-provider-key';
const BINDINGS: WorkerBindingPresence = { workspaceStore: true, analysisQueue: true };
const runtimeGlobals = globalThis as unknown as Record<symbol, unknown>;

function installationEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = {
    AI_TRANSPORT: 'direct',
    APP_BASE_URL: 'https://openinterviewer.example.workers.dev',
    ADMIN_PASSWORD: ADMIN,
    SESSION_SECRET: SESSION,
    PARTICIPANT_TOKEN_SECRET: PARTICIPANT,
    RATE_LIMIT_SALT: SALT,
    OPERATOR_TOKEN: OPERATOR,
    GEMINI_API_KEY: GEMINI,
    WORKSPACE_ID: 'ws_0123456789abcdef0123456789abcdef',
    WORKSPACE_JURISDICTION: '',
    WORKSPACE_BOOTSTRAP: '',
    ANALYSIS_RECOVERY_EPOCH: 'ep_fedcba9876543210fedcba9876543210',
    ...overrides,
  };
  for (const key of Object.keys(env)) {
    if (env[key] === undefined) delete env[key];
  }
  return env as NodeJS.ProcessEnv;
}

function installInvocation(env: Record<string, unknown>): void {
  const invocation: WorkerInvocation = { env, identity: null, source: 'fetch' };
  runtimeGlobals[WORKER_INVOCATION_ACCESSOR] = () => invocation;
}

afterEach(() => {
  delete runtimeGlobals[WORKER_INVOCATION_ACCESSOR];
});

describe('deployment configuration validation', () => {
  it('accepts a complete configuration', () => {
    expect(validateDeploymentConfig(installationEnv(), BINDINGS)).toEqual([]);
    expect(getPublicConfig(installationEnv(), BINDINGS)).toEqual({ aiTransport: 'direct', ready: true, errors: [] });
  });

  it('accepts absent transport, eu and fedramp jurisdictions and extra provider keys', () => {
    expect(getPublicConfig(installationEnv({ AI_TRANSPORT: undefined }), BINDINGS).ready).toBe(true);
    expect(getPublicConfig(installationEnv({ WORKSPACE_JURISDICTION: 'eu' }), BINDINGS).ready).toBe(true);
    expect(getPublicConfig(installationEnv({ WORKSPACE_JURISDICTION: 'fedramp' }), BINDINGS).ready).toBe(true);
    expect(getPublicConfig(installationEnv({ WORKSPACE_JURISDICTION: undefined }), BINDINGS).ready).toBe(true);
    expect(getPublicConfig(installationEnv({
      OPENAI_API_KEY: 'synthetic-openai-key',
      ANTHROPIC_API_KEY: 'synthetic-anthropic-key',
    }), BINDINGS).ready).toBe(true);
  });

  it.each(['gateway', 'grpc', 'Direct'])('refuses AI_TRANSPORT=%j before validating anything else', (value) => {
    // Invalid secrets too: only the transport error is reported.
    const view = getPublicConfig(installationEnv({ AI_TRANSPORT: value, SESSION_SECRET: 'short' }), BINDINGS);
    expect(view).toEqual({ aiTransport: null, ready: false, errors: ['invalid_ai_transport'] });
  });

  it.each([
    [undefined, 'missing_app_base_url'],
    ['http://openinterviewer.example.workers.dev', 'insecure_app_base_url'],
    ['https://localhost', 'insecure_app_base_url'],
    ['https://127.0.0.1', 'insecure_app_base_url'],
    ['https://[::1]', 'insecure_app_base_url'],
    ['https://preview.localhost', 'insecure_app_base_url'],
    ['https://user:pass@openinterviewer.example', 'invalid_app_base_url'],
    ['https://openinterviewer.example/app', 'invalid_app_base_url'],
    ['https://openinterviewer.example/?q=1', 'invalid_app_base_url'],
    ['https://openinterviewer.example/#fragment', 'invalid_app_base_url'],
    ['not a url', 'invalid_app_base_url'],
  ])('rejects APP_BASE_URL %j with %s regardless of NODE_ENV', (value, error) => {
    for (const NODE_ENV of [undefined, 'development', 'production']) {
      expect(validateDeploymentConfig(installationEnv({ APP_BASE_URL: value, NODE_ENV }), BINDINGS))
        .toEqual([error]);
    }
  });

  it('requires the administrator password and independent secrets', () => {
    expect(validateDeploymentConfig(installationEnv({ ADMIN_PASSWORD: undefined }), BINDINGS))
      .toEqual(['missing_admin_password']);
    expect(validateDeploymentConfig(installationEnv({ ADMIN_PASSWORD: 'short-password' }), BINDINGS))
      .toEqual(['weak_admin_password']);
    expect(validateDeploymentConfig(installationEnv({ SESSION_SECRET: undefined }), BINDINGS))
      .toEqual(['missing_session_secret']);
    expect(validateDeploymentConfig(installationEnv({ PARTICIPANT_TOKEN_SECRET: 'x'.repeat(31) }), BINDINGS))
      .toEqual(['weak_participant_token_secret']);
    expect(validateDeploymentConfig(installationEnv({ RATE_LIMIT_SALT: '' }), BINDINGS))
      .toEqual(['missing_rate_limit_salt']);
  });

  it.each([
    ['1,009 ASCII characters (a 1,024-byte body)', 'a'.repeat(1_009), []],
    ['1,010 ASCII characters (a 1,025-byte body)', 'a'.repeat(1_010), ['admin_password_too_long']],
    ['342 three-byte characters', '€'.repeat(342), ['admin_password_too_long']],
    ['505 characters JSON must escape', '"'.repeat(505), ['admin_password_too_long']],
  ])('refuses an ADMIN_PASSWORD whose sign-in body cannot fit the 1 KiB bound: %s', (_label, password, errors) => {
    expect(validateDeploymentConfig(installationEnv({ ADMIN_PASSWORD: password }), BINDINGS)).toEqual(errors);
  });

  it('reports an unusable password on the public readiness view like any other configuration error', () => {
    const config = getPublicConfig(installationEnv({ ADMIN_PASSWORD: 'a'.repeat(1_010) }), BINDINGS);
    expect(config).toMatchObject({ ready: false, errors: ['admin_password_too_long'] });
  });

  it.each([
    ['SESSION_SECRET', 'PARTICIPANT_TOKEN_SECRET'],
    ['SESSION_SECRET', 'RATE_LIMIT_SALT'],
    ['PARTICIPANT_TOKEN_SECRET', 'RATE_LIMIT_SALT'],
    ['SESSION_SECRET', 'ADMIN_PASSWORD'],
    ['OPERATOR_TOKEN', 'ADMIN_PASSWORD'],
    ['OPERATOR_TOKEN', 'SESSION_SECRET'],
    ['OPERATOR_TOKEN', 'PARTICIPANT_TOKEN_SECRET'],
    ['OPERATOR_TOKEN', 'RATE_LIMIT_SALT'],
  ])('rejects %s reused as %s', (source, reused) => {
    const env = installationEnv();
    env[reused] = env[source];
    expect(validateDeploymentConfig(env, BINDINGS)).toEqual(['secrets_not_independent']);
  });

  it.each([
    ['ADMIN_PASSWORD', 'change-me-to-a-long-password'],
    ['SESSION_SECRET', 'replace_me_with_32_random_bytes_value!!'],
    ['PARTICIPANT_TOKEN_SECRET', 'your-participant-token-secret-goes-here'],
    ['RATE_LIMIT_SALT', 'example-rate-limit-salt-0123456789abcdef'],
    ['OPERATOR_TOKEN', 'replace-me-operator-token-0123456789abcdef'],
    ['GEMINI_API_KEY', 'TODO'],
    ['GEMINI_API_KEY', 'secret'],
  ])('rejects the template placeholder in %s', (name, value) => {
    const view = getPublicConfig(installationEnv({ [name]: value }), BINDINGS);
    expect(view.ready).toBe(false);
    expect(view.errors).toEqual(['placeholder_secret']);
    if (value.length > 8) expect(JSON.stringify(view)).not.toContain(value);
  });

  it('treats OPERATOR_TOKEN as optional for readiness but rejects a weak configured token', () => {
    expect(validateDeploymentConfig(installationEnv({ OPERATOR_TOKEN: undefined }), BINDINGS)).toEqual([]);
    expect(validateDeploymentConfig(installationEnv({ OPERATOR_TOKEN: '' }), BINDINGS)).toEqual([]);
    const view = getPublicConfig(installationEnv({ OPERATOR_TOKEN: 'LEAK-operator-token' }), BINDINGS);
    expect(view).toMatchObject({ ready: false, errors: ['weak_operator_token'] });
    expect(JSON.stringify(view)).not.toContain('LEAK');
  });

  it('reports one placeholder error for several placeholders', () => {
    expect(validateDeploymentConfig(installationEnv({
      SESSION_SECRET: 'changeme-changeme-changeme-changeme',
      RATE_LIMIT_SALT: 'change me please rate limit salt value',
    }), BINDINGS)).toEqual(['placeholder_secret']);
  });

  it('requires the selected provider key and never substitutes another provider', () => {
    expect(validateDeploymentConfig(installationEnv({
      GEMINI_API_KEY: undefined,
      OPENAI_API_KEY: 'synthetic-openai-key',
    }), BINDINGS)).toEqual(['missing_ai_provider_key']);
    expect(validateDeploymentConfig(installationEnv({
      AI_PROVIDER: 'openai',
      GEMINI_API_KEY: undefined,
      OPENAI_API_KEY: 'synthetic-openai-key',
    }), BINDINGS)).toEqual([]);
    expect(validateDeploymentConfig(installationEnv({
      AI_PROVIDER: 'claude',
      ANTHROPIC_API_KEY: undefined,
    }), BINDINGS)).toEqual(['missing_ai_provider_key']);
    expect(validateDeploymentConfig(installationEnv({ AI_PROVIDER: 'openrouter', OPENROUTER_API_KEY: 'k'.repeat(20) }), BINDINGS))
      .toEqual([]);
    expect(validateDeploymentConfig(installationEnv({ AI_PROVIDER: 'mistral' }), BINDINGS))
      .toEqual(['invalid_ai_provider']);
    expect(validateDeploymentConfig(installationEnv({ AI_PROVIDER: 'toString' }), BINDINGS))
      .toEqual(['invalid_ai_provider']);
  });

  it('accepts any bound subset of the four keys that includes the default provider key', () => {
    const allKeys = {
      GEMINI_API_KEY: GEMINI,
      ANTHROPIC_API_KEY: 'synthetic-anthropic-provider-key',
      OPENAI_API_KEY: 'synthetic-openai-provider-key',
      OPENROUTER_API_KEY: 'synthetic-openrouter-provider-key',
    };
    expect(validateDeploymentConfig(installationEnv(allKeys), BINDINGS)).toEqual([]);
    expect(validateDeploymentConfig(installationEnv({ ...allKeys, AI_PROVIDER: 'openrouter' }), BINDINGS)).toEqual([]);
    expect(validateDeploymentConfig(installationEnv({ ...allKeys, AI_PROVIDER: 'claude', ANTHROPIC_API_KEY: undefined }), BINDINGS))
      .toEqual(['missing_ai_provider_key']);
  });

  it.each(['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY'])(
    'holds a bound non-default key (%s) to the placeholder rule',
    (name) => {
      const view = getPublicConfig(installationEnv({ [name]: 'your-provider-key-here' }), BINDINGS);
      expect(view).toMatchObject({ ready: false, errors: ['placeholder_secret'] });
      expect(JSON.stringify(view)).not.toContain('your-provider-key-here');
    },
  );

  it.each(SDK_ENV_OVERRIDE_NAMES)('refuses the SDK override variable %s, whatever its value', (name) => {
    for (const value of ['https://attacker.example', '']) {
      const view = getPublicConfig(installationEnv({ [name]: value }), BINDINGS);
      expect(view).toMatchObject({ ready: false, errors: ['provider_sdk_env_override'] });
      expect(JSON.stringify(view)).not.toContain('attacker');
      expect(JSON.stringify(view)).not.toContain(name);
    }
  });

  describe('Cloudflare AI Gateway transport', () => {
    const GATEWAY = {
      AI_TRANSPORT: 'cloudflare-gateway',
      CF_AI_GATEWAY_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
      CF_AI_GATEWAY_ID: 'oi-example',
      CF_AI_GATEWAY_TOKEN: 'synthetic-ai-gateway-run-token-0123456789',
    };

    it('is ready with valid identifiers and an independent Run token, and reports the transport', () => {
      const view = getPublicConfig(installationEnv(GATEWAY), BINDINGS);
      expect(view).toMatchObject({ ready: true, errors: [], aiTransport: 'cloudflare-gateway' });
      expect(JSON.stringify(view)).not.toContain(GATEWAY.CF_AI_GATEWAY_TOKEN);
      expect(JSON.stringify(view)).not.toContain(GATEWAY.CF_AI_GATEWAY_ACCOUNT_ID);
    });

    it.each<[string, Record<string, string | undefined>, string]>([
      ['a malformed account ID', { CF_AI_GATEWAY_ACCOUNT_ID: 'not-an-account' }, 'invalid_cf_ai_gateway_account_id'],
      ['the default gateway', { CF_AI_GATEWAY_ID: 'default' }, 'invalid_cf_ai_gateway_id'],
      ['a missing Run token', { CF_AI_GATEWAY_TOKEN: undefined }, 'missing_cf_ai_gateway_token'],
      ['a short Run token', { CF_AI_GATEWAY_TOKEN: 'short-token' }, 'weak_cf_ai_gateway_token'],
    ])('refuses %s', (_label, override, error) => {
      const view = getPublicConfig(installationEnv({ ...GATEWAY, ...override }), BINDINGS);
      expect(view).toMatchObject({ ready: false, errors: [error], aiTransport: 'cloudflare-gateway' });
    });

    it('refuses gateway identifiers on direct transport, but allows a bound token there', () => {
      expect(validateDeploymentConfig(installationEnv({ CF_AI_GATEWAY_ID: 'oi-example' }), BINDINGS))
        .toEqual(['cf_ai_gateway_config_without_transport']);
      expect(validateDeploymentConfig(installationEnv({ CF_AI_GATEWAY_ACCOUNT_ID: GATEWAY.CF_AI_GATEWAY_ACCOUNT_ID }), BINDINGS))
        .toEqual(['cf_ai_gateway_config_without_transport']);
      expect(validateDeploymentConfig(installationEnv({ CF_AI_GATEWAY_TOKEN: GATEWAY.CF_AI_GATEWAY_TOKEN }), BINDINGS)).toEqual([]);
    });

    it.each([
      ['the session secret', SESSION],
      ['the administrator password', ADMIN],
      ['the operator token', OPERATOR],
      ['the default provider key', GEMINI],
    ])('requires a Run token independent of %s', (_label, value) => {
      const env = installationEnv({ ...GATEWAY, CF_AI_GATEWAY_TOKEN: value });
      const errors = validateDeploymentConfig(env, BINDINGS);
      expect(errors).toContain('secrets_not_independent');
      expect(JSON.stringify(getPublicConfig(env, BINDINGS))).not.toContain(value);
    });

    it('requires a Run token independent of a bound non-default provider key', () => {
      const key = 'synthetic-openrouter-provider-key-0123';
      expect(validateDeploymentConfig(installationEnv({ ...GATEWAY, OPENROUTER_API_KEY: key, CF_AI_GATEWAY_TOKEN: key }), BINDINGS))
        .toEqual(['secrets_not_independent']);
    });

    it('holds the Run token to the placeholder rule', () => {
      const view = getPublicConfig(installationEnv({ ...GATEWAY, CF_AI_GATEWAY_TOKEN: 'your-ai-gateway-run-token-goes-here' }), BINDINGS);
      expect(view).toMatchObject({ ready: false, errors: ['placeholder_secret'] });
    });

    it('refuses the Vercel AI Gateway value like any other unsupported transport', () => {
      expect(getPublicConfig(installationEnv({ AI_TRANSPORT: 'gateway' }), BINDINGS))
        .toEqual({ ready: false, errors: ['invalid_ai_transport'], aiTransport: null });
    });
  });

  it.each([
    ['WORKSPACE_ID', undefined, 'invalid_workspace_id'],
    ['WORKSPACE_ID', '', 'invalid_workspace_id'],
    ['WORKSPACE_ID', 'ws_0123456789ABCDEF0123456789abcdef', 'invalid_workspace_id'],
    ['WORKSPACE_ID', 'ws_0123456789abcdef', 'invalid_workspace_id'],
    ['WORKSPACE_ID', ' ws_0123456789abcdef0123456789abcdef', 'invalid_workspace_id'],
    ['WORKSPACE_JURISDICTION', 'EU', 'invalid_workspace_jurisdiction'],
    ['WORKSPACE_JURISDICTION', 'us', 'invalid_workspace_jurisdiction'],
    ['WORKSPACE_JURISDICTION', ' eu', 'invalid_workspace_jurisdiction'],
    ['ANALYSIS_RECOVERY_EPOCH', undefined, 'invalid_analysis_recovery_epoch'],
    ['ANALYSIS_RECOVERY_EPOCH', 'ep_xyz', 'invalid_analysis_recovery_epoch'],
    ['ANALYSIS_RECOVERY_EPOCH', 'ws_0123456789abcdef0123456789abcdef', 'invalid_analysis_recovery_epoch'],
    ['WORKSPACE_BOOTSTRAP', 'yes-please', 'invalid_workspace_bootstrap'],
    ['WORKSPACE_BOOTSTRAP', 'OPEN', 'invalid_workspace_bootstrap'],
    ['WORKSPACE_BOOTSTRAP', ' open', 'invalid_workspace_bootstrap'],
  ])('rejects %s=%j', (name, value, error) => {
    expect(validateDeploymentConfig(installationEnv({ [name]: value }), BINDINGS)).toEqual([error]);
  });

  it.each([undefined, '', 'open', 'recovery'])('accepts WORKSPACE_BOOTSTRAP=%j', (value) => {
    expect(validateDeploymentConfig(installationEnv({ WORKSPACE_BOOTSTRAP: value }), BINDINGS)).toEqual([]);
  });

  it('requires both bindings from the current invocation', () => {
    expect(validateDeploymentConfig(installationEnv(), { workspaceStore: false, analysisQueue: true }))
      .toEqual(['missing_workspace_store_binding']);
    expect(validateDeploymentConfig(installationEnv(), { workspaceStore: true, analysisQueue: false }))
      .toEqual(['missing_analysis_queue_binding']);
  });

  it('reads binding presence from the Worker invocation, never process.env', () => {
    const env = installationEnv({ WORKSPACE_STORE: 'present', ANALYSIS_QUEUE: 'present' });
    expect(getPublicConfig(env).errors).toEqual([
      'missing_workspace_store_binding',
      'missing_analysis_queue_binding',
    ]);

    installInvocation({
      WORKSPACE_STORE: { idFromName: () => ({}), getByName: () => ({}) },
      ANALYSIS_QUEUE: { send: async () => undefined, sendBatch: async () => undefined },
    });
    expect(workerBindingPresence()).toEqual({ workspaceStore: true, analysisQueue: true });
    expect(getPublicConfig(installationEnv())).toMatchObject({ ready: true, errors: [] });

    installInvocation({ WORKSPACE_STORE: 'not-a-namespace', ANALYSIS_QUEUE: {} });
    expect(workerBindingPresence()).toEqual({ workspaceStore: false, analysisQueue: false });
  });

  it('reports every configuration error together', () => {
    const view = getPublicConfig(installationEnv({ SESSION_SECRET: 'short' }), { workspaceStore: false, analysisQueue: false });
    expect(view).toEqual({
      aiTransport: 'direct',
      ready: false,
      errors: ['weak_session_secret', 'missing_workspace_store_binding', 'missing_analysis_queue_binding'],
    });
  });

  it('exposes safe identifiers only, never configured values', () => {
    const env = installationEnv({
      SESSION_SECRET: 'LEAK-short',
      ADMIN_PASSWORD: 'LEAK-admin',
      APP_BASE_URL: 'http://LEAK.example',
      WORKSPACE_ID: 'LEAK-workspace',
      ANALYSIS_RECOVERY_EPOCH: 'LEAK-epoch',
      WORKSPACE_JURISDICTION: 'LEAK',
    });
    const serialized = JSON.stringify(getPublicConfig(env, BINDINGS));
    expect(serialized).not.toMatch(/LEAK/i);
    expect(serialized).not.toContain(GEMINI);
    expect(serialized).not.toContain(SALT);
  });
});

describe('workspace readiness mapping', () => {
  it.each([
    [{ status: 'ready', maintenance: 'open' }, null],
    [{ status: 'ready', maintenance: 'draining' }, 'workspace_maintenance'],
    [{ status: 'ready', maintenance: 'frozen' }, 'workspace_maintenance'],
    [{ status: 'ready', maintenance: 'recovery' }, 'workspace_maintenance'],
    [{ status: 'held', reason: 'maintenance', maintenance: 'frozen' }, 'workspace_maintenance'],
    [{ status: 'held', reason: 'workspace-uninitialized' }, 'workspace_uninitialized'],
    [{ status: 'held', reason: 'workspace-unconfigured' }, 'workspace_unconfigured'],
    [{ status: 'held', reason: 'schema-unsupported' }, 'workspace_schema_unsupported'],
    [{ status: 'held', reason: 'workspace-identity-mismatch', maintenance: 'open' }, 'workspace_identity_mismatch'],
    [{ status: 'held', reason: 'recovery-epoch-mismatch', maintenance: 'open' }, 'workspace_recovery_epoch_mismatch'],
    [{ status: 'held', reason: 'something-new' }, 'workspace_unavailable'],
    [{ status: 'unavailable' }, 'workspace_unavailable'],
    [{ status: 'unexpected' }, 'workspace_unavailable'],
    [null, 'workspace_unavailable'],
    [undefined, 'workspace_unavailable'],
  ])('maps %j to %s', (readiness, expected) => {
    expect(workspaceReadinessError(readiness as Parameters<typeof workspaceReadinessError>[0])).toBe(expected);
  });
});
