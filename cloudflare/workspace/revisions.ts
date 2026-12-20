// A 6.0 study: its versions (insert-only revisions), collecting, the sessions
// in progress, and the codebook additions that write a new version. Every
// step runs inside the transaction that authorized it; a step that throws
// rolls that transaction back.

import { createHash } from 'node:crypto';
import { canonicalJson } from '../../src/lib/backup/format';
import { isInterviewLanguage } from '../../src/lib/i18n/languages';
import { isGround, nextGround, studyGround } from '../../src/lib/protocol/ground';
import { projectProtocol } from '../../src/lib/protocol/project';
import {
  applyAnalysisProtocol,
  applyInterviewProtocol,
  applyStudyFraming,
  canonicalAnalysisProtocolJson,
  canonicalInterviewProtocolJson,
  canonicalStudyFramingJson,
  canonicalValue,
  extractAnalysisProtocol,
  extractInterviewProtocol,
  extractStudyFraming,
  legacyCanonicalAnalysisProtocolJson,
  legacyCanonicalInterviewProtocolJson,
  sameInterviewProtocol,
  sameRenderedConsentPages,
  sameStudyFraming,
  type AnalysisProtocolSlice,
  type InterviewProtocolSlice,
} from '../../src/lib/protocol/slices';
import { startingProtocol } from '../../src/lib/protocol/startingTexts';
import { serializedBytes, utf8Bytes } from '../../src/lib/byteSize';
import { codeProblems, PROTOCOL_LIMITS, validateProtocol } from '../../src/lib/protocol/validate';
import { MAX_STIMULUS_HTML_BYTES, type Code, type ModelChoice, type Protocol, type StudyRevision } from '../../src/lib/protocol/types';
import { DEFAULT_MODEL_BY_PROVIDER, isProviderType } from '../../src/lib/providerRegistry';
import { hasLoneSurrogate, isSafeExternalStimulusUrl, STIMULUS_ID } from '../../src/lib/stimulus/bridge';
import type * as Methods from '../../src/lib/storage/methods';
import { removeStudy } from './cascade';
import { grantee, type Granted, type ObjectReply, type ResearcherStep } from './access';
import { bumpMutationSeq, RECEIPT_TTL_MS, type WorkspaceContext } from './context';
import { endSession, lapsesAt, openSessions, OPEN_AT, openAtBindings } from './conversation';
import { peopleByIds } from './names';
import {
  insertRevision,
  isFenced,
  isPlainObject,
  isRevision,
  isSafeTime,
  readStoredRevision,
  readStudyWithCurrent,
  STUDY_ID,
} from './studies';
import { IDEMPOTENCY_KEY } from '../../src/lib/storage/types';

const SAVE_FAMILY = 'revision-save';

const invalid = { status: 'invalid' } as const;
const notFound = { status: 'not-found' } as const;

function savedBy({ createdBy }: Pick<StudyRevision, 'createdBy'>): string[] {
  return createdBy === 'upgrade' ? [] : [createdBy.by];
}

/** The people a version names: who saved it (a version the upgrade wrote names nobody) and who added each of its codes. */
function namedIn(ws: WorkspaceContext, revision: StudyRevision) {
  return peopleByIds(ws, [...savedBy(revision), ...revision.protocol.reading.codebook.map((code) => code.addedBy)]);
}

type SummaryRow = {
  id: string;
  project_id: string;
  revision: number;
  collecting: Methods.Collecting;
  created_at: number;
  updated_at: number;
  name: string;
  ground: string | null;
  interviews: number;
  in_progress: number;
};

/** A project's studies, newest first, each with its current version's name and the interviews open at `now`. */
export const listStudies: ResearcherStep<'listStudies'> = (ws, _grant, input) => {
  if (!isSafeTime(input.now)) return invalid;
  const studies = ws.sql
    .exec<SummaryRow>(
      `SELECT s.id, s.project_id, s.revision, s.collecting, s.created_at, s.updated_at,
              json_extract(r.protocol_json, '$.name') AS name,
              json_extract(r.protocol_json, '$.ground') AS ground,
              (SELECT COUNT(*) FROM interviews i WHERE i.study_id = s.id AND i.number IS NOT NULL) AS interviews,
              (SELECT COUNT(*) FROM sessions o WHERE o.study_id = s.id AND ${OPEN_AT}) AS in_progress
         FROM studies s JOIN study_revisions r ON r.study_id = s.id AND r.revision = s.revision
        WHERE s.project_id = ? ORDER BY s.created_at DESC, s.id`,
      ...openAtBindings(input.now), input.projectId,
    )
    .toArray()
    .map((row): Methods.StudySummary => ({
      id: row.id,
      projectId: row.project_id,
      revision: row.revision,
      collecting: row.collecting,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      name: row.name,
      // Projected as projectProtocol does: a colour this release does not offer is read as none.
      ground: studyGround(row.id, isGround(row.ground) ? row.ground : null),
      interviews: row.interviews,
      inProgress: row.in_progress,
    }));
  return { status: 'studies', studies };
};

