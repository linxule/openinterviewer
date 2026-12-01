// @vitest-environment node

import { afterEach, describe, expect, it } from 'vitest';

import {
  getPublicConfig,
  validateDeploymentConfig,
  workerBindingPresence,
  workspaceReadinessError,
  type WorkerBindingPresence,
} from '@/lib/deploymentConfig';
import { CLOUDFLARE_ENV, clearInvocation, cloudflareEnv, installInvocation as installWorkerInvocation } from '../fixtures/workerRuntime';
import { SDK_ENV_OVERRIDE_NAMES } from '@/lib/providers/endpoint';

const PARTICIPANT = CLOUDFLARE_ENV.PARTICIPANT_TOKEN_SECRET;
const SALT = CLOUDFLARE_ENV.RATE_LIMIT_SALT;
const OPERATOR = CLOUDFLARE_ENV.OPERATOR_TOKEN;
const GEMINI = CLOUDFLARE_ENV.GEMINI_API_KEY;
const BINDINGS: WorkerBindingPresence = { workspaceStore: true, analysisQueue: true };
const ACCOUNT_ID = CLOUDFLARE_ENV.CF_AI_GATEWAY_ACCOUNT_ID;
const RUN_TOKEN = CLOUDFLARE_ENV.CF_AI_GATEWAY_TOKEN;

/** A ready installation with no default-provider setting and no bootstrap state. */
function installationEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return cloudflareEnv({ AI_PROVIDER: undefined, CF_AI_GATEWAY_ID: 'oi-example', WORKSPACE_BOOTSTRAP: '', ...overrides }) as NodeJS.ProcessEnv;
}

function installInvocation(env: Record<string, unknown>): void {
  installWorkerInvocation(env, null);
}

afterEach(() => {
  clearInvocation();
});

