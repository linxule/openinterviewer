import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ACCESS_ADMIN } from './fixtures/access-api.mjs';
import { digest } from './fixtures/fake-state.mjs';
import { ACCESS_TEAM_DOMAIN, applyArgs, createSandbox, stdinSecrets } from './helpers.mjs';

const origin = 'https://interviews.example.org';
const host = new URL(origin).hostname;
const identity = ['--install', 'acme', '--env', 'production'];
const invitations = ['--access-emails', ' First@Research.edu,second@research.edu ', '--access-domains', 'lab.edu'];
const env = { CF_ACCESS_ADMIN_TOKEN: ACCESS_ADMIN };

function installation(box, extra = []) {
  return applyArgs(box, {
    accessTeamDomain: null, accessAud: null, accessOperatorAud: null,
    extra: ['--origin', origin, ...invitations, '--service-token-file', path.join(box.dir, 'service.json'), ...extra],
  });
}

test('provisioned plan discovers the team, shows Access resources and never writes', async (t) => {
  const box = await createSandbox(t);
  const file = path.join(box.dir, 'planned-service.json');
  const run = await box.run('plan', [...identity, '--origin', origin, ...invitations, '--service-token-file', file, '--json'], { env });
  assert.equal(run.code, 0, run.output);
  const plan = JSON.parse(run.stdout);
  assert.equal(plan.vars.CF_ACCESS_TEAM_DOMAIN, ACCESS_TEAM_DOMAIN);
  assert.equal(plan.resources.filter((r) => r.kind === 'access-app' && r.action === 'create').length, 3);
  assert.ok(box.state().accessCalls.every((c) => c.method === 'GET'));
  assert.equal(existsSync(box.receiptPath()), false);
  assert.ok(plan.notes.some((note) => note.includes(file)));
  assert.equal(existsSync(file), false);
  assert.ok(!run.output.includes(ACCESS_ADMIN));
});

test('apply protects the host, bypasses only public paths, closes workers.dev and bootstraps once', async (t) => {
  const box = await createSandbox(t);
  const args = installation(box, ['--owner-email', 'first@research.edu']);
  const run = await box.run('apply', args, { input: stdinSecrets(), env });
  assert.equal(run.code, 0, run.output);
  const state = box.state();
  const apps = Object.values(state.accessApps);
  assert.equal(apps.length, 3);
  const appFor = (decision) => apps.find((a) => a.policies.some((p) => p.decision === decision));
  assert.deepEqual(appFor('allow').policies[0].include, [
    { email: { email: 'first@research.edu' } }, { email: { email: 'second@research.edu' } }, { email_domain: { domain: 'lab.edu' } },
  ]);
  assert.deepEqual(appFor('bypass').policies[0].include, [{ everyone: {} }]);
  assert.deepEqual(appFor('non_identity').policies[0].include, [{ service_token: { token_id: state.serviceTokens[0].id } }]);
  assert.deepEqual(appFor('non_identity').destinations.map((d) => d.uri), [host + '/api/operator/*']);
  assert.equal(appFor('allow').domain, host);
  assert.equal(appFor('allow').same_site_cookie_attribute, 'lax');
  // Cloudflare public destination URIs cover descendants; overrides are exact without a wildcard.
  function decision(pathname) {
    const matches = apps.flatMap((app) => app.destinations.flatMap((d) => {
      const prefix = d.uri.slice(host.length);
      const covers = prefix.endsWith('/*') ? pathname.startsWith(prefix.slice(0, -1)) : pathname === prefix || pathname.startsWith(prefix + '/');
      return covers ? [{ prefix, decision: d.overrides?.some((o) => o.path_pattern === pathname && o.behavior === 'public') ? 'bypass' : app.policies[0].decision }] : [];
    }));
    return matches.sort((a, b) => b.prefix.length - a.prefix.length)[0]?.decision;
  }
  for (const p of ['/', '/demo', '/demo/x', '/self-host', '/self-host/x', '/p', '/p/abc', '/p/interview', '/p/api/state', '/_next/static/a', '/favicon.ico', '/api/health/ready', '/api/config/readiness']) assert.equal(decision(p), 'bypass', p);
  for (const p of ['/mcp', '/api/rpc', '/api/installation/readiness', '/api/studies/x/try', '/api/export/studies/x', '/studies', '/projects/x', '/installation', '/private', '/px', '/demolition']) assert.equal(decision(p), 'allow', p);
  assert.equal(decision('/api/operator/status'), 'non_identity');
  assert.equal(box.config().vars.CF_ACCESS_AUD, appFor('allow').aud);
  assert.equal(box.config().vars.CF_ACCESS_OPERATOR_AUD, appFor('non_identity').aud);
  assert.notEqual(appFor('allow').aud, appFor('non_identity').aud);
  assert.deepEqual(state.deploys.map((d) => d.workers_dev), [true, false]);
  assert.equal(box.config().workers_dev, false);
  assert.deepEqual(state.ownerCalls, [{ email: 'first@research.edu', authorized: true }]);
  const file = path.join(box.dir, 'service.json');
  const bytes = readFileSync(file, 'utf8');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const credentials = JSON.parse(bytes);
  assert.deepEqual(Object.keys(credentials).sort(), ['CF_ACCESS_CLIENT_ID', 'CF_ACCESS_CLIENT_SECRET']);
  for (const value of [ACCESS_ADMIN, credentials.CF_ACCESS_CLIENT_SECRET]) {
    assert.ok(value && !run.output.includes(value));
    assert.ok(!readFileSync(box.receiptPath(), 'utf8').includes(value));
    assert.ok(!JSON.stringify(box.config()).includes(value));
    assert.ok(box.capturedEnv().every((e) => !e.values.includes(value)));
  }
  const repeat = await box.run('apply', args, { env });
  assert.equal(repeat.code, 0, repeat.output);
  assert.equal(box.state().serviceTokens.length, 1);
  assert.equal(box.state().ownerCalls.length, 1);
  assert.equal(readFileSync(file, 'utf8'), bytes);
  box.editReceipt((r) => { r.workersDevUrl = null; });
  const verified = await box.run('verify', [...identity, '--json']);
  assert.equal(verified.code, 0, verified.output);
  assert.deepEqual(JSON.parse(verified.stdout).targets, [{ role: 'origin', url: origin, status: 'ready' }]);
});

