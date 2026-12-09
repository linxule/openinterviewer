// Synthetic runtime for the Workers Vitest lane; no remote bindings.
import { bindings, defineConfig, exports, triggers } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'openinterviewer-test',
    entrypoint: 'entry.ts',
    compatibilityDate: '2026-09-15',
    compatibilityFlags: ["nodejs_compat","global_fetch_strictly_public","durable_object_io_tasks_prevent_eviction"],
    env: {
      AI_PROVIDER: bindings.text("openai"),
      CF_AI_GATEWAY_ACCOUNT_ID: bindings.text("0123456789abcdef0123456789abcdef"),
      CF_AI_GATEWAY_ID: bindings.text("oi-workers-test"),
      CF_ACCESS_TEAM_DOMAIN: bindings.text("oi-test.cloudflareaccess.com"),
      CF_ACCESS_AUD: bindings.text("a111111111111111111111111111111111111111111111111111111111111111"),
      CF_ACCESS_OPERATOR_AUD: bindings.text("b222222222222222222222222222222222222222222222222222222222222222"),
      APP_BASE_URL: bindings.text("https://workflow.example.test"),
      WORKSPACE_ID: bindings.text("ws_00000000000000000000000000000001"),
      WORKSPACE_JURISDICTION: bindings.text(""),
      WORKSPACE_BOOTSTRAP: bindings.text("open"),
      ANALYSIS_RECOVERY_EPOCH: bindings.text("ep_00000000000000000000000000000001"),
      RATE_LIMIT_SALT: bindings.text("synthetic-rate-limit-salt-0123456789abcdef"),
      PARTICIPANT_TOKEN_SECRET: bindings.text("synthetic-participant-secret-0123456789abcd"),
      OPENAI_API_KEY: bindings.text("sk-synthetic-openai-test-key"),
      ANTHROPIC_API_KEY: bindings.text("sk-ant-synthetic-test-key"),
      GEMINI_API_KEY: bindings.text("synthetic-gemini-test-key"),
      OPENROUTER_API_KEY: bindings.text("sk-or-synthetic-test-key"),
      CF_AI_GATEWAY_TOKEN: bindings.text("synthetic-ai-gateway-run-token-0123456789"),
      WORKSPACE_STORE: bindings.durableObject({ worker: 'openinterviewer-test', exportName: 'WorkspaceStore' }),
      ANALYSIS_QUEUE: bindings.queue({ name: 'oi-test-analysis' }),
    },
    exports: { WorkspaceStore: exports.durableObject({ storage: 'sqlite' }) },
    triggers: [triggers.queue({
      name: 'oi-test-analysis', deadLetterQueue: 'oi-test-analysis-dlq',
      maxBatchSize: 1, maxConcurrency: 1, maxRetries: 3, retryDelay: 30,
    })],
  },
});
