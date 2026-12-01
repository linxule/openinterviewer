import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import JSZip from 'jszip';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getProjectExport } from '@/app/api/export/projects/[id]/route';
import { GET as getStudyExport } from '@/app/api/export/studies/[id]/route';
import {
  ACCESS_ASSERTION_HEADER,
  EXPORT_MANIFEST_V2_SCHEMA,
  hasProjectTranscriptsV2CompleteMarker,
  hasTranscriptsV2CompleteMarker,
  setExportTestKeySet,
  type StudyExportManifest,
} from '@/lib/export/v6';
import type { WorkerEnv } from '@/lib/runtime/workerInvocation';
import {
  ADA,
  analysisQueue,
  clearInvocation,
  cloudflareEnv,
  installInvocation,
  memoBy,
  ORIGIN,
  personFor,
  personPassageBy,
  revisionBy,
  scriptedWorkspace,
  scriptMethod,
  stubEnv,
} from '../fixtures/workerRuntime';

const TEAM_DOMAIN = 'acme-research.cloudflareaccess.com';
const AUD_TAG = 'aud0123456789abcdef0123456789abcdef';
const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const STUDY_ID = 'study-classroom';
const SNAPSHOT = 'a'.repeat(64);

let signingKey: CryptoKey;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  signingKey = pair.privateKey;
  const publicJwk = await exportJWK(pair.publicKey);
  publicJwk.kid = 'test-access-key-1';
  publicJwk.alg = 'RS256';
  publicJwk.use = 'sig';
  setExportTestKeySet(createLocalJWKSet({ keys: [publicJwk] }));
});

async function signAccessAssertion(options: {
  email?: string;
  commonName?: string;
  issuer?: string;
  audience?: string;
  expiresInSeconds?: number;
} = {}): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload: Record<string, unknown> = {};
  if (options.email !== undefined) payload.email = options.email;
  if (options.commonName !== undefined) payload.common_name = options.commonName;

  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'RS256', kid: 'test-access-key-1' })
    .setIssuer(options.issuer ?? `https://${TEAM_DOMAIN}`)
    .setAudience(options.audience ?? AUD_TAG)
    .setIssuedAt(nowSec - 10)
    .setExpirationTime(nowSec + (options.expiresInSeconds ?? 300))
    .sign(signingKey);
}

