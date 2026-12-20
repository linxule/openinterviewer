import JSZip from 'jszip';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getProjectExport } from '@/app/api/export/projects/[id]/route';
import { GET as getStudyExport } from '@/app/api/export/studies/[id]/route';
import { ACCESS_ASSERTION_HEADER } from '@/lib/accessAuth';
import { createDevAccessJwks, type DevAccessJwks } from '@/lib/accessDevJwks';
import {
  EXPORT_MANIFEST_V2_SCHEMA,
  hasProjectTranscriptsV2CompleteMarker,
  hasTranscriptsV2CompleteMarker,
  renderAnalysisProtocolMarkdown,
  renderInstructionsMarkdown,
  renderInterviewProtocolMarkdown,
  type StudyExportManifest,
} from '@/lib/export/v6';
import { startingProtocol } from '@/lib/protocol/startingTexts';
import { RESEARCHER_ACTOR_VERIFIER, resolveResearcherActor } from '@/lib/researcherActor';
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

let devJwks: DevAccessJwks;

beforeAll(async () => {
  devJwks = await createDevAccessJwks({
    teamDomain: TEAM_DOMAIN,
    audience: AUD_TAG,
  });
});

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
    const workerEnv = {
      ...env,
      WORKSPACE_STORE: workspace.namespace,
      ANALYSIS_QUEUE: analysisQueue,
      [RESEARCHER_ACTOR_VERIFIER]: (request: Request, currentEnv: WorkerEnv) => {
        const copy = { ...currentEnv } as Record<string | symbol, unknown>;
        delete copy[RESEARCHER_ACTOR_VERIFIER];
        return resolveResearcherActor(request, copy as WorkerEnv, undefined, {
          keySetFor: () => devJwks.keySet,
        });
      },
    } as unknown as WorkerEnv;
    installInvocation(workerEnv, null);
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
            readings: [
              {
                id: 'reading-1',
                interviewId: 'interview-1',
                runId: 'run-1',
                generation: 1,
                specRevision: 1,
                model: { provider: 'gemini', model: 'gemini-4-carbon' },
                execution: { release: '6.0.0', model: 'gemini-4-carbon-001', routedProvider: null },
                completedAt: 1_790_000_015_000,
                summary: 'Evening preparation before teaching.',
              },
            ],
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

  it('fails closed on missing or malformed Access configuration, invalid/hybrid assertions, and service tokens', async () => {
    // Missing Access configuration -> 503
    installReadyEnv({ CF_ACCESS_TEAM_DOMAIN: undefined, CF_ACCESS_AUD: undefined });
    const unconfigured = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=zip`),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(unconfigured.status).toBe(503);
    expect(await unconfigured.json()).toEqual({ error: 'Sign-in is not configured.' });

    // Non-Cloudflare-Access host, bare label without .cloudflareaccess.com, and placeholder audience -> 503
    for (const invalidOverrides of [
      { CF_ACCESS_TEAM_DOMAIN: 'evil.example.com' },
      { CF_ACCESS_TEAM_DOMAIN: 'acme-research' },
      { CF_ACCESS_AUD: 'changeme' },
    ]) {
      installReadyEnv(invalidOverrides);
      const badCfg = await getStudyExport(
        new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=zip`),
        { params: Promise.resolve({ id: STUDY_ID }) },
      );
      expect(badCfg.status).toBe(503);
    }
    expect(workspace.calls).toHaveLength(0);

    // Configured Access, missing header -> 401
    installReadyEnv();
    const missingToken = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=zip`),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(missingToken.status).toBe(401);

    // Wrong audience -> 401
    const wrongAudJwt = await devJwks.mintEmailAssertion(ADA.email, { aud: 'wrongaud9999999999999999' });
    const wrongAud = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=zip`, {
        headers: { [ACCESS_ASSERTION_HEADER]: wrongAudJwt },
      }),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(wrongAud.status).toBe(401);

    // Expired assertion -> 401
    const expiredJwt = await devJwks.mintEmailAssertion(ADA.email, {
      exp: Math.floor(Date.now() / 1000) - 60,
    });
    const expired = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=zip`, {
        headers: { [ACCESS_ASSERTION_HEADER]: expiredJwt },
      }),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(expired.status).toBe(401);

    // Hybrid assertion carrying both email and common_name -> 401
    const hybridJwt = await devJwks.mintAssertion({
      claims: { email: ADA.email, common_name: 'oi-operator-service-token' },
    });
    const hybridRes = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=zip`, {
        headers: { [ACCESS_ASSERTION_HEADER]: hybridJwt },
      }),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(hybridRes.status).toBe(401);

    // Service token carrying common_name without email (even with the app's audience) -> 403 Forbidden
    const serviceJwt = await devJwks.mintServiceAssertion('oi-operator-service-token', { aud: AUD_TAG });
    const serviceRes = await getProjectExport(
      new Request(`${ORIGIN}/api/export/projects/${PROJECT_ID}?format=zip`, {
        headers: { [ACCESS_ASSERTION_HEADER]: serviceJwt },
      }),
      { params: Promise.resolve({ id: PROJECT_ID }) },
    );
    expect(serviceRes.status).toBe(403);
    expect(workspace.calls).toHaveLength(0);
  });

  it('serves study ZIP, Markdown, CSV (including readings), JSON, consent pages, and project exports to a Can read collaborator', async () => {
    seedScriptedStudyExport();
    const token = await devJwks.mintAssertion({ claims: { email: '  ADA@Example.TEST  ' } });
    const headers = { [ACCESS_ASSERTION_HEADER]: token };

    // 1. Study ZIP archive
    const zipRes = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=zip`, { headers }),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(zipRes.status).toBe(200);
    expect(zipRes.headers.get('Content-Type')).toBe('application/zip');
    expect(zipRes.headers.get('Cache-Control')).toBe('no-store');
    expect(workspace.inputs('readExportStudy')[0]).toMatchObject({ actor: ADA, studyId: STUDY_ID });

    const zip = await JSZip.loadAsync(await zipRes.arrayBuffer());
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string')) as StudyExportManifest;
    expect(manifest.schema).toBe(EXPORT_MANIFEST_V2_SCHEMA);
    expect(manifest.counts.interviews).toBe(1);
    expect(manifest.counts.readings).toBe(1);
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

    // 4. Readings CSV, Passages CSV, and structured JSON
    const readingsCsvRes = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=readings-csv`, { headers }),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(readingsCsvRes.status).toBe(200);
    expect(await readingsCsvRes.text()).toContain('Evening preparation before teaching.');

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

  it.each(['zip', 'transcripts'])('starts the project %s before reading study data and checks membership again before completion', async (format) => {
    seedScriptedStudyExport();
    const listed = workspace.handlers.listStudies!;
    let listings = 0;
    workspace.handlers.listStudies = (input) => ++listings === 1 ? listed(input) : { status: 'studies', studies: [] };
    const readStudy = workspace.handlers.readExportStudy!;
    const allowStudy = Promise.withResolvers<void>();
    let readStarted = false;
    workspace.handlers.readExportStudy = async (input) => {
      readStarted = true;
      await allowStudy.promise;
      return readStudy(input);
    };
    const token = await devJwks.mintEmailAssertion(ADA.email);
    const response = getProjectExport(new Request(`${ORIGIN}/api/export/projects/${PROJECT_ID}?format=${format}`, {
      headers: { [ACCESS_ASSERTION_HEADER]: token },
    }), { params: Promise.resolve({ id: PROJECT_ID }) });
    // With the first study unavailable, the response and its project header must still reach the reader.
    try {
      const first = await response;
      const reader = first.body!.getReader();
      expect((await reader.read()).value?.length).toBeGreaterThan(0);
      allowStudy.resolve();
      const tail = async () => { while (!(await reader.read()).done) { /* drain the stream */ } };
      await expect(tail()).rejects.toThrow();
      expect(readStarted).toBe(true);
      expect(listings).toBe(2);
    } finally { allowStudy.resolve(); }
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

    const token = await devJwks.mintEmailAssertion(ADA.email);
    const res = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=transcripts`, {
        headers: { [ACCESS_ASSERTION_HEADER]: token },
      }),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(res.status).toBe(200);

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

  it('exports standalone interview-protocol and analysis-protocol Markdown cleanly for both documented-only and live-configured studies, and includes both inside study.zip', async () => {
    installReadyEnv();
    const adaPerson = personFor(ADA);
    const documentedProto = {
      ...startingProtocol({
        name: 'Ward Handover Transcripts',
        researchQuestion: 'How do nurses coordinate shift handovers?',
        languages: ['en'],
        model: { provider: 'gemini', model: 'gemini-4-neon' },
        readingLanguage: 'en',
      }),
      description: 'Offline ward interviews transcribed from audio.',
      topicAreas: ['Escalation', 'Bed capacity'],
      reading: {
        focus: 'Trace unspoken handover conventions.',
        language: 'en' as const,
        codebook: [
          {
            id: 'code-bed',
            label: 'Bed hold',
            definition: 'Informal bed reservation before admission.',
            addedBy: adaPerson.id,
          },
        ],
      },
    };
    const rev1 = revisionBy(ADA, { studyId: STUDY_ID, revision: 1, protocol: documentedProto });
    const liveRev2 = revisionBy(ADA, { studyId: STUDY_ID, revision: 2 });

    scriptMethod(workspace, 'readExportStudy', (input) => {
      if (input.expectedSnapshot && input.expectedSnapshot !== SNAPSHOT) {
        return { status: 'changed' };
      }
      const requestedRevisions = input.onlyRevisions
        ? [rev1, liveRev2].filter((r) => input.onlyRevisions!.includes(r.revision) || r.revision === 2)
        : [rev1, liveRev2];
      return {
        status: 'found',
        snapshot: SNAPSHOT,
        interviewCount: 0,
        study: {
          id: STUDY_ID,
          projectId: PROJECT_ID,
          revision: 2,
          collecting: 'paused',
          createdAt: 1_790_000_000_000,
          updatedAt: 1_790_000_010_000,
        },
        revisions: requestedRevisions,
        crossCase: [],
        decisions: [],
        memos: [],
        aggregate: null,
        explorations: [],
        people: [adaPerson],
      };
    });
    scriptMethod(workspace, 'readExportInterviews', () => ({
      status: 'page',
      items: [],
      nextCursor: null,
    }));

    const token = await devJwks.mintEmailAssertion(ADA.email);

    // Version 1 is documented-only (paused, 0 live interviews, untouched live defaults): no Live AI interviewer section.
    const docRes = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=interview-protocol&version=1`, {
        headers: { [ACCESS_ASSERTION_HEADER]: token },
      }),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(docRes.status).toBe(200);
    expect(docRes.headers.get('Content-Disposition')).toContain('keeping-up-with-work-interview-protocol.md');
    const docMd = await docRes.text();
    expect(docMd).toContain('# Ward Handover Transcripts — interview protocol');
    expect(docMd).toContain('## Research context');
    expect(docMd).toContain('## Interview guide');
    expect(docMd).not.toContain('## Live AI interviewer');
    expect(docMd).toBe(renderInterviewProtocolMarkdown(rev1, new Map([[adaPerson.id, adaPerson]])));

    // Default (current revision 2) is live-configured: includes Live AI interviewer details.
    const liveRes = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=interview-protocol`, {
        headers: { [ACCESS_ASSERTION_HEADER]: token },
      }),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(liveRes.status).toBe(200);
    const liveMd = await liveRes.text();
    expect(liveMd).toContain('# Keeping up with work — interview protocol');
    expect(liveMd).toContain('## Live AI interviewer');
    expect(liveMd).toContain('Interviewer model: gemini-4-carbon (gemini)');
    expect(liveMd).toContain('- Interviewer reasoning: low');

    const customEffortRev = {
      ...rev1,
      protocol: {
        ...rev1.protocol,
        conversationReasoning: 'high' as const,
        models: {
          interview: { provider: 'claude' as const, model: 'claude-sonnet-5-5', effort: 'high' as const },
          reading: { provider: 'openai' as const, model: 'gpt-6.2-sol', effort: 'xhigh' as const },
          crossCase: { provider: 'gemini' as const, model: 'gemini-4-argon', effort: 'max' as const },
          explore: { provider: 'openrouter' as const, model: 'openai/gpt-6.2-sol', effort: 'minimal' as const },
        },
      },
    };
    const peopleMap = new Map([[adaPerson.id, adaPerson]]);
    const customIvMd = renderInterviewProtocolMarkdown(customEffortRev, peopleMap, { liveCollectionUsed: true });
    expect(customIvMd).toContain('- Interviewer reasoning: high');
    const customAnMd = renderAnalysisProtocolMarkdown(customEffortRev, peopleMap);
    expect(customAnMd).toContain('- Reading reasoning: xhigh');
    expect(customAnMd).toContain('- Comparison reasoning: max');
    expect(customAnMd).toContain('- Explore reasoning: minimal');
    const customInstMd = renderInstructionsMarkdown(customEffortRev, peopleMap);
    expect(customInstMd).toContain('- Interviewer reasoning: high');
    expect(customInstMd).toContain('- Reading reasoning: xhigh');
    expect(customInstMd).toContain('- Comparison reasoning: max');
    expect(customInstMd).toContain('- Explore reasoning: minimal');

    // Analysis protocol Markdown for version 1 includes research question, focus, models, and codebook definition + author.
    const analysisRes = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=analysis-protocol&version=1`, {
        headers: { [ACCESS_ASSERTION_HEADER]: token },
      }),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(analysisRes.status).toBe(200);
    expect(analysisRes.headers.get('Content-Disposition')).toContain('-analysis-protocol.md');
    const analysisMd = await analysisRes.text();
    expect(analysisMd).toContain('# Ward Handover Transcripts — analysis protocol');
    expect(analysisMd).toContain('Trace unspoken handover conventions.');
    expect(analysisMd).toContain('**Bed hold** (`code-bed`, added by Ada) — Informal bed reservation before admission.');
    expect(analysisMd).toBe(renderAnalysisProtocolMarkdown(rev1, new Map([[adaPerson.id, adaPerson]])));

    // Invalid and missing versions fail cleanly.
    const badVersion = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=interview-protocol&version=0`, {
        headers: { [ACCESS_ASSERTION_HEADER]: token },
      }),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(badVersion.status).toBe(400);

    const missingVersion = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}?format=analysis-protocol&version=99`, {
        headers: { [ACCESS_ASSERTION_HEADER]: token },
      }),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(missingVersion.status).toBe(404);

    // study.zip includes interview-protocol/version-<v>.md and analysis-protocol/version-<v>.md in archive & manifest.json.
    const zipRes = await getStudyExport(
      new Request(`${ORIGIN}/api/export/studies/${STUDY_ID}`, {
        headers: { [ACCESS_ASSERTION_HEADER]: token },
      }),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );
    expect(zipRes.status).toBe(200);
    const zip = await JSZip.loadAsync(await zipRes.arrayBuffer());
    expect(await zip.file('interview-protocol/version-1.md')?.async('string')).toBe(docMd);
    expect(await zip.file('interview-protocol/version-2.md')?.async('string')).toBe(liveMd);
    expect(await zip.file('analysis-protocol/version-1.md')?.async('string')).toBe(analysisMd);
    const readme = await zip.file('README.md')!.async('string');
    expect(readme).toContain('`interview-protocol/version-<v>.md`');
    expect(readme).toContain('`analysis-protocol/version-<v>.md`');
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string')) as StudyExportManifest;
    expect(manifest.files.map((f) => f.name)).toEqual(
      expect.arrayContaining([
        'interview-protocol/version-1.md',
        'interview-protocol/version-2.md',
        'analysis-protocol/version-1.md',
        'analysis-protocol/version-2.md',
      ]),
    );
  });
});
