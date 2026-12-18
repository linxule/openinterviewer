import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { EXPORT_V6_MAX_PAGE_BYTES } from '../../cloudflare/workspace/exports';
import { serializedBytes } from '../../src/lib/byteSize';
import {
  createProjectExportZipStream,
  createProjectTranscriptsV2Stream,
  createStudyExportZipStream,
  createStudySingleExportStream,
  EXPORT_MANIFEST_V2_SCHEMA,
  ExportSnapshotChangedError,
  hasProjectTranscriptsV2CompleteMarker,
  hasTranscriptsV2CompleteMarker,
  renderConsentPageMarkdown,
  type ExportV6Port,
  type ProjectExportManifest,
  type StudyExportManifest,
} from '../../src/lib/export/v6';
import type { ExplorationAnswer } from '../../src/lib/exploration/types';
import type { Code, Protocol } from '../../src/lib/protocol/types';
import { targetKey, type Reading } from '../../src/lib/reading/types';
import { createDurableWorkspaceMethods } from '../../src/lib/storage/durableObject';
import type { StoredAggregateSynthesis, StoredInterview } from '../../src/types';
import { makeProtocol } from '../fixtures/protocol';
import { restoreRefuses, sweep } from './conversationFixtures';
import { sql, T0 } from './fixtures';
import { testEnv, workspaceStub } from './helpers';
import { CODE, inObject, OTHER_STUDY, seedComparison, seedInterview, seedRecord, seedWorkspace, STUDY } from './marksFixtures';
import { EDITOR, NIGHT, NOBODY, OPERATOR, OUTSIDER, OWNER, READER, ROOT, idOf } from './peopleFixtures';

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function readBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function readPartialUntilError(stream: ReadableStream<Uint8Array>): Promise<{ error: unknown; bytes: Uint8Array }> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new Error('expected stream to abort with snapshot change error');
      if (value && value.byteLength > 0) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
  } catch (error) {
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { error, bytes: merged };
  }
}

function methodsClient() {
  return createDurableWorkspaceMethods({
    namespace: testEnv.WORKSPACE_STORE,
    workspaceId: testEnv.WORKSPACE_ID,
    jurisdiction: '',
    rateLimitSalt: String(testEnv.RATE_LIMIT_SALT),
  });
}

/** Wraps the real `createDurableWorkspaceMethods` client as an `ExportV6Port`, with optional hooks for deterministic mid-export mutation injection. */
function exportPort(hooks: {
  onBeforePage?: (pageIndex: number, cursor: number | null) => Promise<void>;
  onBeforeVerify?: () => Promise<void>;
} = {}): ExportV6Port {
  const client = methodsClient();
  let pageIndex = 0;
  return {
    readExportStudy: async (input) => {
      if (input.expectedSnapshot !== undefined) {
        await hooks.onBeforeVerify?.();
      }
      return client.readExportStudy(input);
    },
    readExportInterviews: async (input) => {
      pageIndex += 1;
      await hooks.onBeforePage?.(pageIndex, input.cursor);
      return client.readExportInterviews(input);
    },
    listProjects: (input) => client.listProjects(input),
    listStudies: (input) => client.listStudies(input),
  };
}

function multilingualProtocol(): Protocol {
  const secondCode: Code = {
    id: 'code-repair',
    label: 'Repairing trust',
    definition: 'Checking output by hand.',
    addedBy: idOf(OWNER),
  };
  return makeProtocol({
    name: 'Night shift handovers',
    languages: ['en', 'fr'],
    consent: {
      label: { en: 'Research consent', fr: 'Consentement à la recherche' },
      blocks: [
        {
          text: {
            en: 'This study examines how night-shift teams hand over unfinished work.',
            fr: 'Cette étude examine comment les équipes de nuit transmettent le travail en cours.',
          },
        },
        {
          text: {
            en: 'An AI interviewer conducts this conversation, and your responses are processed by AI services chosen by the researcher.',
            fr: 'Un entretien mené par une IA recueille vos réponses, traitées par les services choisis par l’équipe de recherche.',
          },
        },
      ],
      acceptLabel: {
        en: 'I agree — begin the interview',
        fr: 'J’accepte — commencer l’entretien',
      },
    },
    thankYou: {
      en: 'Thank you for sharing your shift notes.',
      fr: 'Merci d’avoir partagé votre expérience.',
    },
    instructions: [
      { title: '', text: 'Ask one question at a time. When an answer is general, ask for a concrete shift.' },
    ],
    reading: {
      focus: 'Read for how teams decide what to hand over and what to drop.',
      codebook: [CODE, secondCode],
      language: 'en',
    },
  });
}