test('an unowned Access destination on a later page refuses plan and apply before writes', async (t) => {
  const box = await createSandbox(t, { state: { accessApps: {
    a: { id: 'a', domain: 'unrelated.example.net' },
    b: { id: 'b', domain: 'elsewhere.net', destinations: [{ type: 'public', uri: host + '/hidden' }] },
  } } });
  for (const command of ['plan', 'apply']) {
    const args = command === 'plan' ? [...identity, '--origin', origin, ...invitations] : installation(box);
    const run = await box.run(command, args, { env, input: stdinSecrets() });
    assert.equal(run.code, 2, run.output);
    assert.match(run.output, /COLLISION/);
  }
  assert.ok(box.state().accessCalls.every((c) => c.method === 'GET'));
  assert.deepEqual(box.state().queueCreates, []);
  assert.equal(existsSync(box.receiptPath()), false);
});

test('change-access replaces invitations, keeps app identities, and rotates only into an explicit new file', async (t) => {
  const box = await createSandbox(t);
  const operatorDir = path.join(box.dir, 'bearer-handoff');
  mkdirSync(operatorDir, { mode: 0o700 });
  const applied = await box.run('apply', installation(box, ['--operator-token-file', path.join(operatorDir, 'bearer')]), { input: stdinSecrets(), env });
  assert.equal(applied.code, 0, applied.output);
  // The bearer was moved to a password manager; Access updates do not need it.
  rmSync(operatorDir, { recursive: true });
  const before = box.state();
  const file = path.join(box.dir, 'rotated.json');
  const args = [...identity, '--change-access', '--access-emails', 'replacement@lab.edu', '--service-token-file', file, '--yes'];
  const changed = await box.run('update', args, { env });
  assert.equal(changed.code, 0, changed.output);
  const apps = Object.values(box.state().accessApps);
  assert.deepEqual(Object.keys(before.accessApps), apps.map((a) => a.id));
  assert.deepEqual(apps.flatMap((a) => a.policies.filter((p) => p.decision === 'allow').flatMap((p) => p.include)), [{ email: { email: 'replacement@lab.edu' } }]);
  const rotated = readFileSync(file, 'utf8');
  assert.notEqual(rotated, readFileSync(path.join(box.dir, 'service.json'), 'utf8'));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const retry = await box.run('update', args, { env });
  assert.equal(retry.code, 0, retry.output);
  assert.equal(readFileSync(file, 'utf8'), rotated);
  assert.equal(box.state().serviceTokens.length, 1);
});