export const readStudy: ResearcherStep<'readStudy'> = (ws, _grant, input) => {
  const found = readStudyWithCurrent(ws, input.studyId);
  return found?.current ? { status: 'found', study: found.study, current: found.current, people: namedIn(ws, found.current) } : notFound;
};

export const readRevision: ResearcherStep<'readRevision'> = (ws, _grant, input) => {
  if (!isRevision(input.revision)) return invalid;
  const revision = readStoredRevision(ws, input.studyId, input.revision);
  return revision ? { status: 'found', revision, people: namedIn(ws, revision) } : notFound;
};

export const listRevisions: ResearcherStep<'listRevisions'> = (ws, _grant, input) => {
  if (!isSafeTime(input.now)) return invalid;
  const { sql } = ws;
  const counted = (query: string, ...more: number[]): Map<number, number> => new Map(
    sql.exec<{ revision: number; n: number }>(query, input.studyId, ...more).toArray().map((row) => [row.revision, row.n]),
  );
  // A 6.0 interview ran under its session's version; a 5.x one under the one its record names.
  const interviews = counted(
    `SELECT COALESCE(s.revision, i.study_revision) AS revision, COUNT(*) AS n
       FROM interviews i LEFT JOIN sessions s ON s.id_digest = i.session_digest
      WHERE i.study_id = ? GROUP BY 1`,
  );
  const inProgress = counted(`SELECT revision, COUNT(*) AS n FROM sessions WHERE study_id = ? AND ${OPEN_AT} GROUP BY revision`, ...openAtBindings(input.now));
  const rows = sql
    .exec<{ revision: number; created_at: number; created_by: string | null; protocol_json: string }>(
      `SELECT revision, created_at, created_by, protocol_json FROM study_revisions WHERE study_id = ? ORDER BY revision ASC`,
      input.studyId,
    )
    .toArray();
  if (rows.length === 0) return notFound;
  let previous: Protocol | null = null;
  const revisions = rows
    .map((row): Methods.RevisionSummary => {
      const protocol = projectProtocol(JSON.parse(row.protocol_json) as object);
      const previousFraming = previous ? extractStudyFraming(previous) : null;
      const currentFraming = extractStudyFraming(protocol);
      const interviewChanged =
        previous === null
        || !sameInterviewProtocol(extractInterviewProtocol(previous), extractInterviewProtocol(protocol))
        || !sameStudyFraming(
          {
            name: '',
            researchQuestion: previousFraming!.researchQuestion,
            description: previousFraming!.description,
            topicAreas: previousFraming!.topicAreas,
          },
          {
            name: '',
            researchQuestion: currentFraming.researchQuestion,
            description: currentFraming.description,
            topicAreas: currentFraming.topicAreas,
          },
        );
      const consentChanged = previous === null || !sameRenderedConsentPages(previous, protocol);
      previous = protocol;
      return {
        revision: row.revision,
        createdAt: row.created_at,
        createdBy: row.created_by === null ? 'upgrade' : { by: row.created_by },
        interviews: interviews.get(row.revision) ?? 0,
        inProgress: inProgress.get(row.revision) ?? 0,
        interviewChanged,
        consentChanged,
      };
    })
    .reverse();
  return { status: 'revisions', revisions, people: peopleByIds(ws, revisions.flatMap(savedBy)) };
};

/** Writes `revision` as the study's current version. */
function advance(ws: WorkspaceContext, revision: StudyRevision): void {
  insertRevision(ws, revision);
  ws.sql.exec(`UPDATE studies SET revision = ?, updated_at = ? WHERE id = ?`, revision.revision, revision.createdAt, revision.studyId);
  bumpMutationSeq(ws.sql, revision.createdAt);
}

/** 6.6 fields a writer before 6.6 (`saveRevision` / `saveRevisionV7`) does not know. */
function hasV8Fields(protocol: Protocol): boolean {
  return (
    protocol.voice === 'provider'
    || (protocol.interviewerVoice !== undefined && protocol.interviewerVoice !== 'off')
    || (protocol.stimulus?.source.kind === 'html' && protocol.stimulus.source.observeInteractions === true)
  );
}

function hasNonLegacyInterviewEffort(protocol: Protocol): boolean {
  const conv = protocol.conversationReasoning;
  const modelEffort = protocol.models.interview.effort;
  return (
    (conv !== 'low' && conv !== 'medium')
    || (modelEffort !== undefined
      && (modelEffort !== conv || (modelEffort !== 'low' && modelEffort !== 'medium')))
  );
}

