// @vitest-environment node
//
// the installer (plain Node, scripts/cloudflare/installer)
// and the Worker (src/lib/providers/endpoint.ts) state the Cloudflare AI
// Gateway rules twice. These tests keep the two equal: the probe sends the
// Worker's exact cf-aig-* set to the Worker's only gateway host, and the
// installer accepts exactly the identifiers and tokens the Worker accepts.

import { describe, expect, it } from 'vitest';
import {
  GATEWAY_ORIGIN,
  gatewayRequestHeaders,
} from '../../scripts/cloudflare/installer/gateway.mjs';
import {
  ACCOUNT_ID_PATTERN,
  GATEWAY_ID_PATTERN,
  MIN_GATEWAY_TOKEN_LENGTH,
} from '../../scripts/cloudflare/installer/model.mjs';
import { gatewayVarProblems, missingInstallationVars } from '../../scripts/cloudflare/deploy.mjs';
import {
  CF_AI_GATEWAY_ACCOUNT_ID_PATTERN,
  CF_AI_GATEWAY_ID_PATTERN,
  CF_AI_GATEWAY_ORIGIN,
  MIN_CF_AI_GATEWAY_TOKEN_LENGTH,
  cfAigRequestHeaders,
  providerRouteErrors,
} from '@/lib/providers/endpoint';

const TOKEN = 'synthetic-aig-run-token-0123456789abcdef';

describe('installer and Worker agree on the Cloudflare AI Gateway contract', () => {
  it('probes with exactly the headers the Worker sends, to the same host', () => {
    expect(gatewayRequestHeaders(TOKEN)).toEqual(cfAigRequestHeaders(TOKEN));
    const withoutAuthorization = { ...cfAigRequestHeaders(TOKEN) } as Record<string, string>;
    delete withoutAuthorization['cf-aig-authorization'];
    expect(gatewayRequestHeaders(null)).toEqual(withoutAuthorization);
    expect(GATEWAY_ORIGIN).toBe(CF_AI_GATEWAY_ORIGIN);
  });

  it('uses the same identifier patterns and token minimum', () => {
    expect(GATEWAY_ID_PATTERN.source).toBe(CF_AI_GATEWAY_ID_PATTERN.source);
    expect(ACCOUNT_ID_PATTERN.source).toBe(CF_AI_GATEWAY_ACCOUNT_ID_PATTERN.source);
    expect(MIN_GATEWAY_TOKEN_LENGTH).toBe(MIN_CF_AI_GATEWAY_TOKEN_LENGTH);
  });

  it('refuses before upload exactly the gateway vars whose route the Worker refuses', () => {
    const account = 'a'.repeat(32);
    const base = {
      APP_BASE_URL: 'https://interviews.example.org',
      CF_ACCESS_TEAM_DOMAIN: 'acme.cloudflareaccess.com',
      CF_ACCESS_AUD: '1'.repeat(64),
      CF_ACCESS_OPERATOR_AUD: '2'.repeat(64),
      WORKSPACE_ID: `ws_${'b'.repeat(32)}`,
      AI_PROVIDER: 'gemini',
    };
    // JSON wrangler vars may also hold numbers and booleans.
    const cases: Record<string, unknown>[] = [
      { CF_AI_GATEWAY_ACCOUNT_ID: account, CF_AI_GATEWAY_ID: 'oi-acme' },
      { CF_AI_GATEWAY_ACCOUNT_ID: account, CF_AI_GATEWAY_ID: 'oi-acme', AI_TRANSPORT: 'direct' },
      { CF_AI_GATEWAY_ACCOUNT_ID: account, CF_AI_GATEWAY_ID: 12345 },
      { CF_AI_GATEWAY_ACCOUNT_ID: account, CF_AI_GATEWAY_ID: true },
      { CF_AI_GATEWAY_ACCOUNT_ID: 123, CF_AI_GATEWAY_ID: 'oi-acme' },
      {},
      { CF_AI_GATEWAY_ACCOUNT_ID: '', CF_AI_GATEWAY_ID: '' },
      { CF_AI_GATEWAY_ACCOUNT_ID: account, CF_AI_GATEWAY_ID: '' },
      { CF_AI_GATEWAY_ACCOUNT_ID: '', CF_AI_GATEWAY_ID: 'oi-acme' },
      { CF_AI_GATEWAY_ACCOUNT_ID: account, CF_AI_GATEWAY_ID: 'default' },
      { CF_AI_GATEWAY_ACCOUNT_ID: ` ${account}`, CF_AI_GATEWAY_ID: 'oi-acme' },
      { CF_AI_GATEWAY_ACCOUNT_ID: account, CF_AI_GATEWAY_ID: 'oi-acme ' },
      { CF_AI_GATEWAY_ACCOUNT_ID: account.toUpperCase(), CF_AI_GATEWAY_ID: 'oi-acme' },
      { CF_AI_GATEWAY_ACCOUNT_ID: account, CF_AI_GATEWAY_ID: 'Oi-Acme' },
      { CF_AI_GATEWAY_ACCOUNT_ID: account, CF_AI_GATEWAY_ID: `oi-${'a'.repeat(62)}` },
    ];
    for (const vars of cases) {
      // The Run token is a secret the installer binds; the config holds only vars.
      const workerRefuses = providerRouteErrors({ ...vars, CF_AI_GATEWAY_TOKEN: TOKEN } as Record<string, string>).length > 0;
      const all = { ...base, ...vars };
      const deployRefuses = missingInstallationVars(all).length > 0 || gatewayVarProblems(all).length > 0;
      expect(deployRefuses, JSON.stringify(vars)).toBe(workerRefuses);
    }
  });
});