test('owner bootstrap resumes after a failure, accepts only the documented 409, and never resets an owner', async (t) => {
  const box = await createSandbox(t, { state: { bootstrapReply: { status: 409, body: { code: 'OUTCOME_UNKNOWN' } } } });
  const first = await box.run('apply', installation(box, ['--owner-email', 'first@research.edu']), { input: stdinSecrets(), env });
  assert.equal(first.code, 1, first.output);
  assert.equal(box.receipt().phases.verify, undefined);
  const original = box.state();
  box.update((state) => { state.bootstrapReply = { status: 409, body: { code: 'ALREADY_BOOTSTRAPPED' } }; });
  const resumed = await box.run('resume', [...identity, '--yes']);
  assert.equal(resumed.code, 0, resumed.output);
  assert.equal(box.receipt().ownerBootstrap.status, 'already-bootstrapped');
  assert.equal(box.state().deploys.length, original.deploys.length);
  assert.equal(box.state().serviceTokens.length, 1);
  assert.ok(box.state().ownerCalls.every((c) => c.authorized));
});

test('a lost rotation reply never marks the previous service secret as the newly delivered one', async (t) => {
  const box = await createSandbox(t);
  const installed = await box.run('apply', installation(box), { env, input: stdinSecrets() });
  assert.equal(installed.code, 0, installed.output);
  const original = path.join(box.dir, 'service.json');
  const pending = path.join(box.dir, 'rotated.json');
  const rotate = (file) => box.run('update', [...identity, '--change-access', '--service-token-file', file, '--yes'], { env });
  box.update((state) => { state.loseRotationReply = true; });
  const lost = await rotate(pending);
  assert.equal(lost.code, 1, lost.output);
  assert.equal(existsSync(pending), false);
  // A restored copy has the right client ID but its secret has expired.
  copyFileSync(original, pending);
  const retry = await rotate(pending);
  assert.equal(retry.code, 2, retry.output);
  assert.equal(box.receipt().accessResources.serviceToken.file, original);
  const replacement = path.join(box.dir, 'replacement.json');
  const recovered = await rotate(replacement);
  assert.equal(recovered.code, 0, recovered.output);
  const delivered = JSON.parse(readFileSync(replacement, 'utf8'));
  assert.equal(box.state().serviceTokens[0].digest, digest(delivered.CF_ACCESS_CLIENT_SECRET));
  assert.deepEqual(readFileSync(pending), readFileSync(original));
});

test('manual Access uses supplied service credentials for bootstrap without Access administration', async (t) => {
  const credentials = { CF_ACCESS_CLIENT_ID: 'fixture-manual-client', CF_ACCESS_CLIENT_SECRET: 'fixture-manual-secret' };
  const box = await createSandbox(t);
  box.update((s) => { s.serviceTokens = [{ client_id: credentials.CF_ACCESS_CLIENT_ID, digest: digest(credentials.CF_ACCESS_CLIENT_SECRET) }]; });
  const run = await box.run('apply', applyArgs(box, { extra: ['--origin', origin, '--owner-email', 'first@research.edu'] }), { env: credentials, input: stdinSecrets() });
  assert.equal(run.code, 0, run.output);
  assert.deepEqual(box.state().ownerCalls, [{ email: 'first@research.edu', authorized: true }]);
  assert.equal(box.state().accessCalls, undefined);
});

test('provisioning refuses unsafe invitations, origins, credential output paths and owner bootstrap on recovery', async (t) => {
  const box = await createSandbox(t);
  for (const [option, value, reason] of [
    ['--access-domains', '*', /wildcards/],
    ['--access-emails', 'not-an-email', /email addresses/],
    ['--origin', 'https://oi-acme.fixture-sub.workers.dev', /custom-domain/],
    ['--access-team-domain', 'elsewhere.cloudflareaccess.com', /does not match/],
    ['--service-token-file', path.join(process.cwd(), '..not-outside'), /outside the repository/],
    ['--service-token-file', box.tokenFile, /different files/],
    ['--access-aud', 'manual', /manual AUD/],
  ]) {
    const run = await box.run('apply', installation(box, [option, value]), { env, input: stdinSecrets() });
    assert.equal(run.code, 2, run.output);
    assert.match(run.output, reason);
  }
  const recovery = await box.run('apply', installation(box, ['--owner-email', 'first@research.edu', '--import-target']), { env });
  assert.equal(recovery.code, 2, recovery.output);
  const noAdmin = await box.run('plan', [...identity, '--origin', origin, ...invitations]);
  assert.equal(noAdmin.code, 2, noAdmin.output);
  assert.match(noAdmin.output, /CF_ACCESS_ADMIN_TOKEN/);
  assert.equal(existsSync(box.receiptPath()), false);
  assert.ok((box.state().accessCalls ?? []).every((c) => c.method === 'GET'));
});