function hasNonLegacyAnalysisEffort(protocol: Protocol): boolean {
  return (['reading', 'crossCase', 'explore'] as const).some(
    (job) => protocol.models[job].effort !== undefined && protocol.models[job].effort !== 'medium',
  );
}

/** Non-legacy thinking efforts a writer before V9 (`saveRevision` / `V7` / `V8`) does not know. */
function hasV9Fields(protocol: Protocol): boolean {
  return hasNonLegacyInterviewEffort(protocol) || hasNonLegacyAnalysisEffort(protocol);
}

/**
 * A version is saved against the one the editor started from: a save from an
 * older one stores nothing and gets the current version back, with its author.
 * A repeat of a save under its key is answered from the version it wrote.
 * Legacy `saveRevision` / `saveRevisionV7` holds a writer when the current
 * version carries 6.6 or V9 fields; `saveRevisionV8` holds a writer when the
 * current version carries V9 fields; `saveRevisionV9` replaces any version.
 */
const saveRevisionStep = (
  ws: WorkspaceContext,
  grant: Granted,
  input: Methods.SaveRevisionInput,
  writerLevel: 'v7' | 'v8' | 'v9',
): ObjectReply<'saveRevision'> => {
  const { studyId, expectedRevision, idempotencyKey, now } = input;
  // A first version is authorized in the project it names, so it is written there and nowhere else.
  const projectId = expectedRevision === 0 && 'projectId' in input ? input.projectId : null;
  const validated = validateProtocol(input.protocol);
  if (
    typeof studyId !== 'string' || !STUDY_ID.test(studyId)
    || (projectId === null && !isRevision(expectedRevision))
    || typeof idempotencyKey !== 'string' || !IDEMPOTENCY_KEY.test(idempotencyKey)
    || !isSafeTime(now)
    || !validated.ok
  ) {
    return invalid;
  }
  if (validated.protocol.stimulus?.source.kind === 'url') {
    const appOrigin = ws.env.APP_BASE_URL !== undefined ? String(ws.env.APP_BASE_URL) : undefined;
    if (!isSafeExternalStimulusUrl(validated.protocol.stimulus.source.url, appOrigin)) {
      return invalid;
    }
  }
  const author = grantee(grant).id;
  const { sql } = ws;
  const revision = expectedRevision + 1;
  const found = readStudyWithCurrent(ws, studyId);
  // An id already used in another project says nothing of the study there, a repeated save included.
  if (found?.current && projectId !== null && found.study.projectId !== projectId) return notFound;
  if (found?.current) {
    if (writerLevel === 'v7' && (hasV8Fields(found.current.protocol) || hasV9Fields(found.current.protocol))) {
      return { status: 'unavailable' };
    }
    if (writerLevel === 'v8' && hasV9Fields(found.current.protocol)) {
      return { status: 'unavailable' };
    }
  }

  const receiptKey = `${studyId}:${idempotencyKey}`;
  const receipt = sql
    .exec<{ fingerprint: string; disposition: string; expires_at: number }>(
      // A receipt stored without the prefix belongs only to the study its target names.
      `SELECT fingerprint, disposition, expires_at FROM idempotency_receipts
        WHERE operation_family = ? AND target_id = ? AND key_digest IN (?, ?)
        ORDER BY (key_digest = ?) DESC LIMIT 1`,
      SAVE_FAMILY, studyId, receiptKey, idempotencyKey, receiptKey,
    )
    .toArray()[0];
  if (receipt && receipt.expires_at > now) {
    const written = receipt.disposition === 'saved' && receipt.fingerprint === String(revision)
      ? sql.exec<{ protocol_json: string }>(`SELECT protocol_json FROM study_revisions WHERE study_id = ? AND revision = ?`, studyId, revision).toArray()[0]
      : undefined;
    if (written) {
      try {
        const storedProjected = projectProtocol(JSON.parse(written.protocol_json) as object);
        if (canonicalJson(storedProjected) === canonicalJson(validated.protocol)) {
          return { status: 'saved', revision };
        }
      } catch {
        // Malformed stored JSON falls through to key-reused.
      }
    }
    return { status: 'key-reused' };
  }

  if (found?.current && found.study.revision !== expectedRevision) {
    return { status: 'stale', current: found.current, people: namedIn(ws, found.current) };
  }
  if (!found?.current && (projectId === null || isFenced(ws, 'study', studyId, now))) return notFound;
  if (!isRevision(revision)) return invalid;

  let stimulusToCopy: { stimulusId: string; sha256: string; html: string; byte_length: number } | null = null;
  if (validated.protocol.stimulus?.source.kind === 'html') {
    const { stimulusId, sha256 } = validated.protocol.stimulus.source;
    const local = sql
      .exec<{ sha256: string }>(`SELECT sha256 FROM study_stimuli WHERE study_id = ? AND id = ?`, studyId, stimulusId)
      .toArray()[0];
    if (local) {
      if (local.sha256 !== sha256) return invalid;
    } else if (projectId !== null) {
      const copied = sql
        .exec<{ html: string; byte_length: number }>(
          `SELECT st.html, st.byte_length
             FROM study_stimuli st
             JOIN studies s ON s.id = st.study_id
             JOIN project_members pm ON pm.project_id = s.project_id
            WHERE st.id = ? AND st.sha256 = ? AND pm.person_id = ?
            ORDER BY st.created_at DESC
            LIMIT 1`,
          stimulusId,
          sha256,
          author,
        )
        .toArray()[0];
      if (!copied) return invalid;
      stimulusToCopy = { stimulusId, sha256, html: copied.html, byte_length: copied.byte_length };
    } else {
      return invalid;
    }
  }

  if (projectId !== null) {
    sql.exec(`INSERT INTO studies (id, revision, created_at, updated_at, project_id) VALUES (?, 1, ?, ?, ?)`, studyId, now, now, projectId);
  }
  if (stimulusToCopy) {
    sql.exec(
      `INSERT INTO study_stimuli (study_id, id, sha256, html, byte_length, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      studyId,
      stimulusToCopy.stimulusId,
      stimulusToCopy.sha256,
      stimulusToCopy.html,
      stimulusToCopy.byte_length,
      now,
      author,
    );
  }
  advance(ws, { studyId, revision, createdAt: now, createdBy: { by: author }, protocol: validated.protocol });
  sql.exec(
    `INSERT INTO idempotency_receipts (operation_family, key_digest, fingerprint, target_id, disposition, result_json, created_at, expires_at)
     VALUES (?, ?, ?, ?, 'saved', NULL, ?, ?)
     ON CONFLICT (operation_family, key_digest) DO UPDATE SET
       fingerprint = excluded.fingerprint, target_id = excluded.target_id, disposition = excluded.disposition,
       created_at = excluded.created_at, expires_at = excluded.expires_at`,
    SAVE_FAMILY, receiptKey, String(revision), studyId, now, now + RECEIPT_TTL_MS,
  );
  return { status: 'saved', revision };
};

function sha256Utf8(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function readSaveReceipt(
  sql: SqlStorage,
  studyId: string,
  receiptKey: string,
  idempotencyKey: string,
): { fingerprint: string; disposition: string; expires_at: number } | undefined {
  return sql
    .exec<{ fingerprint: string; disposition: string; expires_at: number }>(
      // A receipt stored without the prefix belongs only to the study its target names.
      `SELECT fingerprint, disposition, expires_at FROM idempotency_receipts
        WHERE operation_family = ? AND target_id = ? AND key_digest IN (?, ?)
        ORDER BY (key_digest = ?) DESC LIMIT 1`,
      SAVE_FAMILY, studyId, receiptKey, idempotencyKey, receiptKey,
    )
    .toArray()[0];
}

function writeSaveReceipt(
  sql: SqlStorage,
  receiptKey: string,
  fingerprint: string,
  studyId: string,
  disposition: 'saved' | 'created',
  now: number,
): void {
  sql.exec(
    `INSERT INTO idempotency_receipts (operation_family, key_digest, fingerprint, target_id, disposition, result_json, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?)
     ON CONFLICT (operation_family, key_digest) DO UPDATE SET
       fingerprint = excluded.fingerprint, target_id = excluded.target_id, disposition = excluded.disposition,
       created_at = excluded.created_at, expires_at = excluded.expires_at`,
    SAVE_FAMILY, receiptKey, fingerprint, studyId, disposition, now, now + RECEIPT_TTL_MS,
  );
}

function checkStimulusUrlOrigin(ws: WorkspaceContext, protocol: Protocol): boolean {
  if (protocol.stimulus?.source.kind !== 'url') return true;
  const appOrigin = ws.env.APP_BASE_URL !== undefined ? String(ws.env.APP_BASE_URL) : undefined;
  return isSafeExternalStimulusUrl(protocol.stimulus.source.url, appOrigin);
}

export const createStudy: ResearcherStep<'createStudy'> = (ws, grant, input) => {
  const { projectId, studyId, idempotencyKey, now } = input;
  const trimmedName = typeof input.name === 'string' ? input.name.trim() : '';
  if (
    typeof studyId !== 'string' || !STUDY_ID.test(studyId)
    || typeof projectId !== 'string' || projectId.length === 0 || projectId.length > PROTOCOL_LIMITS.studyId
    || typeof idempotencyKey !== 'string' || !IDEMPOTENCY_KEY.test(idempotencyKey)
    || !isSafeTime(now)
    || trimmedName.length === 0 || trimmedName.length > PROTOCOL_LIMITS.name
    || (input.ground !== undefined && !isGround(input.ground))
    || (input.researchQuestion !== undefined && typeof input.researchQuestion !== 'string')
    || (input.description !== undefined && typeof input.description !== 'string')
    || (input.collecting !== undefined && input.collecting !== 'open' && input.collecting !== 'paused')
  ) {
    return invalid;
  }

  const collecting: Methods.Collecting = input.collecting ?? 'paused';
  const researchQuestion = input.researchQuestion ?? '';
  const description = input.description ?? '';
  const { sql } = ws;
  const found = readStudyWithCurrent(ws, studyId);
  if (found?.current && found.study.projectId !== projectId) return notFound;

  const receiptKey = `${studyId}:${idempotencyKey}`;
  const requestDigest = sha256Utf8(
    JSON.stringify(
      canonicalValue({
        projectId,
        name: trimmedName,
        ground: input.ground ?? null,
        researchQuestion,
        description,
        collecting,
      }),
    ),
  );
  const expectedFingerprint = `create:${requestDigest}`;
  const receipt = readSaveReceipt(sql, studyId, receiptKey, idempotencyKey);
  if (receipt && receipt.expires_at > now) {
    return receipt.disposition === 'created' && receipt.fingerprint === expectedFingerprint && found?.current
      ? { status: 'created', studyId, revision: 1 }
      : { status: 'key-reused' };
  }

  if (found?.current) {
    return { status: 'stale', current: found.current, people: namedIn(ws, found.current) };
  }
  if (isFenced(ws, 'study', studyId, now)) return notFound;

  const chosenGround =
    input.ground
    ?? nextGround(
      sql
        .exec<{ id: string; ground: string | null }>(
          `SELECT s.id, json_extract(r.protocol_json, '$.ground') AS ground
             FROM studies s JOIN study_revisions r ON r.study_id = s.id AND r.revision = s.revision
            WHERE s.project_id = ? ORDER BY s.created_at DESC, s.id`,
          projectId,
        )
        .toArray()
        .map((row) => studyGround(row.id, isGround(row.ground) ? row.ground : null)),
    );
  const provider = isProviderType(ws.env.AI_PROVIDER) ? ws.env.AI_PROVIDER : 'gemini';
  const defaultModel: ModelChoice = { provider, model: DEFAULT_MODEL_BY_PROVIDER[provider] };
  const readingLanguage = isInterviewLanguage(ws.env.ANALYSIS_LANGUAGE) ? ws.env.ANALYSIS_LANGUAGE : 'en';
  const initial = startingProtocol({
    name: trimmedName,
    researchQuestion,
    languages: ['en'],
    model: defaultModel,
    readingLanguage,
  });
  const validated = validateProtocol({
    ...initial,
    ground: chosenGround,
    description,
  });
  if (!validated.ok) return invalid;

  const author = grantee(grant).id;
  sql.exec(
    `INSERT INTO studies (id, revision, collecting, created_at, updated_at, project_id) VALUES (?, 1, ?, ?, ?, ?)`,
    studyId,
    collecting,
    now,
    now,
    projectId,
  );
  advance(ws, { studyId, revision: 1, createdAt: now, createdBy: { by: author }, protocol: validated.protocol });
  writeSaveReceipt(sql, receiptKey, expectedFingerprint, studyId, 'created', now);
  return { status: 'created', studyId, revision: 1 };
};

function saveProtocolSlice<S>(
  ws: WorkspaceContext,
  grant: Granted,
  kind: 'framing' | 'interview' | 'analysis',
  studyId: string,
  base: S,
  submitted: S,
  idempotencyKey: string,
  now: number,
  canonicalSliceJson: (slice: S) => string | null,
  extractSlice: (protocol: Protocol) => S,
  applySlice: (protocol: Protocol, slice: S) => Protocol,
  options?: {
    holdIfCurrent?: (protocol: Protocol) => boolean;
    legacyCanonicalSliceJson?: (slice: S) => string | null;
  },
): ObjectReply<'saveStudyFraming'> {
  const baseJson = canonicalSliceJson(base);
  const submittedJson = canonicalSliceJson(submitted);
  if (
    typeof studyId !== 'string' || !STUDY_ID.test(studyId)
    || typeof idempotencyKey !== 'string' || !IDEMPOTENCY_KEY.test(idempotencyKey)
    || !isSafeTime(now)
    || baseJson === null
    || submittedJson === null
  ) {
    return invalid;
  }

  const found = readStudyWithCurrent(ws, studyId);
  if (!found?.current || isFenced(ws, 'study', studyId, now)) return notFound;
  if (options?.holdIfCurrent?.(found.current.protocol)) return { status: 'unavailable' };

  const { sql } = ws;
  const sliceDigest = sha256Utf8(submittedJson);
  const legacyJson = options?.legacyCanonicalSliceJson ? options.legacyCanonicalSliceJson(submitted) : null;
  const legacyDigest = legacyJson !== null ? sha256Utf8(legacyJson) : null;
  const receiptKey = `${studyId}:${idempotencyKey}`;
  const receipt = readSaveReceipt(sql, studyId, receiptKey, idempotencyKey);
  if (receipt && receipt.expires_at > now) {
    const prefix = `${kind}:`;
    if (receipt.disposition === 'saved' && receipt.fingerprint.startsWith(prefix)) {
      const rest = receipt.fingerprint.slice(prefix.length);
      const colon = rest.indexOf(':');
      const revNum = colon > 0 ? Number(rest.slice(0, colon)) : NaN;
      const storedDigest = colon > 0 ? rest.slice(colon + 1) : '';
      if (isRevision(revNum) && (storedDigest === sliceDigest || (legacyDigest !== null && storedDigest === legacyDigest))) {
        return {
          status: 'saved',
          revision: revNum,
          current: found.current,
          people: namedIn(ws, found.current),
        };
      }
    }
    return { status: 'key-reused' };
  }

  const merged = applySlice(found.current.protocol, submitted);
  const validated = validateProtocol(merged);
  if (!validated.ok || !checkStimulusUrlOrigin(ws, validated.protocol)) {
    return invalid;
  }
  if (validated.protocol.stimulus?.source.kind === 'html') {
    const { stimulusId, sha256 } = validated.protocol.stimulus.source;
    const local = sql
      .exec<{ sha256: string }>(`SELECT sha256 FROM study_stimuli WHERE study_id = ? AND id = ?`, studyId, stimulusId)
      .toArray()[0];
    if (!local || local.sha256 !== sha256) return invalid;
  }

  const currentSliceJson = canonicalSliceJson(extractSlice(found.current.protocol));
  if (currentSliceJson !== baseJson) {
    return { status: 'stale', current: found.current, people: namedIn(ws, found.current) };
  }

  const revision = found.study.revision + 1;
  if (!isRevision(revision)) return invalid;

  const author = grantee(grant).id;
  const nextRevision: StudyRevision = {
    studyId,
    revision,
    createdAt: now,
    createdBy: { by: author },
    protocol: validated.protocol,
  };
  advance(ws, nextRevision);
  writeSaveReceipt(sql, receiptKey, `${kind}:${revision}:${sliceDigest}`, studyId, 'saved', now);
  return { status: 'saved', revision, current: nextRevision, people: namedIn(ws, nextRevision) };
}

function projectLegacyInterviewSlice(raw: unknown): InterviewProtocolSlice | null {
  if (!isPlainObject(raw) || !isPlainObject(raw.model)) return null;
  if (raw.conversationReasoning !== 'low' && raw.conversationReasoning !== 'medium') return null;
  return {
    ...(raw as unknown as InterviewProtocolSlice),
    model: {
      provider: raw.model.provider as ModelChoice['provider'],
      model: raw.model.model as string,
    },
    conversationReasoning: raw.conversationReasoning,
  };
}

function projectLegacyAnalysisSlice(raw: unknown): AnalysisProtocolSlice | null {
  if (!isPlainObject(raw) || !isPlainObject(raw.models)) return null;
  const jobs = ['reading', 'crossCase', 'explore'] as const;
  const models: Record<string, unknown> = {};
  for (const job of jobs) {
    const choice = raw.models[job];
    if (!isPlainObject(choice)) return null;
    models[job] = {
      provider: choice.provider,
      model: choice.model,
    };
  }
  return {
    ...(raw as unknown as AnalysisProtocolSlice),
    models: models as AnalysisProtocolSlice['models'],
  };
}

export const saveStudyFraming: ResearcherStep<'saveStudyFraming'> = (ws, grant, input) =>
  saveProtocolSlice(
    ws,
    grant,
    'framing',
    input.studyId,
    input.base,
    input.framing,
    input.idempotencyKey,
    input.now,
    canonicalStudyFramingJson,
    extractStudyFraming,
    applyStudyFraming,
  );

export const saveInterviewProtocol: ResearcherStep<'saveInterviewProtocol'> = (ws, grant, input) => {
  const base = projectLegacyInterviewSlice(input.base);
  const submitted = projectLegacyInterviewSlice(input.interview);
  if (!base || !submitted) return invalid;
  return saveProtocolSlice(
    ws,
    grant,
    'interview',
    input.studyId,
    base,
    submitted,
    input.idempotencyKey,
    input.now,
    canonicalInterviewProtocolJson,
    extractInterviewProtocol,
    applyInterviewProtocol,
    {
      holdIfCurrent: hasNonLegacyInterviewEffort,
      legacyCanonicalSliceJson: legacyCanonicalInterviewProtocolJson,
    },
  );
};

export const saveInterviewProtocolV9: ResearcherStep<'saveInterviewProtocol'> = (ws, grant, input) =>
  saveProtocolSlice(
    ws,
    grant,
    'interview',
    input.studyId,
    input.base,
    input.interview,
    input.idempotencyKey,
    input.now,
    canonicalInterviewProtocolJson,
    extractInterviewProtocol,
    applyInterviewProtocol,
    {
      legacyCanonicalSliceJson: legacyCanonicalInterviewProtocolJson,
    },
  );

export const saveAnalysisProtocol: ResearcherStep<'saveAnalysisProtocol'> = (ws, grant, input) => {
  const base = projectLegacyAnalysisSlice(input.base);
  const submitted = projectLegacyAnalysisSlice(input.analysis);
  if (!base || !submitted) return invalid;
  return saveProtocolSlice(
    ws,
    grant,
    'analysis',
    input.studyId,
    base,
    submitted,
    input.idempotencyKey,
    input.now,
    canonicalAnalysisProtocolJson,
    extractAnalysisProtocol,
    applyAnalysisProtocol,
    {
      holdIfCurrent: hasNonLegacyAnalysisEffort,
      legacyCanonicalSliceJson: legacyCanonicalAnalysisProtocolJson,
    },
  );
};

export const saveAnalysisProtocolV9: ResearcherStep<'saveAnalysisProtocol'> = (ws, grant, input) =>
  saveProtocolSlice(
    ws,
    grant,
    'analysis',
    input.studyId,
    input.base,
    input.analysis,
    input.idempotencyKey,
    input.now,
    canonicalAnalysisProtocolJson,
    extractAnalysisProtocol,
    applyAnalysisProtocol,
    {
      legacyCanonicalSliceJson: legacyCanonicalAnalysisProtocolJson,
    },
  );

export const saveRevision: ResearcherStep<'saveRevision'> = (ws, grant, input) => saveRevisionStep(ws, grant, input, 'v7');
export const saveRevisionV8: ResearcherStep<'saveRevision'> = (ws, grant, input) => saveRevisionStep(ws, grant, input, 'v8');
export const saveRevisionV9: ResearcherStep<'saveRevision'> = (ws, grant, input) => saveRevisionStep(ws, grant, input, 'v9');

export const putStudyStimulus: ResearcherStep<'putStudyStimulus'> = (ws, grant, input) => {
  if (
    typeof input.studyId !== 'string' || !STUDY_ID.test(input.studyId)
    || typeof input.html !== 'string' || input.html.trim() === '' || hasLoneSurrogate(input.html)
    || !isSafeTime(input.now)
  ) {
    return invalid;
  }
  const byteLength = utf8Bytes(input.html);
  if (byteLength < 1) return invalid;
  if (byteLength > MAX_STIMULUS_HTML_BYTES) return { status: 'too-large' };
  if (!readStudyWithCurrent(ws, input.studyId)?.current || isFenced(ws, 'study', input.studyId, input.now)) {
    return notFound;
  }
  const sha256 = createHash('sha256').update(input.html, 'utf8').digest('hex');
  const existing = ws.sql
    .exec<{ id: string; sha256: string; byte_length: number }>(
      `SELECT id, sha256, byte_length FROM study_stimuli WHERE study_id = ? AND sha256 = ? ORDER BY created_at ASC, id ASC LIMIT 1`,
      input.studyId,
      sha256,
    )
    .toArray()[0];
  if (existing) {
    return {
      status: 'stored',
      stimulusId: existing.id,
      sha256: existing.sha256,
      byteLength: existing.byte_length,
    };
  }
  const candidateId = `stim-${sha256.slice(0, 32)}`;
  const idTaken = ws.sql
    .exec(`SELECT 1 FROM study_stimuli WHERE study_id = ? AND id = ? LIMIT 1`, input.studyId, candidateId)
    .toArray().length > 0;
  const stimulusId = idTaken ? `stim-${crypto.randomUUID()}` : candidateId;
  const author = grantee(grant).id;
  ws.sql.exec(
    `INSERT INTO study_stimuli (study_id, id, sha256, html, byte_length, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    input.studyId,
    stimulusId,
    sha256,
    input.html,
    byteLength,
    input.now,
    author,
  );
  bumpMutationSeq(ws.sql, input.now);
  return { status: 'stored', stimulusId, sha256, byteLength };
};

export const readStudyStimulus: ResearcherStep<'readStudyStimulus'> = (ws, _grant, input) => {
  if (
    typeof input.studyId !== 'string' || !STUDY_ID.test(input.studyId)
    || typeof input.stimulusId !== 'string' || !STIMULUS_ID.test(input.stimulusId)
  ) {
    return invalid;
  }
  if (!readStudyWithCurrent(ws, input.studyId)?.current) return notFound;
  const row = ws.sql
    .exec<{
      id: string;
      sha256: string;
      html: string;
      byte_length: number;
      created_at: number;
      created_by: string;
    }>(
      `SELECT id, sha256, html, byte_length, created_at, created_by
         FROM study_stimuli WHERE study_id = ? AND id = ?`,
      input.studyId,
      input.stimulusId,
    )
    .toArray()[0];
  if (!row) return notFound;
  return {
    status: 'found',
    stimulusId: row.id,
    html: row.html,
    sha256: row.sha256,
    byteLength: row.byte_length,
    createdAt: row.created_at,
    createdBy: row.created_by,
  };
};

/**
 * The next version is the current one plus this code, whatever version the
 * reader's page showed: two people adding a code at once both keep theirs.
 */
export const addCode: ResearcherStep<'addCode'> = (ws, grant, input) => {
  if (typeof input.label !== 'string' || !['string', 'undefined'].includes(typeof input.definition) || !isSafeTime(input.now)) return invalid;
  const author = grantee(grant).id;
  const found = readStudyWithCurrent(ws, input.studyId);
  if (!found?.current) return notFound;
  const label = input.label.trim();
  const { protocol } = found.current;
  const { codebook } = protocol.reading;
  const existing = codebook.find((code) => code.label === label);
  if (existing) return { status: 'exists', code: existing, people: peopleByIds(ws, [existing.addedBy]) };

  const definition = input.definition?.trim();
  const code: Code = { id: crypto.randomUUID(), label, ...(definition ? { definition } : {}), addedBy: author };
  if (!label || codebook.length >= PROTOCOL_LIMITS.codes || codeProblems(code, new Set(codebook.map(entry => entry.id))).length > 0) {
    return invalid;
  }
  const next = { ...protocol, reading: { ...protocol.reading, codebook: [...codebook, code] } };
  const revision = found.study.revision + 1;
  if (!isRevision(revision) || serializedBytes(next) > PROTOCOL_LIMITS.bytes) return invalid;
  advance(ws, { studyId: input.studyId, revision, createdAt: input.now, createdBy: { by: author }, protocol: next });
  return { status: 'added', code, revision, people: peopleByIds(ws, [author]) };
};

export const deleteStudy: ResearcherStep<'deleteStudy'> = (ws, _grant, input) => {
  if (!isSafeTime(input.now)) return invalid;
  if (!readStudyWithCurrent(ws, input.studyId)?.current) return notFound;
  removeStudy(ws, input.studyId, input.now);
  return { status: 'deleted' };
};

/** Pausing changes who may start, never the version. */
export const setCollecting: ResearcherStep<'setCollecting'> = (ws, _grant, input) => {
  if ((input.collecting !== 'open' && input.collecting !== 'paused') || !isSafeTime(input.now)) return invalid;
  const cursor = ws.sql.exec(
    `UPDATE studies SET collecting = ?, updated_at = ? WHERE id = ? AND EXISTS (SELECT 1 FROM study_revisions r WHERE r.study_id = studies.id)`,
    input.collecting, input.now, input.studyId,
  );
  return cursor.rowsWritten > 0 ? { status: 'set' } : notFound;
};

/** The interviews open at `now`, by version, with what each version does with one ended unfinished. */
export const countInProgress: ResearcherStep<'countInProgress'> = (ws, _grant, input) => {
  if (!isSafeTime(input.now)) return invalid;
  const byRevision = ws.sql
    .exec<{ revision: number; open: number; unfinished: Protocol['unfinished'] }>(
      `SELECT o.revision, COUNT(*) AS open, json_extract(r.protocol_json, '$.unfinished') AS unfinished
         FROM sessions o JOIN study_revisions r ON r.study_id = o.study_id AND r.revision = o.revision
        WHERE o.study_id = ? AND ${OPEN_AT} GROUP BY o.revision ORDER BY o.revision DESC`,
      input.studyId, ...openAtBindings(input.now),
    )
    .toArray();
  return { status: 'counted', open: byRevision.reduce((sum, row) => sum + row.open, 0), byRevision };
};

/** Ends every interview open when it runs; one already past its time ends as lapsed and is not counted. */
export const endInProgress: ResearcherStep<'endInProgress'> = (ws, _grant, input) => {
  if (!isSafeTime(input.now)) return invalid;
  let kept = 0;
  let deleted = 0;
  for (const session of openSessions(ws, 'study_id', input.studyId)) {
    if (input.now >= lapsesAt(session)) endSession(ws, session, 'lapsed', lapsesAt(session));
    else if (endSession(ws, session, 'ended-by-researcher', input.now).kept) kept += 1;
    else deleted += 1;
  }
  return { status: 'ended', ended: kept + deleted, kept, deleted };
};