describe('deployment configuration validation', () => {
  it('accepts a complete configuration', () => {
    expect(validateDeploymentConfig(installationEnv(), BINDINGS)).toEqual([]);
    const view = getPublicConfig(installationEnv(), BINDINGS);
    expect(view).toEqual({ ready: true, errors: [] });
    expect(JSON.stringify(view)).not.toContain(RUN_TOKEN);
    expect(JSON.stringify(view)).not.toContain(ACCOUNT_ID);
  });

  it('accepts eu and fedramp jurisdictions and extra provider keys', () => {
    expect(getPublicConfig(installationEnv({ WORKSPACE_JURISDICTION: 'eu' }), BINDINGS).ready).toBe(true);
    expect(getPublicConfig(installationEnv({ WORKSPACE_JURISDICTION: 'fedramp' }), BINDINGS).ready).toBe(true);
    expect(getPublicConfig(installationEnv({ WORKSPACE_JURISDICTION: undefined }), BINDINGS).ready).toBe(true);
    expect(getPublicConfig(installationEnv({
      OPENAI_API_KEY: 'synthetic-openai-key',
      ANTHROPIC_API_KEY: 'synthetic-anthropic-key',
    }), BINDINGS).ready).toBe(true);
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

  it('requires Cloudflare Access team domain, distinct researcher/operator audiences, and independent secrets', () => {
    expect(validateDeploymentConfig(installationEnv({ CF_ACCESS_TEAM_DOMAIN: undefined }), BINDINGS))
      .toEqual(['missing_cf_access_team_domain']);
    expect(validateDeploymentConfig(installationEnv({ CF_ACCESS_TEAM_DOMAIN: 'https://study.cloudflareaccess.com' }), BINDINGS))
      .toEqual(['invalid_cf_access_team_domain']);
    expect(validateDeploymentConfig(installationEnv({ CF_ACCESS_AUD: undefined }), BINDINGS))
      .toEqual(['missing_cf_access_aud']);
    expect(validateDeploymentConfig(installationEnv({ CF_ACCESS_AUD: 'bad aud!' }), BINDINGS))
      .toEqual(['invalid_cf_access_aud']);
    expect(validateDeploymentConfig(installationEnv({ CF_ACCESS_OPERATOR_AUD: undefined }), BINDINGS))
      .toEqual(['missing_cf_access_operator_aud']);
    expect(validateDeploymentConfig(installationEnv({ CF_ACCESS_OPERATOR_AUD: 'bad-aud!' }), BINDINGS))
      .toEqual(['invalid_cf_access_operator_aud']);
    expect(validateDeploymentConfig(installationEnv({ CF_ACCESS_OPERATOR_AUD: CLOUDFLARE_ENV.CF_ACCESS_AUD }), BINDINGS))
      .toEqual(['cf_access_audiences_identical']);
    expect(validateDeploymentConfig(installationEnv({ PARTICIPANT_TOKEN_SECRET: undefined }), BINDINGS))
      .toEqual(['missing_participant_token_secret']);
    expect(validateDeploymentConfig(installationEnv({ PARTICIPANT_TOKEN_SECRET: 'x'.repeat(31) }), BINDINGS))
      .toEqual(['weak_participant_token_secret']);
    expect(validateDeploymentConfig(installationEnv({ RATE_LIMIT_SALT: '' }), BINDINGS))
      .toEqual(['missing_rate_limit_salt']);
    expect(validateDeploymentConfig(installationEnv({ RATE_LIMIT_SALT: 'x'.repeat(31) }), BINDINGS))
      .toEqual(['weak_rate_limit_salt']);
  });

  it.each([
    ['PARTICIPANT_TOKEN_SECRET', 'RATE_LIMIT_SALT'],
    ['OPERATOR_TOKEN', 'PARTICIPANT_TOKEN_SECRET'],
    ['OPERATOR_TOKEN', 'RATE_LIMIT_SALT'],
    ['CF_ACCESS_OPERATOR_AUD', 'OPERATOR_TOKEN'],
  ])('rejects %s reused as %s', (source, reused) => {
    const env = installationEnv();
    env[reused] = env[source];
    expect(validateDeploymentConfig(env, BINDINGS)).toEqual(['secrets_not_independent']);
  });

  it.each([
    ['CF_ACCESS_TEAM_DOMAIN', 'your-team.cloudflareaccess.com'],
    ['CF_ACCESS_AUD', 'replace-me-access-aud'],
    ['CF_ACCESS_OPERATOR_AUD', 'example-operator-aud'],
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
      PARTICIPANT_TOKEN_SECRET: 'changeme-changeme-changeme-changeme',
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

  describe('Cloudflare AI Gateway settings', () => {
    it('reports missing gateway settings and sends nothing', () => {
      const direct = installationEnv({
        CF_AI_GATEWAY_ACCOUNT_ID: '', CF_AI_GATEWAY_ID: '', CF_AI_GATEWAY_TOKEN: undefined,
      });
      expect(getPublicConfig(direct, BINDINGS)).toEqual({
        ready: false,
        errors: ['invalid_cf_ai_gateway_account_id', 'invalid_cf_ai_gateway_id', 'missing_cf_ai_gateway_token'],
      });
    });

    it.each<[string, Record<string, string | undefined>, string]>([
      ['a malformed account ID', { CF_AI_GATEWAY_ACCOUNT_ID: 'not-an-account' }, 'invalid_cf_ai_gateway_account_id'],
      ['the default gateway', { CF_AI_GATEWAY_ID: 'default' }, 'invalid_cf_ai_gateway_id'],
      ['a missing Run token', { CF_AI_GATEWAY_TOKEN: undefined }, 'missing_cf_ai_gateway_token'],
      ['a short Run token', { CF_AI_GATEWAY_TOKEN: 'short-token' }, 'weak_cf_ai_gateway_token'],
    ])('refuses %s', (_label, override, error) => {
      expect(getPublicConfig(installationEnv(override), BINDINGS)).toEqual({ ready: false, errors: [error] });
    });

    it.each([
      ['the participant secret', PARTICIPANT],
      ['the rate limit salt', SALT],
      ['the operator token', OPERATOR],
      ['the default provider key', GEMINI],
    ])('requires a Run token independent of %s', (_label, value) => {
      const env = installationEnv({ CF_AI_GATEWAY_TOKEN: value });
      const errors = validateDeploymentConfig(env, BINDINGS);
      expect(errors).toContain('secrets_not_independent');
      expect(JSON.stringify(getPublicConfig(env, BINDINGS))).not.toContain(value);
    });

    it('requires a Run token independent of a bound non-default provider key', () => {
      const key = 'synthetic-openrouter-provider-key-0123';
      expect(validateDeploymentConfig(installationEnv({ OPENROUTER_API_KEY: key, CF_AI_GATEWAY_TOKEN: key }), BINDINGS))
        .toEqual(['secrets_not_independent']);
    });

    it('holds the Run token to the placeholder rule', () => {
      const view = getPublicConfig(installationEnv({ CF_AI_GATEWAY_TOKEN: 'your-ai-gateway-run-token-goes-here' }), BINDINGS);
      expect(view).toMatchObject({ ready: false, errors: ['placeholder_secret'] });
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
    const view = getPublicConfig(installationEnv({ PARTICIPANT_TOKEN_SECRET: 'short' }), { workspaceStore: false, analysisQueue: false });
    expect(view).toEqual({
      ready: false,
      errors: ['weak_participant_token_secret', 'missing_workspace_store_binding', 'missing_analysis_queue_binding'],
    });
  });

  it('exposes safe identifiers only, never configured values', () => {
    const env = installationEnv({
      PARTICIPANT_TOKEN_SECRET: 'LEAK-short',
      CF_ACCESS_TEAM_DOMAIN: 'LEAK.example',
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