test('standalone verify rejects a public researcher page, a participant login redirect and an unrelated login host', async (t) => {
  const box = await createSandbox(t);
  const run = await box.run('apply', installation(box), { input: stdinSecrets(), env });
  assert.equal(run.code, 0, run.output);
  for (const [checkId, pathname, response] of [
    ['access.researcher', '/studies', { status: 200, body: 'workspace', headers: { 'content-type': 'text/html' } }],
    ['access.researcher', '/studies', { status: 302, body: null, headers: { location: 'https://other.cloudflareaccess.com/login' } }],
    ['access.participant', '/p', { status: 302, body: null, headers: { location: 'https://' + ACCESS_TEAM_DOMAIN + '/login' } }],
    ['access.landing', '/', { status: 302, body: null, headers: { location: 'https://' + ACCESS_TEAM_DOMAIN + '/login' } }],
  ]) {
    box.update((s) => { s.http.responses = { [origin + pathname]: response }; });
    const check = await box.run('verify', [...identity, '--wait-seconds', '0', '--json']);
    assert.equal(check.code, 1, check.output);
    assert.equal(JSON.parse(check.stdout).checks.find((c) => c.id === checkId).ok, false);
  }
});

test('resume finishes cutover on an older completed manual custom-origin receipt', async (t) => {
  const box = await createSandbox(t);
  const run = await box.run('apply', applyArgs(box, { extra: ['--origin', origin] }), { input: stdinSecrets() });
  assert.equal(run.code, 0, run.output);
  const before = box.state();
  box.editReceipt((r) => { for (const deployment of r.deployments) delete deployment.workersDev; });
  box.update((s) => {
    s.workers['oi-acme'].workers_dev = true;
    s.http.unroutedHosts = [host];
  });
  const unrouted = await box.run('update', [...identity, '--yes', '--wait-seconds', '0']);
  assert.equal(unrouted.code, 1, unrouted.output);
  assert.equal(box.state().workers['oi-acme'].workers_dev, true);
  assert.equal(box.state().deploys.length, before.deploys.length);
  box.update((s) => { s.http.unroutedHosts = []; });
  const resumed = await box.run('resume', [...identity, '--yes']);
  assert.equal(resumed.code, 0, resumed.output);
  assert.equal(box.state().workers['oi-acme'].workers_dev, false);
  assert.equal(box.state().deploys.length, before.deploys.length + 1);
  assert.equal(box.state().secretBulkCalls.length, 1);
});

test('a lost policy-create reply resumes with the same app, exclusive policy and delivered credentials', async (t) => {
  const box = await createSandbox(t, { state: { loseAccessPolicyReply: true } });
  const first = await box.run('apply', installation(box), { env, input: stdinSecrets() });
  assert.equal(first.code, 1, first.output);
  const original = Object.values(box.state().accessApps)[0];
  const file = path.join(box.dir, 'service.json');
  const bytes = readFileSync(file, 'utf8');
  const resumed = await box.run('resume', [...identity, '--operator-token-file', box.tokenFile, '--secrets-stdin', '--yes'], { env, input: stdinSecrets() });
  assert.equal(resumed.code, 0, resumed.output);
  assert.deepEqual(box.state().accessApps[original.id].policies, original.policies);
  assert.equal(readFileSync(file, 'utf8'), bytes);
  assert.equal(box.state().serviceTokens.length, 1);
});

test('update never adopts a newly added wildcard app even with an otherwise valid receipt', async (t) => {
  const box = await createSandbox(t);
  const first = await box.run('apply', installation(box), { env, input: stdinSecrets() });
  assert.equal(first.code, 0, first.output);
  box.update((s) => { s.accessApps.foreign = { id: 'foreign', self_hosted_domains: ['*.example.org/private'] }; });
  const before = box.state();
  const refused = await box.run('update', [...identity, '--change-access', '--access-emails', 'new@lab.edu', '--yes'], { env });
  assert.equal(refused.code, 2, refused.output);
  assert.match(refused.output, /COLLISION/);
  assert.deepEqual(box.state().accessApps, before.accessApps);
  assert.equal(box.state().deploys.length, before.deploys.length);
  assert.ok(box.state().accessCalls.slice(before.accessCalls.length).every((c) => c.method === 'GET'));
});