describe('6.0 Durable Object export reads and Export v2 archives', () => {
  it('allows Owner, Can edit, and Can read to export while refusing outsiders, non-member installation owners, and operators', async () => {
    await seedWorkspace();
    await seedInterview('iv-1', [{ i: 'Tell me about last night.' }, { p: 'We handed two tickets over.' }], { number: 1 });
    const stub = workspaceStub();

    for (const allowed of [OWNER, EDITOR, READER]) {
      const studyReply = await stub.readExportStudy({ actor: allowed, studyId: STUDY });
      expect(studyReply.status).toBe('found');
      if (studyReply.status !== 'found') throw new Error('expected found');
      expect(studyReply.interviewCount).toBe(1);

      const pageReply = await stub.readExportInterviews({
        actor: allowed,
        studyId: STUDY,
        cursor: null,
        maximum: 10,
        expectedSnapshot: studyReply.snapshot,
      });
      expect(pageReply.status).toBe('page');
      if (pageReply.status === 'page') {
        expect(pageReply.items).toHaveLength(1);
        expect(pageReply.items[0].interview.number).toBe(1);
      }
    }

    for (const denied of [OUTSIDER, ROOT, NOBODY]) {
      expect(await stub.readExportStudy({ actor: denied, studyId: STUDY })).toEqual({ status: 'not-found' });
      expect(await stub.readExportInterviews({ actor: denied, studyId: STUDY, cursor: null, maximum: 10 })).toEqual({ status: 'not-found' });
    }

    expect(await stub.readExportStudy({ actor: OPERATOR, studyId: STUDY })).toEqual({ status: 'forbidden' });
    expect(await stub.readExportInterviews({ actor: OPERATOR, studyId: STUDY, cursor: null, maximum: 10 })).toEqual({ status: 'forbidden' });
  });

  it('exports a mixed 5.x and 6.0 study with human passages, readings, decisions, memos, multilingual consent pages, and author names', async () => {
    await seedWorkspace();
    const stub = workspaceStub();

    const savedRev = await stub.saveRevision({
      actor: OWNER,
      studyId: STUDY,
      expectedRevision: 1,
      idempotencyKey: 'save-rev-2-idempotency-key',
      protocol: multilingualProtocol(),
      now: T0 + 10,
    });
    expect(savedRev.status).toBe('saved');

    // Interview 1: 5.x stored record with an omitted system slot at position 2, consent provenance, and a 5.x synthesis.
    const v5Record: StoredInterview = {
      id: 'iv-v5',
      studyId: STUDY,
      studyName: 'Keeping up with work',
      studyRevision: 1,
      interviewLanguage: 'en',
      consentHash: 'sha256:consent-v5-hash',
      consentAcceptedAt: T0 - 500,
      aiTransport: 'cloudflare-gateway',
      consentTransport: 'cloudflare-gateway',
      providerCommitment: 'fixed',
      conductedByProvider: 'gemini',
      conductedByModel: 'gemini-3-flash',
      conductedWithInstructions: 'Ask brief, open questions.',
      participantProfile: { id: 'iv-v5', fields: [], rawContext: '', timestamp: T0 - 400 },
      transcript: [
        { id: 'm1', role: 'ai', content: 'How did the handover start?', timestamp: T0 - 400 },
        { id: 'm2', role: 'system', content: 'internal marker', timestamp: T0 - 399 },
        { id: 'm3', role: 'user', content: 'We left two low-priority alerts for morning.', timestamp: T0 - 398 },
      ],
      synthesis: null,
      behaviorData: { timePerTopic: {}, messagesPerTopic: {}, topicsExplored: [], contradictions: [] },
      createdAt: T0 - 400,
      completedAt: T0 - 350,
      status: 'completed',
    };
    await seedRecord('iv-v5', JSON.stringify(v5Record), 1);
    await sql(
      `INSERT INTO analysis (interview_id, status, current_generation, attempts, last_attempt_at, study_revision, synthesis_json, provenance_json, updated_at)
       VALUES ('iv-v5', 'complete', 1, 1, ?, 1, ?, ?, ?)`,
      T0 - 300,
      JSON.stringify({
        statedPreferences: [],
        revealedPreferences: [],
        themes: [],
        contradictions: [],
        keyInsights: ['Morning crew picks up routine alerts.'],
        bottomLine: 'Routine alerts were deferred until the morning shift.',
      }),
      JSON.stringify({
        aiProvider: 'gemini',
        requestedAiModel: 'gemini-3-flash',
        aiModel: 'gemini-3-flash-2026-08',
        generatedAt: T0 - 300,
        aiTransport: 'cloudflare-gateway',
      }),
      T0 - 300,
    );

    // Mark a human passage on the 5.x interview's participant turn (1-based position 3, preserving the system slot at 2).
    const v5Passage = await stub.addPassage({
      actor: EDITOR,
      interviewId: 'iv-v5',
      span: { turn: 3, start: 8, end: 31 },
      code: { codeId: CODE.id },
      now: T0 + 15,
    });
    expect(v5Passage.status).toBe('added');

    // Interview 2: 6.0 French server-turn interview with a formula-like prefix to verify CSV neutralization vs raw JSONL.
    const digest2 = 'digest-of-iv-v6';
    await sql(
      `INSERT INTO sessions (id_digest, study_id, link_id, revision, language, accepted_at, last_turn_at, ends_by, ended_at, ended_how)
       VALUES (?, ?, 'link-1', 2, 'fr', ?, ?, ?, ?, 'concluded')`,
      digest2, STUDY, T0 + 20, T0 + 40, T0 + 5_000, T0 + 45,
    );
    await sql(
      `INSERT INTO interviews (id, study_id, created_at, completed_at, number, session_digest, ending)
       VALUES ('iv-v6', ?, ?, ?, 2, ?, 'concluded')`,
      STUDY, T0 + 20, T0 + 45, digest2,
    );
    await sql(
      `INSERT INTO turns (session_digest, seq, at, role, text, message_id, reply_json)
       VALUES (?, 1, ?, 'interviewer', 'Comment s’est passée la relève ?', null, ?)`,
      digest2,
      T0 + 21,
      JSON.stringify({
        covered: ['opening'],
        revisit: [],
        profile: [],
        concludes: false,
        execution: { release: '6.0.0', model: 'gemini-4-hydrogen-001', routedProvider: null },
      }),
    );
    const participantFrText = '=SUM(1,2) Nous avons vérifié chaque dossier manuellement avant 6h.';
    await sql(
      `INSERT INTO turns (session_digest, seq, at, role, text, message_id, reply_json)
       VALUES (?, 2, ?, 'participant', ?, 'msg-fr-2', null)`,
      digest2,
      T0 + 30,
      participantFrText,
    );

    // Seed a 6.0 model reading + analysis_runs row + one located model passage and one unlocated model passage.
    await sql(
      `INSERT INTO analysis_runs (id, kind, study_id, interview_id, generation, spec_revision, collection_revision, model_json, recovery_epoch, state, allocated_at, updated_at, dispatch_state, terminal_at, terminal_receipt_json)
       VALUES ('run-read-1', 'reading', ?, 'iv-v6', 1, 2, 2, ?, 'ep-1', 'complete', ?, ?, 'none', ?, ?)`,
      STUDY,
      JSON.stringify({ provider: 'gemini', model: 'gemini-4-hydrogen' }),
      T0 + 50,
      T0 + 55,
      T0 + 55,
      JSON.stringify({ execution: { release: '6.0.0', model: 'gemini-4-hydrogen-001', routedProvider: null } }),
    );
    const readingRow: Reading = {
      id: 'reading-1',
      interviewId: 'iv-v6',
      runId: 'run-read-1',
      summary: 'The night team verified every handover record by hand before 06:00.',
    };
    await sql(
      `INSERT INTO readings (id, interview_id, run_id, summary) VALUES ('reading-1', 'iv-v6', 'run-read-1', ?)`,
      readingRow.summary,
    );
    const locatedQuote = 'vérifié chaque dossier manuellement';
    const startIdx = participantFrText.indexOf(locatedQuote);
    await sql(
      `INSERT INTO passages (id, interview_id, reading_id, span_turn, span_start, span_end, text, code_id, model_reason)
       VALUES ('p-model-loc', 'iv-v6', 'reading-1', 2, ?, ?, ?, ?, 'Manual verification before shift change.')`,
      startIdx,
      startIdx + locatedQuote.length,
      locatedQuote,
      CODE.id,
    );
    await sql(
      `INSERT INTO passages (id, interview_id, reading_id, span_turn, span_start, span_end, text, code_id, model_reason)
       VALUES ('p-model-unloc', 'iv-v6', 'reading-1', null, null, null, 'paraphrased quote not in transcript', null, 'Paraphrased.')`,
    );

    // Add a human passage by OWNER on Interview 2, plus researcher decisions (recode located passage, exclude unlocated passage).
    const humanP2 = await stub.addPassage({
      actor: OWNER,
      interviewId: 'iv-v6',
      span: { turn: 2, start: 10, end: 20 },
      code: { codeId: 'code-repair' },
      now: T0 + 58,
    });
    expect(humanP2.status).toBe('added');

    expect((await stub.setDecision({
      actor: EDITOR,
      target: { kind: 'passage', passageId: 'p-model-loc' },
      expectedVersion: 0,
      change: { kind: 'set-code', code: { codeId: 'code-repair' } },
      now: T0 + 60,
    })).status).toBe('saved');

    expect((await stub.setDecision({
      actor: OWNER,
      target: { kind: 'passage', passageId: 'p-model-unloc' },
      expectedVersion: 0,
      change: { kind: 'exclude' },
      now: T0 + 61,
    })).status).toBe('saved');

    // Seed a cross-case comparison + run_sources + pattern decision.
    await sql(
      `INSERT INTO analysis_runs (id, kind, study_id, spec_revision, model_json, recovery_epoch, state, allocated_at, updated_at, dispatch_state, terminal_at, terminal_receipt_json)
       VALUES ('run-of-comp-1', 'crossCase', ?, 2, ?, 'ep-1', 'complete', ?, ?, 'none', ?, ?)`,
      STUDY,
      JSON.stringify({ provider: 'gemini', model: 'gemini-4-hydrogen' }),
      T0 + 70,
      T0 + 75,
      T0 + 75,
      JSON.stringify({ execution: { release: '6.0.0', model: 'gemini-4-hydrogen-001', routedProvider: null } }),
    );
    await seedComparison('comp-1', STUDY, 'pat-1');
    await sql(
      `INSERT INTO run_sources (run_id, ord, interview_id, passage_id, text, code_id)
       VALUES ('run-of-comp-1', 0, 'iv-v6', 'p-model-loc', ?, 'code-repair'),
              ('run-of-comp-1', 1, 'iv-v5', null, null, null)`,
      locatedQuote,
    );
    expect((await stub.setDecision({
      actor: OWNER,
      target: { kind: 'pattern', crossCaseId: 'comp-1', patternId: 'pat-1' },
      expectedVersion: 0,
      change: { kind: 'accept' },
      now: T0 + 76,
    })).status).toBe('saved');

    // Add memos across all 5 target kinds (study, code, pattern, interview, passage) and edit the study memo.
    const studyMemo = await stub.addMemo({ actor: OWNER, studyId: STUDY, target: { kind: 'study' }, text: '=Note: compare night vs morning.', now: T0 + 80 });
    expect(studyMemo.status).toBe('added');
    if (studyMemo.status === 'added') {
      expect((await stub.editMemo({
        actor: OWNER,
        memoId: studyMemo.memo.id,
        expectedAt: studyMemo.memo.at,
        text: '=Note: compare night vs morning crews.',
        now: T0 + 81,
      })).status).toBe('saved');
    }
    expect((await stub.addMemo({ actor: EDITOR, studyId: STUDY, target: { kind: 'code', codeId: 'code-repair' }, text: 'Used whenever staff double-check.', now: T0 + 82 })).status).toBe('added');
    expect((await stub.addMemo({ actor: OWNER, studyId: STUDY, target: { kind: 'pattern', crossCaseId: 'comp-1', patternId: 'pat-1' }, text: 'Hold for follow-up study.', now: T0 + 83 })).status).toBe('added');
    expect((await stub.addMemo({ actor: EDITOR, studyId: STUDY, target: { kind: 'interview', interviewId: 'iv-v6' }, text: 'Rich French handover account.', now: T0 + 84 })).status).toBe('added');
    expect((await stub.addMemo({ actor: OWNER, studyId: STUDY, target: { kind: 'passage', passageId: 'p-model-loc' }, text: 'Key quote on manual verification.', now: T0 + 85 })).status).toBe('added');

    // Seed legacy 5.x aggregate synthesis and saved Explore answer to ensure upgraded data exports cleanly in study.json.
    const legacyAgg: StoredAggregateSynthesis = {
      studyId: STUDY,
      studyRevision: 1,
      interviewIds: ['iv-v5'],
      interviewCount: 1,
      commonThemes: [],
      divergentViews: [],
      keyFindings: ['Routine alerts deferred.'],
      researchImplications: [],
      bottomLine: 'Routine alerts wait for morning.',
      generatedAt: T0 - 200,
      savedAt: T0 - 200,
      aiProvider: 'gemini',
      requestedAiModel: 'gemini-3-flash',
      aiModel: 'gemini-3-flash-2026-08',
    };
    await sql(`INSERT INTO aggregates (study_id, aggregate_json, saved_at) VALUES (?, ?, ?)`, STUDY, JSON.stringify(legacyAgg), T0 - 200);
    const legacyExp: ExplorationAnswer = {
      id: 'exp-1',
      studyId: STUDY,
      question: 'Which alerts waited until morning?',
      scope: {
        studyId: STUDY,
        selection: {},
        sources: [{ interviewId: 'iv-v5', studyRevision: 1, contentHash: 'b'.repeat(64) }],
        totalSaved: 1,
        selectedCount: 1,
        excludedCount: 0,
        unknownProfileCount: 0,
        pendingAnalysisCount: 0,
        sourceFingerprint: 'c'.repeat(64),
      },
      createdAt: T0 - 190,
      updatedAt: T0 - 185,
      status: 'complete',
      requestFingerprint: 'a'.repeat(64),
      result: {
        answer: 'Two low-priority alerts waited.',
        findings: [],
        limitations: [],
      },
      execution: {
        provider: 'gemini',
        requestedModel: 'gemini-3-flash',
        model: 'gemini-3-flash-2026-08',
        aiTransport: 'cloudflare-gateway',
      },
    };
    await sql(
      `INSERT INTO exploration_answers (id, study_id, record_json, request_fingerprint, created_at, updated_at, status)
       VALUES ('exp-1', ?, ?, ?, ?, ?, 'complete')`,
      STUDY, JSON.stringify(legacyExp), 'a'.repeat(64), T0 - 190, T0 - 185,
    );

    // Export as Can read collaborator (READER)!
    const client = methodsClient();
    const exportStudy = await client.readExportStudy({ actor: READER, studyId: STUDY });
    expect(exportStudy.status).toBe('found');
    if (exportStudy.status !== 'found') throw new Error('expected found');
    expect(exportStudy.interviewCount).toBe(2);

    const zipBytes = await readBytes(
      createStudyExportZipStream({
        port: exportPort(),
        actor: READER,
        found: exportStudy,
        pageSize: 1,
      }),
    );
    const zip = await JSZip.loadAsync(zipBytes);

    const manifestRaw = await zip.file('manifest.json')?.async('string');
    expect(manifestRaw).toBeTruthy();
    const manifest = JSON.parse(manifestRaw!) as StudyExportManifest;
    expect(manifest.schema).toBe(EXPORT_MANIFEST_V2_SCHEMA);
    expect(manifest.complete).toBe(true);
    expect(manifest.counts).toEqual({
      versions: 2,
      interviews: 2,
      turns: 4,
      readings: 1,
      passages: 4,
      codes: 2,
      memos: 5,
      comparisons: 1,
    });

    // Every file in manifest.json matches its actual unzipped byte length and SHA-256 digest, with zero ethics lectures.
    for (const entry of manifest.files) {
      const file = zip.file(entry.name);
      expect(file, `missing ${entry.name}`).toBeTruthy();
      const content = await file!.async('uint8array');
      expect(content.byteLength, `byte size for ${entry.name}`).toBe(entry.bytes);
      expect(sha256Hex(content), `sha256 for ${entry.name}`).toBe(entry.sha256);

      const text = new TextDecoder().decode(content);
      expect(text).not.toMatch(/remain responsible|ethics approval requires|before you share it with an AI/i);
    }

    // Multilingual rendered consent pages match renderConsentPageMarkdown for v2 in both en and fr.
    const rev2 = exportStudy.revisions.find((rev) => rev.revision === 2)!;
    const peopleById = new Map(exportStudy.people.map((person) => [person.id, person]));
    expect(await zip.file('consent/version-2-en.md')!.async('string')).toBe(renderConsentPageMarkdown(rev2, 'en', peopleById));
    expect(await zip.file('consent/version-2-fr.md')!.async('string')).toBe(renderConsentPageMarkdown(rev2, 'fr', peopleById));
    expect(await zip.file('consent/version-2-fr.md')!.async('string')).toContain('Cette étude examine comment les équipes de nuit');
    expect(await zip.file('instructions/version-2.md')!.async('string')).toContain('Ask one question at a time. When an answer is general, ask for a concrete shift.');

    // JSONL holds raw unescaped strings, both 5.x and 6.0 provenance, human & model passages, effective recodes/exclusions, and author names.
    const jsonlLines = (await zip.file('interviews.jsonl')!.async('string')).trim().split('\n').map((line) => JSON.parse(line));
    expect(jsonlLines).toHaveLength(2);
    expect(jsonlLines[0].interview).toMatchObject({
      number: 1,
      id: 'iv-v5',
      format: 'v5',
      version: 1,
      ending: null,
    });
    expect(jsonlLines[0].legacyV5).toMatchObject({
      consentHash: 'sha256:consent-v5-hash',
      providerCommitment: 'fixed',
      analysisProvider: 'gemini',
      analysisRequestedModel: 'gemini-3-flash',
      analysisServedModel: 'gemini-3-flash-2026-08',
    });
    // System message at slot 2 was omitted, keeping participant turn at 1-based position 3!
    expect(jsonlLines[0].turns.map((turn: { turn: number; role: string }) => [turn.turn, turn.role])).toEqual([
      [1, 'interviewer'],
      [3, 'participant'],
    ]);
    expect(jsonlLines[0].passages).toHaveLength(1);
    expect(jsonlLines[0].passages[0]).toMatchObject({
      source: 'person',
      span: { turn: 3, start: 8, end: 31 },
      addedByName: 'editor',
      effectiveCodeLabel: 'Letting go',
      effectiveStatus: 'active',
    });

    expect(jsonlLines[1].interview).toMatchObject({
      number: 2,
      id: 'iv-v6',
      format: 'v6',
      version: 2,
      language: 'fr',
      ending: 'concluded',
    });
    expect(jsonlLines[1].turns[1].text).toBe(participantFrText); // Unmodified raw string in JSONL!
    const recodedPassage = jsonlLines[1].passages.find((p: { id: string }) => p.id === 'p-model-loc');
    expect(recodedPassage).toMatchObject({
      source: 'reading',
      effectiveCodeId: 'code-repair',
      effectiveCodeLabel: 'Repairing trust',
      effectiveStatus: 'active',
      decisionByName: 'editor',
    });
    const excludedPassage = jsonlLines[1].passages.find((p: { id: string }) => p.id === 'p-model-unloc');
    expect(excludedPassage).toMatchObject({
      source: 'reading',
      span: null,
      located: false,
      effectiveStatus: 'excluded',
      decisionByName: 'owner',
    });

    // CSV neutralizes formula-leading cells (`'=SUM...`, `'=Note...`) while preserving columns.
    const turnsCsv = await zip.file('turns.csv')!.async('string');
    expect(turnsCsv).toContain("'=SUM(1,2) Nous avons vérifié chaque dossier manuellement avant 6h.");
    const memosCsv = await zip.file('memos.csv')!.async('string');
    expect(memosCsv).toContain("'=Note: compare night vs morning crews.");

    // study.json holds cross-case comparison provenance/sources, pattern decision, people directory, and upgraded 5.x records.
    const studyJson = JSON.parse(await zip.file('study.json')!.async('string'));
    expect(studyJson.comparisons[0]).toMatchObject({
      id: 'comp-1',
      requestedModel: { provider: 'gemini', model: 'gemini-4-hydrogen' },
      execution: { release: '6.0.0', model: 'gemini-4-hydrogen-001', routedProvider: null },
      completedAt: new Date(T0 + 75).toISOString(),
      sources: [
        { interviewId: 'iv-v6', passageIds: ['p-model-loc'] },
        { interviewId: 'iv-v5', passageIds: [] },
      ],
    });
    expect(studyJson.comparisons[0].patterns[0].decision).toMatchObject({
      byName: 'owner',
      change: { kind: 'accept' },
    });
    expect(studyJson.legacyV5Aggregate).toBeTruthy();
    expect(studyJson.explorations).toHaveLength(1);

    // Deleting the study is Owner-only and leaves zero dangling references for backup/import!
    expect(await stub.deleteStudy({ actor: READER, studyId: STUDY, now: T0 + 100 })).toEqual({ status: 'forbidden' });
    expect(await stub.deleteStudy({ actor: EDITOR, studyId: STUDY, now: T0 + 100 })).toEqual({ status: 'forbidden' });
    expect(await stub.deleteStudy({ actor: OWNER, studyId: STUDY, now: T0 + 100 })).toEqual({ status: 'deleted' });
    await sweep();
    expect(await restoreRefuses()).toEqual({});
  });

  it('streams >500 interviews in both study and project Export v2 without hitting any interview-count cap', async () => {
    await seedWorkspace();
    const secondStudy = 'study-night-2';
    await sql('INSERT INTO studies (id, revision, created_at, updated_at, project_id) VALUES (?, 1, ?, ?, ?)', secondStudy, T0 + 1, T0 + 1, NIGHT);
    await sql(
      'INSERT INTO study_revisions (study_id, revision, created_at, created_by, protocol_json) VALUES (?, 1, ?, ?, ?)',
      secondStudy,
      T0 + 1,
      idOf(OWNER),
      JSON.stringify(makeProtocol({ name: 'Morning follow-ups' })),
    );

    // Batch-insert 525 kept 6.0 interviews in STUDY and 12 in secondStudy (537 total > old 500 cap!).
    await inObject((ws) => {
      ws.storage.transactionSync(() => {
        for (let n = 1; n <= 525; n += 1) {
          const digest = `bulk-s1-${n}`;
          ws.sql.exec(
            `INSERT INTO sessions (id_digest, study_id, link_id, revision, language, accepted_at, last_turn_at, ends_by, ended_at, ended_how)
             VALUES (?, ?, 'link-1', 1, 'en', ?, ?, ?, ?, 'finished')`,
            digest, STUDY, T0 + n, T0 + n, T0 + n + 1000, T0 + n,
          );
          ws.sql.exec(
            `INSERT INTO interviews (id, study_id, created_at, completed_at, number, session_digest, ending)
             VALUES (?, ?, ?, ?, ?, ?, 'finished')`,
            `iv-bulk-${n}`, STUDY, T0 + n, T0 + n, n, digest,
          );
          ws.sql.exec(
            `INSERT INTO turns (session_digest, seq, at, role, text, message_id, reply_json)
             VALUES (?, 1, ?, 'participant', ?, ?, null)`,
            digest, T0 + n, `Participant answer number ${n}.`, `msg-${n}`,
          );
        }
        for (let n = 1; n <= 12; n += 1) {
          const digest = `bulk-s2-${n}`;
          ws.sql.exec(
            `INSERT INTO sessions (id_digest, study_id, link_id, revision, language, accepted_at, last_turn_at, ends_by, ended_at, ended_how)
             VALUES (?, ?, 'link-2', 1, 'en', ?, ?, ?, ?, 'finished')`,
            digest, secondStudy, T0 + n, T0 + n, T0 + n + 1000, T0 + n,
          );
          ws.sql.exec(
            `INSERT INTO interviews (id, study_id, created_at, completed_at, number, session_digest, ending)
             VALUES (?, ?, ?, ?, ?, ?, 'finished')`,
            `iv-s2-${n}`, secondStudy, T0 + n, T0 + n, n, digest,
          );
          ws.sql.exec(
            `INSERT INTO turns (session_digest, seq, at, role, text, message_id, reply_json)
             VALUES (?, 1, ?, 'participant', ?, ?, null)`,
            digest, T0 + n, `Second study answer ${n}.`, `msg-s2-${n}`,
          );
        }
      });
    });

    const client = methodsClient();
    const port = exportPort();
    const study1 = await client.readExportStudy({ actor: READER, studyId: STUDY });
    expect(study1.status).toBe('found');
    if (study1.status !== 'found') throw new Error('expected found');
    expect(study1.interviewCount).toBe(525);

    const studyZipBytes = await readBytes(
      createStudyExportZipStream({ port, actor: READER, found: study1, pageSize: 100 }),
    );
    const studyZip = await JSZip.loadAsync(studyZipBytes);
    const studyManifest = JSON.parse(await studyZip.file('manifest.json')!.async('string')) as StudyExportManifest;
    expect(studyManifest.counts.interviews).toBe(525);
    expect(studyManifest.counts.turns).toBe(525);

    const jsonlNumbers = (await studyZip.file('interviews.jsonl')!.async('string'))
      .trim()
      .split('\n')
      .map((line) => (JSON.parse(line) as { interview: { number: number } }).interview.number);
    expect(jsonlNumbers).toHaveLength(525);
    expect(jsonlNumbers[0]).toBe(1);
    expect(jsonlNumbers[524]).toBe(525);

    // Project export across both studies (537 interviews > old 500 project wall): both ZIP and Markdown complete with final markers!
    const projectsReply = await client.listProjects({ actor: READER });
    if (projectsReply.status !== 'projects') throw new Error('expected projects');
    const nightProject = projectsReply.projects.find((p) => p.id === NIGHT)!;
    const studiesReply = await client.listStudies({ actor: READER, projectId: NIGHT, now: T0 + 2000 });
    if (studiesReply.status !== 'studies') throw new Error('expected studies');

    const prepared = { project: nightProject, studyIds: studiesReply.studies.map((study) => study.id) };

    const projectZipBytes = await readBytes(
      createProjectExportZipStream({
        port,
        actor: READER,
        prepared,
        pageSize: 120,
      }),
    );
    const projectZip = await JSZip.loadAsync(projectZipBytes);
    const projectManifest = JSON.parse(await projectZip.file('project-manifest.json')!.async('string')) as ProjectExportManifest;
    expect(projectManifest.counts).toEqual({ studies: 2, interviews: 537 });

    const projectMd = new TextDecoder().decode(
      await readBytes(
        createProjectTranscriptsV2Stream({
          port,
          actor: READER,
          prepared,
          pageSize: 150,
        }),
      ),
    );
    expect(hasProjectTranscriptsV2CompleteMarker(projectMd)).toBe(true);
    expect(projectMd).toContain('Participant answer number 525.');
    expect(projectMd).toContain('Second study answer 12.');
  });

  it('detects mid-export study mutations without writing a false-complete archive or marker, while ignoring edits to other studies', async () => {
    await seedWorkspace();
    for (let n = 1; n <= 4; n += 1) {
      await seedInterview(`iv-${n}`, [{ p: `Answer ${n}` }], { number: n });
    }
    const stub = workspaceStub();
    const client = methodsClient();

    // 1. Mutating ANOTHER study mid-export does NOT invalidate STUDY's snapshot.
    const baseline = await client.readExportStudy({ actor: READER, studyId: STUDY });
    if (baseline.status !== 'found') throw new Error('expected found');
    const unaffectedMd = new TextDecoder().decode(
      await readBytes(
        createStudySingleExportStream({
          port: exportPort({
            onBeforePage: async (pageIndex) => {
              if (pageIndex === 2) {
                await seedInterview('other-iv-1', [{ p: 'Unrelated study turn' }], { studyId: OTHER_STUDY, number: 1 });
              }
            },
          }),
          actor: READER,
          found: baseline,
          format: 'transcripts',
          pageSize: 2,
        }),
      ),
    );
    expect(hasTranscriptsV2CompleteMarker(unaffectedMd)).toBe(true);

    // 2. Mutating STUDY between page 1 and page 2 aborts the ZIP stream without writing manifest.json or central directory!
    const snapMidPage = await client.readExportStudy({ actor: READER, studyId: STUDY });
    if (snapMidPage.status !== 'found') throw new Error('expected found');

    const abortedZip = await readPartialUntilError(
      createStudyExportZipStream({
        port: exportPort({
          onBeforePage: async (pageIndex) => {
            if (pageIndex === 2) {
              const added = await stub.addMemo({
                actor: EDITOR,
                studyId: STUDY,
                target: { kind: 'study' },
                text: 'Concurrent memo added mid-export.',
                now: T0 + 500,
              });
              expect(added.status).toBe('added');
            }
          },
        }),
        actor: READER,
        found: snapMidPage,
        pageSize: 2,
      }),
    );
    expect(abortedZip.error).toBeInstanceOf(ExportSnapshotChangedError);
    await expect(JSZip.loadAsync(abortedZip.bytes)).rejects.toThrow();

    // 3. Mutating STUDY after all pages were read, right before final verification, aborts before writing the completion marker!
    const snapBeforeFinish = await client.readExportStudy({ actor: READER, studyId: STUDY });
    if (snapBeforeFinish.status !== 'found') throw new Error('expected found');

    const abortedMd = await readPartialUntilError(
      createStudySingleExportStream({
        port: exportPort({
          onBeforeVerify: async () => {
            const deleted = await stub.deleteInterview({ actor: EDITOR, interviewId: 'iv-4', now: T0 + 501 });
            expect(deleted.status).toBe('deleted');
          },
        }),
        actor: READER,
        found: snapBeforeFinish,
        format: 'transcripts',
        pageSize: 10,
      }),
    );
    expect(abortedMd.error).toBeInstanceOf(ExportSnapshotChangedError);
    const partialText = new TextDecoder().decode(abortedMd.bytes);
    expect(partialText).toContain('Answer 1');
    expect(hasTranscriptsV2CompleteMarker(partialText)).toBe(false);
  });

  it('filters deleted comparison citations, includes frozen source passages & deletedInterviews, and invalidates snapshots on installationOwner changes', async () => {
    await seedWorkspace();
    await seedInterview('iv-del', [{ p: 'First shift kept silent.' }], { number: 1 });
    await seedInterview('iv-keep', [{ p: 'Second shift double-checked every handoff.' }], { number: 2 });
    const stub = workspaceStub();
    const client = methodsClient();

    await sql(
      `INSERT INTO passages (id, interview_id, added_by, span_turn, span_start, span_end, text, code_id)
       VALUES ('p-del', 'iv-del', ?, 1, 0, 24, 'First shift kept silent.', ?),
              ('p-keep', 'iv-keep', ?, 1, 0, 42, 'Second shift double-checked every handoff.', ?)`,
      idOf(EDITOR),
      CODE.id,
      idOf(EDITOR),
      CODE.id,
    );

    await sql(
      `INSERT INTO analysis_runs (id, kind, study_id, spec_revision, model_json, recovery_epoch, state, allocated_at, updated_at, dispatch_state, terminal_at, terminal_receipt_json)
       VALUES ('run-comp-del', 'crossCase', ?, 1, ?, 'ep-1', 'complete', ?, ?, 'none', ?, ?)`,
      STUDY,
      JSON.stringify({ provider: 'gemini', model: 'gemini-4-hydrogen', sourceInterviews: 2, deletedInterviews: 0 }),
      T0 + 10,
      T0 + 15,
      T0 + 15,
      JSON.stringify({ execution: { release: '6.0.0', model: 'gemini-4-hydrogen-001', routedProvider: null } }),
    );
    await sql(
      `INSERT INTO cross_case_readings (id, study_id, run_id, reading_json)
       VALUES ('comp-del', ?, 'run-comp-del', ?)`,
      STUDY,
      JSON.stringify({
        id: 'comp-del',
        studyId: STUDY,
        runId: 'run-comp-del',
        patterns: [
          {
            id: 'pat-del',
            heading: 'Handoff verification',
            centralIdea: 'Teams differed on silent drops versus double-checks.',
            supporting: ['p-del', 'p-keep'],
            challenging: ['p-del'],
          },
        ],
        divergences: [
          {
            topic: 'Silent drops',
            positions: [
              { description: 'Dropped silently', passages: ['p-del'] },
              { description: 'Checked explicitly', passages: ['p-keep'] },
            ],
          },
        ],
        limitations: [],
      }),
    );
    await sql(
      `INSERT INTO run_sources (run_id, ord, interview_id, passage_id, text, code_id)
       VALUES ('run-comp-del', 0, 'iv-del', 'p-del', 'First shift kept silent.', ?),
              ('run-comp-del', 1, 'iv-keep', 'p-keep', 'Second shift double-checked every handoff.', ?)`,
      CODE.id,
      CODE.id,
    );

    const deleted = await stub.deleteInterview({ actor: EDITOR, interviewId: 'iv-del', now: T0 + 20 });
    expect(deleted.status).toBe('deleted');

    const exported = await client.readExportStudy({ actor: READER, studyId: STUDY });
    expect(exported.status).toBe('found');
    if (exported.status !== 'found') throw new Error('expected found');

    const zipBytes = await readBytes(
      createStudyExportZipStream({ port: exportPort(), actor: READER, found: exported }),
    );
    const zip = await JSZip.loadAsync(zipBytes);
    const studyJson = JSON.parse(await zip.file('study.json')!.async('string'));

    expect(studyJson.comparisons).toHaveLength(1);
    expect(studyJson.comparisons[0]).toMatchObject({
      id: 'comp-del',
      deletedInterviews: 1,
      sources: [{ interviewId: 'iv-keep', passageIds: ['p-keep'] }],
      passages: [
        {
          id: 'p-keep',
          interviewId: 'iv-keep',
          text: 'Second shift double-checked every handoff.',
          code: { codeId: CODE.id },
          located: true,
        },
      ],
    });
    expect(studyJson.comparisons[0].patterns[0].supporting).toEqual(['p-keep']);
    expect(studyJson.comparisons[0].patterns[0].challenging).toEqual([]);
    expect(studyJson.comparisons[0].divergences[0].positions).toEqual([
      { description: 'Dropped silently', passages: [] },
      { description: 'Checked explicitly', passages: ['p-keep'] },
    ]);

    // Promoting an author (`EDITOR`) to installationOwner changes study.json's `people` and MUST invalidate `expectedSnapshot`!
    const promoted = await stub.setInstallationOwner({
      actor: ROOT,
      email: EDITOR.email,
      value: true,
      now: T0 + 30,
    });
    expect(promoted.status).toBe('saved');

    const afterPromotion = await client.readExportStudy({
      actor: READER,
      studyId: STUDY,
      expectedSnapshot: exported.snapshot,
    });
    expect(afterPromotion).toEqual({ status: 'changed' });
  });

  it('pages >35 MB of validated study revisions and an >8 MiB interview without hitting the 32 MiB Durable Object RPC cap', async () => {
    await seedWorkspace();
    const client = methodsClient();

    // Build a large (~460 KB) validated protocol so 81 revisions serialize to >37 MB (> 33,554,432-byte DO RPC limit).
    const bigBlock = 'B'.repeat(18_000);
    const largeProtocol = makeProtocol({
      name: 'Longitudinal archive stress study',
      description: 'D'.repeat(9_000),
      instructions: Array.from({ length: 24 }, (_, idx) => ({
        title: `Block ${idx + 1}`,
        text: `${idx}:${bigBlock}`,
      })),
    });
    const largeProtocolJson = JSON.stringify(largeProtocol);
    expect(largeProtocolJson.length).toBeGreaterThan(440_000);

    // Seed revisions 2..81 (81 total > 35 MB) plus 1 interview whose memos exceed EXPORT_V6_MAX_PAGE_BYTES (8 MiB).
    const hugeMemoText = 'M'.repeat(3_900);
    await inObject((ws) => {
      ws.storage.transactionSync(() => {
        ws.sql.exec(`UPDATE studies SET revision = 81, updated_at = ? WHERE id = ?`, T0 + 81, STUDY);
        for (let rev = 2; rev <= 81; rev += 1) {
          ws.sql.exec(
            `INSERT INTO study_revisions (study_id, revision, created_at, created_by, protocol_json)
             VALUES (?, ?, ?, ?, ?)`,
            STUDY,
            rev,
            T0 + rev,
            idOf(OWNER),
            largeProtocolJson,
          );
        }

        const digest = 'digest-oversized-iv-1';
        ws.sql.exec(
          `INSERT INTO sessions (id_digest, study_id, link_id, revision, language, accepted_at, last_turn_at, ends_by, ended_at, ended_how)
           VALUES (?, ?, 'link-1', 81, 'en', ?, ?, ?, ?, 'concluded')`,
          digest, STUDY, T0 + 100, T0 + 101, T0 + 1_000, T0 + 101,
        );
        ws.sql.exec(
          `INSERT INTO interviews (id, study_id, created_at, completed_at, number, session_digest, ending)
           VALUES ('iv-oversized-1', ?, ?, ?, 1, ?, 'concluded')`,
          STUDY, T0 + 100, T0 + 101, digest,
        );
        ws.sql.exec(
          `INSERT INTO turns (session_digest, seq, at, role, text, message_id, reply_json)
           VALUES (?, 1, ?, 'participant', 'Participant turn with 2400 extensive memos.', 'msg-over-1', null)`,
          digest, T0 + 101,
        );

        // 2400 * 3.9 KB = ~9.4 MB of interview memos on a single interview (> 8 MiB page limit!).
        const target = { kind: 'interview' as const, interviewId: 'iv-oversized-1' };
        const key = targetKey(target);
        const targetJson = JSON.stringify(target);
        for (let m = 1; m <= 2_400; m += 1) {
          ws.sql.exec(
            `INSERT INTO memos (id, study_id, target_key, target_json, author_id, at, text)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            `memo-over-${m}`,
            STUDY,
            key,
            targetJson,
            idOf(EDITOR),
            T0 + 200 + m,
            `${m}:${hugeMemoText}`,
          );
        }
      });
    });

    // Old Worker deploy skew (`paged` omitted) fails closed with `unavailable` rather than returning truncated revisions.
    const stub = workspaceStub();
    expect(await stub.readExportStudy({ actor: READER, studyId: STUDY })).toEqual({ status: 'unavailable' });
    expect(await stub.readExportInterviews({ actor: READER, studyId: STUDY, cursor: null, maximum: 10 })).toEqual({
      status: 'unavailable',
    });

    // Single-consent version load (`onlyRevisions: [81]`) loads just version 81 without paging all 81 revisions.
    const singleRev = await client.readExportStudy({ actor: READER, studyId: STUDY, onlyRevisions: [81] });
    expect(singleRev.status).toBe('found');
    if (singleRev.status === 'found') {
      expect(singleRev.revisions.map((r) => r.revision)).toEqual([81]);
    }

    const found = await client.readExportStudy({ actor: READER, studyId: STUDY });
    expect(found.status).toBe('found');
    if (found.status !== 'found') throw new Error('expected found');
    expect(found.revisions).toHaveLength(81);
    expect(found.interviewCount).toBe(1);

    const zipBytes = await readBytes(
      createStudyExportZipStream({
        port: exportPort(),
        actor: READER,
        found,
      }),
    );
    const zip = await JSZip.loadAsync(zipBytes);
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string')) as StudyExportManifest;
    expect(manifest.complete).toBe(true);
    expect(manifest.counts.versions).toBe(81);
    expect(manifest.counts.interviews).toBe(1);
    expect(manifest.counts.memos).toBe(2_400);
  });

  it('exports imported field interviews, referenced HTML stimuli under stimulus/, and session_stimulus_events with plain provenance', async () => {
    await seedWorkspace();
    const stub = workspaceStub();
    const client = methodsClient();

    // Before any Schema 7 records exist on STUDY, an old 6.3 Worker (omitting `v7`) exports seamlessly.
    expect((await stub.readExportStudy({ actor: READER, studyId: STUDY, paged: true })).status).toBe('found');
    expect(
      (await stub.readExportInterviews({ actor: READER, studyId: STUDY, cursor: null, maximum: 10, paged: true })).status,
    ).toBe('page');

    // Upload two HTML stimuli: one referenced by revision 2, one unreferenced draft.
    const referencedHtml = '<!doctype html><html><body><h1>Handover prototype</h1></body></html>';
    const putRef = await client.putStudyStimulus({ actor: EDITOR, studyId: STUDY, html: referencedHtml, now: T0 + 5 });
    expect(putRef.status).toBe('stored');
    if (putRef.status !== 'stored') throw new Error('expected stored');

    const unrefPut = await client.putStudyStimulus({
      actor: EDITOR,
      studyId: STUDY,
      html: '<!doctype html><html><body>Unused draft</body></html>',
      now: T0 + 6,
    });
    expect(unrefPut.status).toBe('stored');
    if (unrefPut.status !== 'stored') throw new Error('expected stored');

    expect((await stub.saveRevision({
      actor: OWNER,
      studyId: STUDY,
      expectedRevision: 1,
      idempotencyKey: 'save-rev-2-with-html-stimulus',
      protocol: makeProtocol({
        name: 'Handover prototype study',
        stimulus: {
          title: 'Night board prototype',
          task: 'Walk through flagging an unfinished ticket.',
          source: { kind: 'html', stimulusId: putRef.stimulusId, sha256: putRef.sha256 },
        },
        reading: { focus: 'Read for prototype friction.', codebook: [CODE], language: 'en' },
      }),
      now: T0 + 10,
    })).status).toBe('saved');

    // Interview 1: 6.0 session with recorded session_stimulus_events.
    const digest1 = 'digest-stim-export-1';
    await sql(
      `INSERT INTO sessions (id_digest, study_id, link_id, revision, language, accepted_at, last_turn_at, ends_by, ended_at, ended_how)
       VALUES (?, ?, 'link-1', 2, 'en', ?, ?, ?, ?, 'concluded')`,
      digest1, STUDY, T0 + 20, T0 + 35, T0 + 5_000, T0 + 40,
    );
    await sql(
      `INSERT INTO interviews (id, study_id, created_at, completed_at, number, session_digest, ending)
       VALUES ('iv-stim-1', ?, ?, ?, 1, ?, 'concluded')`,
      STUDY, T0 + 20, T0 + 40, digest1,
    );
    await sql(
      `INSERT INTO turns (session_digest, seq, at, role, text, message_id, reply_json)
       VALUES (?, 1, ?, 'interviewer', 'Try flagging a ticket and tell me how it feels.', null, ?),
              (?, 2, ?, 'participant', 'The flag button was hidden behind the menu.', 'm-stim-2', null)`,
      digest1,
      T0 + 21,
      JSON.stringify({
        covered: ['opening'],
        revisit: [],
        profile: [],
        concludes: true,
        execution: { release: '6.0.0', model: 'gemini-4-hydrogen-001', routedProvider: null },
      }),
      digest1,
      T0 + 30,
    );
    await sql(
      `INSERT INTO session_stimulus_events (session_digest, for_seq, ord, at_ms, kind, label, detail)
       VALUES (?, 2, 0, 1400, 'ready', 'Board loaded', NULL),
              (?, 2, 1, 9200, 'stuck', 'Opened overflow menu twice', 'looking for flag action')`,
      digest1,
      digest1,
    );
    await sql(`UPDATE studies SET next_interview_number = 2 WHERE id = ?`, STUDY);

    // Interview 2: imported human field interview with conductedAt, sourceLabel, and speaker labels.
    const impReply = await client.importInterview({
      actor: EDITOR,
      studyId: STUDY,
      idempotencyKey: 'import-field-01',
      language: 'en',
      conductedAt: T0 - 86_400_000,
      sourceLabel: 'Ward B audio transcript',
      turns: [
        { role: 'interviewer', speaker: 'Dr. Lin', text: 'Walk me through the 06:00 handover.', offsetMs: 872_000 },
        { role: 'participant', speaker: 'Charge Nurse P4', text: 'We write unresolved escalations on the glass board.' },
      ],
      now: T0 + 50,
    });
    expect(impReply.status).toBe('imported');
    if (impReply.status !== 'imported') throw new Error('expected imported');
    expect(impReply.interview.number).toBe(2);

    // Mark a person passage on the imported interview to verify span coordinates in Export v2.
    expect((await stub.addPassage({
      actor: OWNER,
      interviewId: impReply.interview.id,
      span: { turn: 2, start: 3, end: 31 },
      code: { codeId: CODE.id },
      now: T0 + 60,
    })).status).toBe('added');

    const exportStudy = await client.readExportStudy({ actor: READER, studyId: STUDY });
    expect(exportStudy.status).toBe('found');
    if (exportStudy.status !== 'found') throw new Error('expected found');
    expect(exportStudy.interviewCount).toBe(2);
    expect(exportStudy.stimuli?.map((s) => s.id)).toEqual([putRef.stimulusId]);

    // Deploy skew (Old 6.3 Worker -> New 6.4 DO): callers omitting `v7: true` fail closed with `unavailable`
    // whenever a study holds HTML stimuli or imported interviews, rather than exporting an incomplete archive.
    expect(await stub.readExportStudy({ actor: READER, studyId: STUDY, paged: true })).toEqual({
      status: 'unavailable',
    });
    expect(
      await stub.readExportInterviews({ actor: READER, studyId: STUDY, cursor: null, maximum: 10, paged: true }),
    ).toEqual({ status: 'unavailable' });

    // Deploy skew (Old 6.4 Worker with v7: true but without v8): study holds non-null offset_ms -> unavailable on both reads.
    expect(await stub.readExportStudy({ actor: READER, studyId: STUDY, paged: true, v7: true })).toEqual({ status: 'unavailable' });
    expect(
      await stub.readExportInterviews({ actor: READER, studyId: STUDY, cursor: null, maximum: 10, paged: true, v7: true }),
    ).toEqual({ status: 'unavailable' });

    // Also verify a study with ONLY an imported interview (and no HTML stimulus) refuses `!v7` callers.
    expect(
      (
        await client.importInterview({
          actor: OUTSIDER,
          studyId: OTHER_STUDY,
          idempotencyKey: 'other-study-only-import',
          language: 'en',
          turns: [{ role: 'participant', text: 'Imported without HTML stimulus.' }],
          now: T0 + 65,
        })
      ).status,
    ).toBe('imported');
    expect(await stub.readExportStudy({ actor: OUTSIDER, studyId: OTHER_STUDY, paged: true })).toEqual({
      status: 'unavailable',
    });
    expect(
      await stub.readExportInterviews({ actor: OUTSIDER, studyId: OTHER_STUDY, cursor: null, maximum: 10, paged: true }),
    ).toEqual({ status: 'unavailable' });
    expect((await client.readExportStudy({ actor: OUTSIDER, studyId: OTHER_STUDY })).status).toBe('found');
    // Untimed imported turns keep offset_ms NULL, which does NOT require a v8 export reader.
    expect(await stub.readExportStudy({ actor: OUTSIDER, studyId: OTHER_STUDY, paged: true, v7: true })).toMatchObject({ status: 'found' });
    expect(
      (await stub.readExportInterviews({ actor: OUTSIDER, studyId: OTHER_STUDY, cursor: null, maximum: 10, paged: true, v7: true })).status,
    ).toBe('page');

    const zipBytes = await readBytes(
      createStudyExportZipStream({
        port: exportPort(),
        actor: READER,
        found: exportStudy,
        pageSize: 1,
      }),
    );
    const zip = await JSZip.loadAsync(zipBytes);
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string')) as StudyExportManifest;
    expect(manifest.complete).toBe(true);
    expect(manifest.counts).toMatchObject({ interviews: 2, turns: 4, passages: 1 });

    // Referenced HTML stimulus is written under stimulus/<id>.html and SHA-256-verified in manifest.json; unreferenced draft is excluded.
    const stimPath = `stimulus/${putRef.stimulusId}.html`;
    expect(await zip.file(stimPath)?.async('string')).toBe(referencedHtml);
    expect(zip.file(`stimulus/${unrefPut.stimulusId}.html`)).toBeNull();
    for (const entry of manifest.files) {
      const bytes = await zip.file(entry.name)!.async('uint8array');
      expect(bytes.byteLength).toBe(entry.bytes);
      expect(sha256Hex(bytes)).toBe(entry.sha256);
    }
    expect(manifest.files.some((f) => f.name === stimPath)).toBe(true);
    expect(await zip.file('instructions/version-2.md')!.async('string')).toContain(stimPath);
    expect(await zip.file('README.md')!.async('string')).toContain(
      'participant-reported prototype milestones (`stimulusEvents`)',
    );

    // JSONL records stimulusEvents on Interview 1 and plain imported provenance + speaker labels on Interview 2.
    const jsonl = (await zip.file('interviews.jsonl')!.async('string')).trim().split('\n').map((l) => JSON.parse(l));
    expect(jsonl).toHaveLength(2);
    expect(jsonl[0].stimulusEvents).toEqual([
      { turn: 2, kind: 'ready', label: 'Board loaded', detail: null, atMs: 1400 },
      { turn: 2, kind: 'stuck', label: 'Opened overflow menu twice', detail: 'looking for flag action', atMs: 9200 },
    ]);
    expect(jsonl[0].turns[1].stimulusEvents).toHaveLength(2);

    expect(jsonl[1].interview).toMatchObject({
      number: 2,
      format: 'imported',
      version: null,
      ending: null,
      endingLabel: 'imported',
      acceptedAt: null,
      startedAt: new Date(T0 - 86_400_000).toISOString(),
      completedAt: new Date(T0 - 86_400_000).toISOString(),
    });
    expect(jsonl[1].imported).toMatchObject({
      by: idOf(EDITOR),
      byName: 'editor',
      conductedAt: new Date(T0 - 86_400_000).toISOString(),
      sourceLabel: 'Ward B audio transcript',
    });
    expect(jsonl[1].turns.map((t: { role: string; speaker: string | null }) => [t.role, t.speaker])).toEqual([
      ['interviewer', 'Dr. Lin'],
      ['participant', 'Charge Nurse P4'],
    ]);
    expect(jsonl[1].turns.map((t: { offsetMs: number | null }) => t.offsetMs)).toEqual([872_000, null]);
    expect(jsonl[1].turns.map((t: { at: string | null }) => t.at)).toEqual([null, null]);

    // transcripts.md renders plain imported header and speaker labels with no fake version/consent/model lines.
    const transcriptsMd = await zip.file('transcripts.md')!.async('string');
    const [, iv2Section] = transcriptsMd.split('## Interview 2');
    expect(iv2Section).toContain('- Origin: imported');
    expect(iv2Section).toContain('- Imported by: editor');
    expect(iv2Section).toContain('- Source: Ward B audio transcript');
    expect(iv2Section).toContain('#### Turn 1 · Interviewer (Dr. Lin) [14:32]');
    expect(iv2Section.split('\n').find((line) => line.startsWith('#### Turn 2'))).toBe('#### Turn 2 · Participant (Charge Nurse P4)');
    expect(iv2Section).not.toContain('- Version:');
    expect(iv2Section).not.toContain('- Consent accepted:');
    expect(iv2Section).not.toContain('- Requested interviewer model:');

    // CSVs include imported columns and speaker column.
    const interviewsCsv = await zip.file('interviews.csv')!.async('string');
    expect(interviewsCsv).toContain('imported_by_name');
    expect(interviewsCsv).toContain('Ward B audio transcript');
    const turnsCsv = await zip.file('turns.csv')!.async('string');
    expect(turnsCsv).toContain('Dr. Lin');
    expect(turnsCsv).toContain('Charge Nurse P4');
    expect(turnsCsv).toContain('recording_offset_ms');
    expect(turnsCsv).toContain('"872000"');
    expect(await zip.file('README.md')!.async('string')).toContain('`recording_offset_ms`');

    // Importing another interview invalidates the earlier snapshot.
    expect((await client.importInterview({
      actor: EDITOR,
      studyId: STUDY,
      idempotencyKey: 'import-field-02',
      language: 'en',
      turns: [{ role: 'participant', text: 'Second field note.' }],
      now: T0 + 150,
    })).status).toBe('imported');
    expect(await client.readExportStudy({ actor: READER, studyId: STUDY, expectedSnapshot: exportStudy.snapshot })).toEqual({
      status: 'changed',
    });

    // Deleting the study cleans up imported_interviews, imported_turns, study_stimuli, and session_stimulus_events cleanly.
    expect(await stub.deleteStudy({ actor: OWNER, studyId: STUDY, now: T0 + 200 })).toEqual({ status: 'deleted' });
    await sweep();
    expect(await restoreRefuses()).toEqual({});
  });

  it('hashes imported offset_ms into the export snapshot and requires v8 export readers for readingModel-only runs', async () => {
    await seedWorkspace();
    const stub = workspaceStub();
    const client = methodsClient();

    const imp = await client.importInterview({
      actor: EDITOR,
      studyId: STUDY,
      idempotencyKey: 'import-offset-snapshot-01',
      language: 'en',
      turns: [{ role: 'participant', text: 'Offset words for snapshot check.', offsetMs: 1_000 }],
      now: T0 + 10,
    });
    if (imp.status !== 'imported') throw new Error('expected imported');

    const studyExport = await client.readExportStudy({ actor: READER, studyId: STUDY });
    expect(studyExport.status).toBe('found');
    if (studyExport.status !== 'found') throw new Error('expected found');
    expect(await client.readExportInterviews({
      actor: READER, studyId: STUDY, cursor: null, maximum: 10, expectedSnapshot: studyExport.snapshot, v8: true,
    })).toMatchObject({ status: 'page' });

    // Changing ONLY imported_turns.offset_ms changes computeStudyExportSnapshot -> expectedSnapshot returns changed.
    await sql(`UPDATE imported_turns SET offset_ms = 2000 WHERE interview_id = ?`, imp.interview.id);
    expect(await client.readExportStudy({ actor: READER, studyId: STUDY, expectedSnapshot: studyExport.snapshot })).toEqual({
      status: 'changed',
    });
    expect(await client.readExportInterviews({
      actor: READER, studyId: STUDY, cursor: null, maximum: 10, expectedSnapshot: studyExport.snapshot,
    })).toEqual({ status: 'changed' });
    const freshStudyExport = await client.readExportStudy({ actor: READER, studyId: STUDY });
    expect(freshStudyExport.status).toBe('found');
    if (freshStudyExport.status !== 'found') throw new Error('expected fresh snapshot');
    expect(freshStudyExport.snapshot).not.toBe(studyExport.snapshot);
    expect(await client.readExportStudy({ actor: READER, studyId: STUDY, expectedSnapshot: freshStudyExport.snapshot })).toMatchObject({ status: 'found' });

    // A crossCase run carrying only readingModel (no groups, no imported offsets on OTHER_STUDY) also requires v8 export reader.
    const lens = { provider: 'claude', model: 'claude-sonnet-5' };
    await sql(
      `INSERT INTO analysis_runs (
         id, kind, study_id, interview_id, generation, spec_revision, collection_revision, model_json,
         recovery_epoch, state, allocated_at, updated_at, dispatch_state, dispatch_attempts
       ) VALUES ('run-lens-only-1', 'crossCase', ?, NULL, NULL, 1, NULL, ?, ?, 'complete', ?, ?, 'none', 0)`,
      OTHER_STUDY, JSON.stringify({ provider: 'gemini', model: 'gemini-4-carbon', readingModel: lens }),
      testEnv.ANALYSIS_RECOVERY_EPOCH, T0, T0,
    );
    expect(await stub.readExportStudy({ actor: OUTSIDER, studyId: OTHER_STUDY, paged: true, v7: true })).toEqual({ status: 'unavailable' });
    expect(
      await stub.readExportInterviews({ actor: OUTSIDER, studyId: OTHER_STUDY, cursor: null, maximum: 10, paged: true, v7: true }),
    ).toEqual({ status: 'unavailable' });
    expect(await stub.readExportStudy({ actor: OUTSIDER, studyId: OTHER_STUDY, paged: true, v7: true, v8: true })).toMatchObject({ status: 'found' });
  });

  it('includes session_stimulus_events bytes in buildBoundedInterviewSlice so short turns with heavy events stay within EXPORT_V6_MAX_PAGE_BYTES', async () => {
    await seedWorkspace();
    const stub = workspaceStub();
    const client = methodsClient();
    const digest = 'a'.repeat(64);
    const turnCount = 1_200;
    const eventsPerTurn = 14;
    const label = 'L'.repeat(140);
    const detail = 'D'.repeat(360);

    await inObject((ws) => {
      ws.storage.transactionSync(() => {
        ws.sql.exec(
          `INSERT INTO participant_links (id, study_id, created_at, label) VALUES ('link-heavy-1', ?, ?, 'Heavy link')`,
          STUDY, T0 + 5,
        );
        ws.sql.exec(
          `INSERT INTO sessions (id_digest, study_id, link_id, revision, language, accepted_at, last_turn_at, ends_by, ended_at, ended_how)
           VALUES (?, ?, 'link-heavy-1', 1, 'en', ?, ?, ?, ?, 'concluded')`,
          digest, STUDY, T0 + 10, T0 + 20, T0 + 5_000, T0 + 25,
        );
        ws.sql.exec(
          `INSERT INTO interviews (id, study_id, created_at, completed_at, number, session_digest, ending)
           VALUES ('iv-heavy-events-1', ?, ?, ?, 1, ?, 'concluded')`,
          STUDY, T0 + 10, T0 + 25, digest,
        );
        ws.sql.exec(`UPDATE studies SET next_interview_number = 2 WHERE id = ?`, STUDY);
        for (let seq = 1; seq <= turnCount; seq += 1) {
          ws.sql.exec(
            `INSERT INTO turns (session_digest, seq, at, role, text, message_id, reply_json)
             VALUES (?, ?, ?, 'participant', 'ok', ?, null)`,
            digest, seq, T0 + 10 + seq, `m-${seq}`,
          );
          for (let ord = 0; ord < eventsPerTurn; ord += 1) {
            ws.sql.exec(
              `INSERT INTO session_stimulus_events (session_digest, for_seq, ord, at_ms, kind, label, detail)
               VALUES (?, ?, ?, ?, 'action', ?, ?)`,
              digest, seq, ord, ord * 100, label, detail,
            );
          }
        }
      });
    });

    // Unpaged callers cannot receive >8 MiB of events in a single slice and fail closed with `unavailable`.
    expect(
      await stub.readExportInterviews({ actor: READER, studyId: STUDY, cursor: null, maximum: 10, v7: true }),
    ).toEqual({ status: 'unavailable' });

    // Paged callers receive strictly bounded slices via `nextPartCursor`.
    const firstPage = await stub.readExportInterviews({
      actor: READER,
      studyId: STUDY,
      cursor: null,
      maximum: 10,
      paged: true,
      v7: true,
    });
    expect(firstPage.status).toBe('page');
    if (firstPage.status !== 'page') throw new Error('expected page');
    expect(firstPage.nextPartCursor).toBeDefined();
    expect(serializedBytes(firstPage)).toBeLessThanOrEqual(EXPORT_V6_MAX_PAGE_BYTES + 262_144);

    // Full streaming ZIP reassembles every turn and every stimulus event losslessly.
    const found = await client.readExportStudy({ actor: READER, studyId: STUDY });
    if (found.status !== 'found') throw new Error('expected found');
    const zipBytes = await readBytes(
      createStudyExportZipStream({
        port: exportPort(),
        actor: READER,
        found,
      }),
    );
    const zip = await JSZip.loadAsync(zipBytes);
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string')) as StudyExportManifest;
    expect(manifest.complete).toBe(true);
    expect(manifest.counts.turns).toBe(turnCount);
    const [exportedIv] = (await zip.file('interviews.jsonl')!.async('string'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { turns: unknown[]; stimulusEvents: unknown[] });
    expect(exportedIv.turns).toHaveLength(turnCount);
    expect(exportedIv.stimulusEvents).toHaveLength(turnCount * eventsPerTurn);
    expect(await restoreRefuses()).toEqual({});
  });

  it('requires v8 export readers when a set-code decision targets a model passage outside its interview’s highest-generation completed reading', async () => {
    await seedWorkspace();
    const stub = workspaceStub();
    await sql(
      `INSERT INTO participant_links (id, study_id, label, created_at) VALUES ('link-v8-setcode', ?, 'Link', ?)`,
      STUDY, T0,
    );
    const digest = 'b'.repeat(64);
    await sql(
      `INSERT INTO sessions (id_digest, study_id, link_id, revision, language, accepted_at, last_turn_at, ends_by, ended_at, ended_how)
       VALUES (?, ?, 'link-v8-setcode', 1, 'en', ?, ?, ?, ?, 'concluded')`,
      digest, STUDY, T0, T0 + 10, T0 + 1000, T0 + 10,
    );
    await sql(
      `INSERT INTO interviews (id, study_id, created_at, completed_at, number, session_digest, ending)
       VALUES ('iv-setcode-1', ?, ?, ?, 1, ?, 'concluded')`,
      STUDY, T0, T0 + 10, digest,
    );
    await sql(`UPDATE studies SET next_interview_number = 2 WHERE id = ?`, STUDY);
    await sql(
      `INSERT INTO turns (session_digest, seq, at, role, text, message_id, reply_json)
       VALUES (?, 1, ?, 'participant', 'First reading quote and second reading quote.', 'm-sc-1', null)`,
      digest, T0 + 1,
    );
    const modelJson = JSON.stringify({ provider: 'gemini', model: 'gemini-4-carbon' });
    await sql(
      `INSERT INTO analysis_runs (id, kind, study_id, interview_id, generation, spec_revision, collection_revision, model_json, recovery_epoch, state, allocated_at, updated_at, dispatch_state, dispatch_attempts)
       VALUES ('run-sc-1', 'reading', ?, 'iv-setcode-1', 1, 1, 1, ?, ?, 'complete', ?, ?, 'none', 0),
              ('run-sc-2', 'reading', ?, 'iv-setcode-1', 2, 1, 1, ?, ?, 'complete', ?, ?, 'none', 0)`,
      STUDY, modelJson, testEnv.ANALYSIS_RECOVERY_EPOCH, T0 + 2, T0 + 2,
      STUDY, modelJson, testEnv.ANALYSIS_RECOVERY_EPOCH, T0 + 3, T0 + 3,
    );
    await sql(
      `INSERT INTO readings (id, interview_id, run_id, summary)
       VALUES ('rd-sc-1', 'iv-setcode-1', 'run-sc-1', 'First'),
              ('rd-sc-2', 'iv-setcode-1', 'run-sc-2', 'Second')`,
    );
    await sql(
      `INSERT INTO passages (id, interview_id, reading_id, added_by, span_turn, span_start, span_end, text, code_id, code_proposed, model_reason)
       VALUES ('p-sc-1', 'iv-setcode-1', 'rd-sc-1', NULL, 1, 0, 19, 'First reading quote', ?, NULL, 'Reason 1.'),
              ('p-sc-2', 'iv-setcode-1', 'rd-sc-2', NULL, 1, 24, 44, 'second reading quote', ?, NULL, 'Reason 2.')`,
      CODE.id, CODE.id,
    );

    // Decision on the highest-generation reading (rd-sc-2) does NOT require v8 export reader.
    expect(await stub.setDecision({
      actor: EDITOR,
      target: { kind: 'passage', passageId: 'p-sc-2' },
      change: { kind: 'set-code', code: { codeId: CODE.id } },
      expectedVersion: 0,
      now: T0 + 4,
    })).toEqual({ status: 'saved', version: 1 });
    expect(await stub.readExportStudy({ actor: READER, studyId: STUDY, paged: true, v7: true })).toMatchObject({ status: 'found' });
    expect(await stub.readExportInterviews({ actor: READER, studyId: STUDY, cursor: null, maximum: 10, paged: true, v7: true })).toMatchObject({ status: 'page' });

    // Decision (set-code) on an earlier reading (rd-sc-1 while rd-sc-2 is complete) DOES require v8 export reader.
    expect(await stub.setDecision({
      actor: EDITOR,
      target: { kind: 'passage', passageId: 'p-sc-1' },
      change: { kind: 'set-code', code: { codeId: CODE.id } },
      expectedVersion: 0,
      now: T0 + 5,
    })).toEqual({ status: 'saved', version: 1 });
    expect(await stub.readExportStudy({ actor: READER, studyId: STUDY, paged: true, v7: true })).toEqual({ status: 'unavailable' });
    expect(await stub.readExportInterviews({ actor: READER, studyId: STUDY, cursor: null, maximum: 10, paged: true, v7: true })).toEqual({ status: 'unavailable' });
    expect(await stub.readExportStudy({ actor: READER, studyId: STUDY, paged: true, v7: true, v8: true })).toMatchObject({ status: 'found' });
    expect(await stub.readExportInterviews({ actor: READER, studyId: STUDY, cursor: null, maximum: 10, paged: true, v7: true, v8: true })).toMatchObject({ status: 'page' });
    expect(await restoreRefuses()).toEqual({});
  });
});