describe('6.0 Export v2 HTTP routes (/api/export/studies/[id] and /api/export/projects/[id])', () => {
  const workspace = scriptedWorkspace();

  function installReadyEnv(overrides: Readonly<Record<string, string | undefined>> = {}): void {
    vi.unstubAllEnvs();
    const env = cloudflareEnv({
      CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
      CF_ACCESS_AUD: AUD_TAG,
      ...overrides,
    });
    stubEnv(env);
    installInvocation(
      { ...env, WORKSPACE_STORE: workspace.namespace, ANALYSIS_QUEUE: analysisQueue } as unknown as WorkerEnv,
      null,
    );
  }

  function seedScriptedStudyExport(): void {
    const adaPerson = personFor(ADA);
    const rev1 = revisionBy(ADA, { studyId: STUDY_ID, revision: 1 });
    scriptMethod(workspace, 'readExportStudy', (input) => {
      if (input.expectedSnapshot && input.expectedSnapshot !== SNAPSHOT) {
        return { status: 'changed' };
      }
      return {
        status: 'found',
        snapshot: SNAPSHOT,
        interviewCount: 1,
        study: {
          id: STUDY_ID,
          projectId: PROJECT_ID,
          revision: 1,
          collecting: 'open',
          createdAt: 1_790_000_000_000,
          updatedAt: 1_790_000_000_000,
        },
        revisions: [rev1],
        crossCase: [],
        decisions: [],
        memos: [memoBy(ADA, { studyId: STUDY_ID, text: 'Initial study memo.' })],
        aggregate: null,
        explorations: [],
        people: [adaPerson],
      };
    });

    scriptMethod(workspace, 'readExportInterviews', (input) => {
      if (input.expectedSnapshot && input.expectedSnapshot !== SNAPSHOT) {
        return { status: 'changed' };
      }
      if (input.cursor !== null) {
        return { status: 'page', items: [], nextCursor: null };
      }
      return {
        status: 'page',
        nextCursor: null,
        items: [
          {
            interview: {
              id: 'interview-1',
              studyId: STUDY_ID,
              number: 1,
              ended: { sessionDigest: 'dg-1', how: 'concluded', at: 1_790_000_010_000 },
              completedAt: 1_790_000_010_000,
            },
            acceptedAt: 1_790_000_001_000,
            transcript: {
              kind: 'turns',
              revision: 1,
              language: 'fr',
              turns: [
                {
                  seq: 1,
                  at: 1_790_000_002_000,
                  role: 'interviewer',
                  text: 'Parlez-moi de votre journée.',
                  covered: ['opening'],
                  revisit: [],
                  profile: [],
                  concludes: false,
                  execution: { release: '6.0.0', model: 'gemini-4-carbon-001', routedProvider: null },
                },
                {
                  seq: 2,
                  at: 1_790_000_005_000,
                  role: 'participant',
                  text: 'Je prépare mes supports le soir.',
                  messageId: 'msg-1',
                },
              ],
            },
            readings: [],
            passages: [
              personPassageBy(ADA, {
                id: 'passage-1',
                interviewId: 'interview-1',
                text: 'prépare mes supports',
                span: { turn: 2, start: 3, end: 23 },
              }),
            ],
            decisions: [],
            memos: [],
          },
        ],
      };
    });

    scriptMethod(workspace, 'listProjects', () => ({
      status: 'projects',
      projects: [
        {
          id: PROJECT_ID,
          name: 'Teachers and AI',
          owner: adaPerson,
          role: 'read',
          createdAt: 1_790_000_000_000,
          updatedAt: 1_790_000_000_000,
        },
      ],
    }));

    scriptMethod(workspace, 'listStudies', () => ({
      status: 'studies',
      studies: [
        {
          id: STUDY_ID,
          projectId: PROJECT_ID,
          name: rev1.protocol.name,
          ground: 'mint',
          revision: 1,
          collecting: 'open',
          interviews: 1,
          inProgress: 0,
          createdAt: 1_790_000_000_000,
          updatedAt: 1_790_000_000_000,
        },
      ],
    }));
  }

  beforeEach(() => {
    workspace.reset();
    installReadyEnv();
  });

  afterEach(() => {
    clearInvocation();
    vi.unstubAllEnvs();
  });

  it('fails closed on missing Access configuration, invalid assertions, and service tokens without an email', async () => {
    // Missing Access configuration -> 503
    installReadyEnv({ CF_ACCESS_TEAM_DOMAIN: undefined, CF_ACCESS_AUD: undefined });
    const unconfigured = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=zip`),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(unconfigured.status).toBe(503);
    expect(await unconfigured.json()).toEqual({ error: 'Sign-in is not configured.' });
    expect(workspace.calls).toHaveLength(0);

    // Non-Cloudflare-Access team domain -> 503 (prevents arbitrary remote JWKS host)
    installReadyEnv({ CF_ACCESS_TEAM_DOMAIN: 'evil.example.com' });
    const badHost = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=zip`),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(badHost.status).toBe(503);
    expect(workspace.calls).toHaveLength(0);

    // Configured Access, missing header -> 401
    installReadyEnv();
    const missingToken = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=zip`),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(missingToken.status).toBe(401);

    // Wrong audience -> 401
    const wrongAudJwt = await signAccessAssertion({ email: ADA.email, audience: 'wrongaud9999999999999999' });
    const wrongAud = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=zip`, {
        headers: { [ACCESS_ASSERTION_HEADER]: wrongAudJwt },
      }),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(wrongAud.status).toBe(401);

    // Expired assertion -> 401
    const expiredJwt = await signAccessAssertion({ email: ADA.email, expiresInSeconds: -60 });
    const expired = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=zip`, {
        headers: { [ACCESS_ASSERTION_HEADER]: expiredJwt },
      }),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(expired.status).toBe(401);

    // Operator/service token with common_name and no email -> 403 Forbidden
    const serviceJwt = await signAccessAssertion({ commonName: 'oi-operator-service-token' });
    const serviceRes = await getProjectExport(
      new Request(`${ORIGIN}/api/export/projects/${PROJECT_ID}?format=zip`, {
        headers: { [ACCESS_ASSERTION_HEADER]: serviceJwt },
      }),
      { params: Promise.resolve({ id: PROJECT_ID }) },
    );
    expect(serviceRes.status).toBe(403);
    expect(workspace.calls).toHaveLength(0);
  });

  it('serves study ZIP, Markdown, CSV, JSON, consent pages, and project exports to an authenticated Can read collaborator', async () => {
    seedScriptedStudyExport();
    const token = await signAccessAssertion({ email: '  ADA@Example.TEST  ' });
    const headers = { [ACCESS_ASSERTION_HEADER]: token };

    // 1. Study ZIP archive
    const zipRes = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=zip`, { headers }),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(zipRes.status).toBe(200);
    expect(zipRes.headers.get('Content-Type')).toBe('application/zip');
    expect(zipRes.headers.get('Cache-Control')).toBe('no-store');
    // Lowercased email reaches the store as Actor { kind: 'person', email: 'ada@example.test' }.
    expect(workspace.inputs('readExportStudy')[0]).toMatchObject({ actor: ADA, studyId: STUDY_ID });

    const zip = await JSZip.loadAsync(await zipRes.arrayBuffer());
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string')) as StudyExportManifest;
    expect(manifest.schema).toBe(EXPORT_MANIFEST_V2_SCHEMA);
    expect(manifest.counts.interviews).toBe(1);
    expect(manifest.counts.passages).toBe(1);

    // 2. Study transcripts Markdown
    const mdRes = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=transcripts`, { headers }),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(mdRes.status).toBe(200);
    const mdText = await mdRes.text();
    expect(hasTranscriptsV2CompleteMarker(mdText)).toBe(true);
    expect(mdText).toContain('Je prépare mes supports le soir.');

    // 3. Rendered French consent page for version 1
    const consentRes = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=consent&version=1&language=fr`, { headers }),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(consentRes.status).toBe(200);
    const consentMd = await consentRes.text();
    expect(consentMd).toContain('Consentement');
    expect(consentMd).toContain('Vous pouvez arrêter à tout moment.');

    // 4. Passages CSV and structured JSON
    const csvRes = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=passages-csv`, { headers }),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(csvRes.status).toBe(200);
    expect(await csvRes.text()).toContain('prépare mes supports');

    const jsonRes = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=json`, { headers }),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(jsonRes.status).toBe(200);
    const fullJson = JSON.parse(await jsonRes.text());
    expect(fullJson.complete).toMatchObject({ studyId: STUDY_ID, interviews: 1 });

    // 5. Project ZIP and Project Markdown ("Download project")
    const projZipRes = await getProjectExport(
      new Request(`${ORIGIN}/api/export/projects/${PROJECT_ID}?format=zip`, { headers }),
      { params: Promise.resolve({ id: PROJECT_ID }) },
    );
    expect(projZipRes.status).toBe(200);
    const projZip = await JSZip.loadAsync(await projZipRes.arrayBuffer());
    expect(projZip.file('project-manifest.json')).toBeTruthy();

    const projMdRes = await getProjectExport(
      new Request(`${ORIGIN}/api/export/projects/${PROJECT_ID}?format=transcripts`, { headers }),
      { params: Promise.resolve({ id: PROJECT_ID }) },
    );
    expect(projMdRes.status).toBe(200);
    expect(hasProjectTranscriptsV2CompleteMarker(await projMdRes.text())).toBe(true);
  });

  it('aborts mid-stream without a completion marker when the study snapshot mutates during export', async () => {
    seedScriptedStudyExport();
    let verifyCalls = 0;
    scriptMethod(workspace, 'readExportStudy', (input) => {
      if (input.expectedSnapshot) {
        verifyCalls += 1;
        return { status: 'changed' };
      }
      return {
        status: 'found',
        snapshot: SNAPSHOT,
        interviewCount: 1,
        study: {
          id: STUDY_ID,
          projectId: PROJECT_ID,
          revision: 1,
          collecting: 'open',
          createdAt: 1_790_000_000_000,
          updatedAt: 1_790_000_000_000,
        },
        revisions: [revisionBy(ADA, { studyId: STUDY_ID, revision: 1 })],
        crossCase: [],
        decisions: [],
        memos: [],
        aggregate: null,
        explorations: [],
        people: [personFor(ADA)],
      };
    });

    const token = await signAccessAssertion({ email: ADA.email });
    const res = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=transcripts`, {
        headers: { [ACCESS_ASSERTION_HEADER]: token },
      }),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(res.status).toBe(200);

    // Reading the response body rejects when final snapshot verification detects mutation, leaving no complete marker.
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let partial = '';
    await expect(
      (async () => {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) partial += decoder.decode(value, { stream: true });
        }
      })(),
    ).rejects.toThrow();
    expect(verifyCalls).toBe(1);
    expect(hasTranscriptsV2CompleteMarker(partial)).toBe(false);
  });
});
