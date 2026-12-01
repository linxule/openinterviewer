// Participant links, consent and greeting/interview admission budgets
//. Link ids are sha256 digests minted by the caller: no raw
// participant code is ever stored here. Expiry is absolute and checked at
// access, independent of cleanup.

import type * as Port from '../../src/lib/storage/types';
import type { LinkListItem } from '../../src/lib/storage/methods';
import { defaultLinkLabel, MAX_LINK_LABEL_CHARS } from '../../src/lib/storage/types';
import { renderConsentPage } from '../../src/lib/protocol/consentPage';
import { studyGround } from '../../src/lib/protocol/ground';
import { typedName } from '../../src/lib/projects/validation';
import type * as Rpc from './rpcTypes';
import { gate, type OperationClass, type WorkspaceContext } from './context';
import {
  decodeStudyRow,
  holdFor,
  isHex64,
  isPlainObject,
  isRevision,
  isSafeTime,
  keysetCursorAfter,
  logCorruptRecord,
  logStorageFailure,
  parseKeysetCursor,
  readStudyRow,
  readStudyWithCurrent,
  STUDY_ID,
} from './studies';
import { endSession, lapsesAt, OPEN_AT, openAtBindings, openSessions } from './conversation';
import { chargeBudgetWindows, isValidCounterList } from './budget';
import { sha256Hex } from '../../src/lib/digest';
import type { ObjectReply, OpenStep, ResearcherStep } from './access';

/** Unexpired, unrevoked links per workspace. */
export const MAX_ACTIVE_LINKS = 1_000;
export const CONSENT_TTL_MS = 4 * 60 * 60 * 1000;

const SESSION_ID = /^[A-Za-z0-9_-]{16,128}$/;
const CONSENT_STUDY_ID = /^[A-Za-z0-9_-]{1,120}$/;

// ---------- Link rows ----------

type LinkRow = {
  id: string;
  study_id: string;
  label: string;
  created_at: number;
  expires_at: number | null;
  revoked_at: number | null;
};

const LINK_COLUMNS = 'id, study_id, label, created_at, expires_at, revoked_at';

function decodeLinkRow(row: LinkRow): Port.ParticipantLink | null {
  if (
    !isHex64(row.id)
    || typeof row.study_id !== 'string'
    || row.study_id.length === 0
    || typeof row.label !== 'string'
    || !isSafeTime(row.created_at)
    || (row.expires_at !== null && !isSafeTime(row.expires_at))
    || (row.revoked_at !== null && !isSafeTime(row.revoked_at))
  ) {
    return null;
  }
  return {
    id: row.id,
    studyId: row.study_id,
    label: row.label,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
  };
}

export function readLinkRow(ws: WorkspaceContext, linkId: string): LinkRow | null {
  return ws.sql.exec<LinkRow>(`SELECT ${LINK_COLUMNS} FROM participant_links WHERE id = ?`, linkId).toArray()[0] ?? null;
}

export type LinkState =
  | { status: 'found'; link: Port.ParticipantLink }
  | { status: 'not-found' }
  | { status: 'expired' }
  | { status: 'revoked' }
  | { status: 'corrupt' };

/**
 * Resolve a link at `now`, revocation before expiry. Expiry stops new
 * entrants only: an `admitted` session keeps its link after it expires.
 */
export function resolveLink(ws: WorkspaceContext, linkId: string, now: number, use: 'entry' | 'admitted'): LinkState {
  const row = readLinkRow(ws, linkId);
  if (!row) return { status: 'not-found' };
  const link = decodeLinkRow(row);
  if (!link || link.id !== linkId) return { status: 'corrupt' };
  if (link.revokedAt !== null) return { status: 'revoked' };
  if (use === 'entry' && link.expiresAt !== null && link.expiresAt <= now) return { status: 'expired' };
  return { status: 'found', link };
}

export async function createParticipantLink(
  ws: WorkspaceContext,
  input: Rpc.CreateLinkRecordInput,
): Promise<Rpc.CreateLinkRecordOutcome> {
  try {
    if (
      !isHex64(input?.linkId)
      || typeof input.studyId !== 'string'
      || !STUDY_ID.test(input.studyId)
      || !isSafeTime(input.now)
      || (input.expiresAt !== null && (!isSafeTime(input.expiresAt) || input.expiresAt <= input.now))
    ) {
      return { status: 'unavailable' };
    }
    const { linkId, studyId, expiresAt, now } = input;
    return ws.storage.transactionSync((): Rpc.CreateLinkRecordOutcome => {
      const checked = gate(ws, 'researcher-mutation');
      if (!checked.ok) return { status: 'held', reason: checked.reason };
      const row = readStudyRow(ws, studyId);
      if (!row) return { status: 'study-not-found' };
      const study = decodeStudyRow(row);
      if (!study) {
        logCorruptRecord('createParticipantLink');
        return { status: 'unavailable' };
      }
      if (study.config.linksEnabled === false) return { status: 'links-disabled' };
      const active = ws.sql
        .exec<{ n: number }>(
          `SELECT COUNT(*) AS n FROM participant_links
            WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`,
          now,
        )
        .one().n;
      if (active >= MAX_ACTIVE_LINKS) return { status: 'quota-exceeded' };
      if (readLinkRow(ws, linkId)) return { status: 'id-collision' };
      const label = defaultLinkLabel(now);
      ws.sql.exec(
        `INSERT INTO participant_links (id, study_id, study_revision, created_at, expires_at, revoked_at, label)
         VALUES (?, ?, ?, ?, ?, NULL, ?)`,
        linkId,
        studyId,
        study.revision,
        now,
        expiresAt,
        label,
      );
      return {
        status: 'created',
        link: { id: linkId, studyId, label, createdAt: now, expiresAt, revokedAt: null },
      };
    });
  } catch (error) {
    logStorageFailure('createParticipantLink', error);
    return { status: 'unavailable' };
  }
}

const LINK_PURPOSE_CLASS: Record<Rpc.GetLinkInput['purpose'], OperationClass> = {
  exchange: 'participant-entry',
  session: 'participant-session',
  researcher: 'read',
};

export async function getParticipantLink(ws: WorkspaceContext, input: Rpc.GetLinkInput): Promise<Port.LinkLoadOutcome> {
  try {
    const purpose = input?.purpose;
    const operation = Object.prototype.hasOwnProperty.call(LINK_PURPOSE_CLASS, purpose)
      ? LINK_PURPOSE_CLASS[purpose]
      : undefined;
    if (!operation || !isSafeTime(input.now) || typeof input.linkId !== 'string') return { status: 'unavailable' };
    return ws.storage.transactionSync((): Port.LinkLoadOutcome => {
      const checked = gate(ws, operation);
      if (!checked.ok) return { status: 'held', reason: checked.reason };
      if (!isHex64(input.linkId)) return { status: 'not-found' };
      const state = resolveLink(ws, input.linkId, input.now, purpose === 'session' ? 'admitted' : 'entry');
      if (state.status === 'corrupt') {
        logCorruptRecord('getParticipantLink');
        return { status: 'unavailable' };
      }
      if (state.status === 'found' && purpose !== 'researcher') {
        const row = readStudyRow(ws, state.link.studyId);
        const study = row ? decodeStudyRow(row) : null;
        if (!study) return { status: 'not-found' };
        if (study.config.linksEnabled === false) return purpose === 'exchange' ? { status: 'paused' } : { status: 'not-found' };
      }
      return state;
    });
  } catch (error) {
    logStorageFailure('getParticipantLink', error);
    return { status: 'unavailable' };
  }
}

export async function listParticipantLinks(ws: WorkspaceContext, input: Rpc.ListLinksInput): Promise<Port.LinkListOutcome> {
  try {
    if (
      typeof input?.studyId !== 'string'
      || !STUDY_ID.test(input.studyId)
      || typeof input.maximum !== 'number'
      || !Number.isSafeInteger(input.maximum)
      || !isSafeTime(input.now)
    ) {
      return { status: 'unavailable' };
    }
    const maximum = Math.max(1, Math.min(input.maximum, MAX_ACTIVE_LINKS));
    return ws.storage.transactionSync((): Port.LinkListOutcome => {
      if (!gate(ws, 'read').ok) return { status: 'unavailable' };
      // Revoked and expired links stay listed until cleanup removes them: an
      // admitted session outlives its link's expiry and can still be revoked.
      const rows = ws.sql
        .exec<LinkRow>(
          `SELECT ${LINK_COLUMNS} FROM participant_links
            WHERE study_id = ?
            ORDER BY created_at DESC, id ASC
            LIMIT ?`,
          input.studyId,
          maximum + 1,
        )
        .toArray();
      const links: Port.ParticipantLinkMetadata[] = [];
      for (const row of rows.slice(0, maximum)) {
        const link = decodeLinkRow(row);
        if (!link) {
          logCorruptRecord('listParticipantLinks');
          return { status: 'unavailable' };
        }
        links.push({
          id: link.id,
          createdAt: link.createdAt,
          expiresAt: link.expiresAt,
          revokedAt: link.revokedAt,
        });
      }
      return { status: 'ok', links, truncated: rows.length > maximum };
    });
  } catch (error) {
    logStorageFailure('listParticipantLinks', error);
    return { status: 'unavailable' };
  }
}

export async function revokeParticipantLink(ws: WorkspaceContext, input: Rpc.RevokeLinkInput): Promise<Port.LinkRevokeOutcome> {
  try {
    if (typeof input?.studyId !== 'string' || typeof input.linkId !== 'string' || !isSafeTime(input.now)) {
      return { status: 'unavailable' };
    }
    const { studyId, linkId, now } = input;
    return ws.storage.transactionSync((): Port.LinkRevokeOutcome => {
      const checked = gate(ws, 'researcher-mutation');
      if (!checked.ok) return { status: 'held', reason: checked.reason };
      if (!isHex64(linkId)) return { status: 'not-found' };
      const row = readLinkRow(ws, linkId);
      if (!row) return { status: 'not-found' };
      const link = decodeLinkRow(row);
      if (!link) {
        logCorruptRecord('revokeParticipantLink');
        return { status: 'unavailable' };
      }
      if (link.studyId !== studyId) return { status: 'owner-conflict' };
      if (link.revokedAt !== null) return { status: 'already-revoked' };
      ws.sql.exec(`UPDATE participant_links SET revoked_at = ? WHERE id = ?`, now, linkId);
      return { status: 'revoked', revokedAt: now };
    });
  } catch (error) {
    logStorageFailure('revokeParticipantLink', error);
    return { status: 'unavailable' };
  }
}

// ---------- Consent ----------

function isValidConsentInput(input: Rpc.ConsentInput | undefined): input is Rpc.ConsentInput {
  return isPlainObject(input)
    && typeof input.participantSessionId === 'string'
    && SESSION_ID.test(input.participantSessionId)
    && typeof input.studyId === 'string'
    && CONSENT_STUDY_ID.test(input.studyId)
    && isRevision(input.studyRevision)
    && isHex64(input.consentHash)
    && isSafeTime(input.now)
    && input.now > 0;
}

function parseConsentRecord(json: string): Port.ParticipantConsentRecord | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  if (
    parsed.version !== 1
    || typeof parsed.participantSessionId !== 'string'
    || !SESSION_ID.test(parsed.participantSessionId)
    || typeof parsed.studyId !== 'string'
    || !CONSENT_STUDY_ID.test(parsed.studyId)
    || !isRevision(parsed.studyRevision)
    || !isHex64(parsed.consentHash)
    || !isSafeTime(parsed.acceptedAt)
    || parsed.acceptedAt <= 0
  ) {
    return null;
  }
  return {
    version: 1,
    participantSessionId: parsed.participantSessionId,
    studyId: parsed.studyId,
    studyRevision: parsed.studyRevision,
    consentHash: parsed.consentHash,
    acceptedAt: parsed.acceptedAt,
  };
}

export function consentMatches(record: Port.ParticipantConsentRecord, binding: Rpc.ConsentInput): boolean {
  return record.participantSessionId === binding.participantSessionId
    && record.studyId === binding.studyId
    && record.studyRevision === binding.studyRevision
    && record.consentHash === binding.consentHash;
}

/**
 * The unexpired consent stored for a session digest. `malformed` is reported
 * separately so callers can tell it from a missing consent.
 */
export function readConsent(
  ws: WorkspaceContext,
  sessionDigest: string,
  now: number,
): Port.ParticipantConsentRecord | 'absent' | 'malformed' {
  const row = ws.sql
    .exec<{ record_json: string; expires_at: number }>(
      `SELECT record_json, expires_at FROM consents WHERE session_digest = ?`,
      sessionDigest,
    )
    .toArray()[0];
  if (!row || row.expires_at <= now) return 'absent';
  return parseConsentRecord(row.record_json) ?? 'malformed';
}

export async function recordConsent(ws: WorkspaceContext, input: Rpc.ConsentInput): Promise<Port.RecordConsentOutcome> {
  try {
    if (!isValidConsentInput(input)) return { status: 'conflict' };
    const sessionDigest = await sha256Hex(input.participantSessionId);
    return ws.storage.transactionSync((): Port.RecordConsentOutcome => {
      const checked = gate(ws, 'participant-session');
      if (!checked.ok) return { status: 'held', reason: checked.reason };
      const row = readStudyRow(ws, input.studyId);
      const study = row ? decodeStudyRow(row) : null;
      if (!study || study.revision !== input.studyRevision || study.config.linksEnabled === false) return { status: 'conflict' };
      const existing = readConsent(ws, sessionDigest, input.now);
      if (existing === 'malformed') {
        logCorruptRecord('recordConsent');
        return { status: 'conflict' };
      }
      // First writer wins: a replay returns the stored record unchanged and
      // never renews its acceptance time or its absolute expiry.
      if (existing !== 'absent') {
        return consentMatches(existing, input) ? { status: 'accepted', consent: existing } : { status: 'conflict' };
      }
      // The store also refuses consent to a study revision that no longer exists.
      const consent: Port.ParticipantConsentRecord = {
        version: 1,
        participantSessionId: input.participantSessionId,
        studyId: input.studyId,
        studyRevision: input.studyRevision,
        consentHash: input.consentHash,
        acceptedAt: input.now,
      };
      ws.sql.exec(
        `INSERT INTO consents (session_digest, study_id, record_json, expires_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (session_digest) DO UPDATE SET
           study_id = excluded.study_id, record_json = excluded.record_json, expires_at = excluded.expires_at`,
        sessionDigest,
        input.studyId,
        JSON.stringify(consent),
        input.now + CONSENT_TTL_MS,
      );
      return { status: 'accepted', consent };
    });
  } catch (error) {
    logStorageFailure('recordConsent', error);
    return { status: 'unavailable' };
  }
}

export async function verifyConsent(ws: WorkspaceContext, input: Rpc.ConsentInput): Promise<Port.VerifyConsentOutcome> {
  try {
    if (!isValidConsentInput(input)) return { status: 'mismatch' };
    const sessionDigest = await sha256Hex(input.participantSessionId);
    return ws.storage.transactionSync((): Port.VerifyConsentOutcome => {
      if (!gate(ws, 'read').ok) return { status: 'unavailable' };
      const existing = readConsent(ws, sessionDigest, input.now);
      if (existing === 'malformed') logCorruptRecord('verifyConsent');
      if (existing === 'absent' || existing === 'malformed') return { status: 'missing' };
      return consentMatches(existing, input) ? { status: 'accepted', consent: existing } : { status: 'mismatch' };
    });
  } catch (error) {
    logStorageFailure('verifyConsent', error);
    return { status: 'unavailable' };
  }
}

// ---------- Greeting/interview/transcribe admission (first-consumption windows) ----------

/**
 * Check every counter, then charge every counter, in one synchronous
 * transaction (budget.ts). `rejectedIndex` is 0-based in counter order; a
 * denial mutates no scope. A window opens at its first charge and never slides.
 */
export async function admitParticipantRequest(ws: WorkspaceContext, input: Port.AdmissionInput): Promise<Port.AdmissionOutcome> {
  try {
    if (
      (input?.operation !== 'greeting' && input?.operation !== 'interview' && input?.operation !== 'transcribe')
      || !isValidCounterList(input.counters)
      || !isSafeTime(input.now)
    ) {
      return { status: 'unavailable' };
    }
    const { counters, now } = input;
    return ws.storage.transactionSync((): Port.AdmissionOutcome => {
      const checked = gate(ws, 'participant-session');
      if (!checked.ok) return { status: 'held', reason: checked.reason };
      const charged = chargeBudgetWindows(ws, counters, now);
      if (charged.status === 'corrupt') {
        logCorruptRecord('admitParticipantRequest');
        return { status: 'unavailable' };
      }
      return charged;
    });
  } catch (error) {
    logStorageFailure('admitParticipantRequest', error);
    return { status: 'unavailable' };
  }
}

// ---------- 6.0 links, by actor, and entering one ----------

const unavailable = { status: 'unavailable' } as const;
const invalid = { status: 'invalid' } as const;
const notFound = { status: 'not-found' } as const;
/** Participant cookies one browser presents on entering a link; more than this are not looked at. */
const MAX_PRESENTED_SESSIONS = 32;

/**
 * A link named by the researcher, or by its date when they leave the name
 * blank. It can be made while the study is paused: it opens when the study does.
 */
export const createLink: ResearcherStep<'createLink', Rpc.CreateLinkRpcInput, Rpc.CreateLinkRpcReply> = (ws, _grant, input) => {
  const { linkId, studyId, expiresAt, now } = input;
  if (
    !isHex64(linkId) || !isSafeTime(now)
    || (expiresAt !== null && (!isSafeTime(expiresAt) || expiresAt <= now))
  ) {
    return invalid;
  }
  const typed = typedName(input.label);
  if (typed === null) return invalid;
  const label = typed || defaultLinkLabel(now);
  if (label.length > MAX_LINK_LABEL_CHARS) return invalid;
  if (!readStudyWithCurrent(ws, studyId)) return notFound;
  const active = ws.sql
    .exec<{ n: number }>(`SELECT COUNT(*) AS n FROM participant_links WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`, now)
    .one().n;
  if (active >= MAX_ACTIVE_LINKS) return { status: 'quota-exceeded' };
  if (readLinkRow(ws, linkId)) return { status: 'id-collision' };
  ws.sql.exec(
    `INSERT INTO participant_links (id, study_id, created_at, expires_at, revoked_at, label) VALUES (?, ?, ?, ?, NULL, ?)`,
    linkId, studyId, now, expiresAt, label,
  );
  return { status: 'created', link: { id: linkId, studyId, label, createdAt: now, expiresAt, revokedAt: null } };
};

/** Links returned in one `listLinks` page. */
export const LINKS_PAGE_SIZE = 200;

/**
 * Every link of the study, newest first, a bounded page at a time, each with
 * the kept interviews that came through it: an expired or revoked one stays
 * listed until cleanup removes it, which waits while an interview that came
 * through it is kept.
 */
export const listLinks: ResearcherStep<'listLinks'> = (ws, _grant, input) => {
  if (!isSafeTime(input.now)) return invalid;
  let after: ReturnType<typeof parseKeysetCursor> = null;
  if (input.cursor !== undefined) {
    if (typeof input.cursor !== 'string') return invalid;
    after = parseKeysetCursor(input.cursor);
    if (!after) return invalid;
  }
  const rows = ws.sql
    .exec<LinkRow & { interviews: number }>(
      // A 6.0 interview came through its session's link; a 5.x one names its own.
      `SELECT ${LINK_COLUMNS},
              (SELECT COUNT(*) FROM interviews i LEFT JOIN sessions s ON s.id_digest = i.session_digest
                WHERE i.study_id = participant_links.study_id AND COALESCE(s.link_id, i.link_id) = participant_links.id) AS interviews
         FROM participant_links
        WHERE study_id = ?${after ? ' AND (created_at < ? OR (created_at = ? AND id > ?))' : ''}
        ORDER BY created_at DESC, id
        LIMIT ?`,
      input.studyId,
      ...(after ? [after.createdAt, after.createdAt, after.id] : []),
      LINKS_PAGE_SIZE + 1,
    )
    .toArray();
  const page = rows.slice(0, LINKS_PAGE_SIZE);
  const links: LinkListItem[] = [];
  for (const row of page) {
    const link = decodeLinkRow(row);
    if (link) links.push({ ...link, interviews: row.interviews });
    else logCorruptRecord('listLinks');
  }
  const last = page.at(-1);
  return {
    status: 'links',
    links,
    ...(rows.length > LINKS_PAGE_SIZE && last ? { nextCursor: keysetCursorAfter(last) } : {}),
  };
};

/** Revoking a link ends the interviews that came through it; revoking it again ends nothing more. */
export const revokeLink: ResearcherStep<'revokeLink'> = (ws, _grant, input) => {
  const { linkId, now } = input;
  if (!isSafeTime(now)) return invalid;
  if (!isHex64(linkId) || !readLinkRow(ws, linkId)) return notFound;
  ws.sql.exec(`UPDATE participant_links SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`, now, linkId);
  let ended = 0;
  let kept = 0;
  for (const session of openSessions(ws, 'link_id', linkId)) {
    if (now >= lapsesAt(session)) {
      endSession(ws, session, 'lapsed', lapsesAt(session));
      continue;
    }
    ended += 1;
    if (endSession(ws, session, 'link-revoked', now).kept) kept += 1;
  }
  return { status: 'revoked', ended, kept };
};

/**
 * What a participant opening a link is offered: the current version's
 * consent page in each of its languages. A browser that already has an
 * interview open on this link is offered that interview as well, also while
 * the study is paused or after the link expired: an interview in progress
 * continues through both, and the offer then says nothing new can start.
 */
export const enterLink: OpenStep<'enterLink', Rpc.EnterLinkRpcInput> = async (ws, input) => {
  try {
    if (
      typeof input?.linkId !== 'string' || !isSafeTime(input.now)
      || !Array.isArray(input.presentedSessions) || !input.presentedSessions.every(isHex64)
    ) {
      return invalid;
    }
    const { linkId, now } = input;
    return ws.storage.transactionSync((): ObjectReply<'enterLink'> => {
      const held = holdFor(ws, 'participant-entry');
      if (held) return held;
      if (!isHex64(linkId)) return notFound;
      const presented = input.presentedSessions.slice(0, MAX_PRESENTED_SESSIONS);
      const open = presented.length === 0 ? undefined : ws.sql
        .exec<{ id_digest: string; accepted_at: number }>(
          `SELECT id_digest, accepted_at FROM sessions
            WHERE link_id = ? AND ${OPEN_AT} AND id_digest IN (${presented.map(() => '?').join(', ')})
            ORDER BY accepted_at DESC LIMIT 1`,
          linkId, ...openAtBindings(now), ...presented,
        )
        .toArray()[0];
      const state = resolveLink(ws, linkId, now, open ? 'admitted' : 'entry');
      if (state.status === 'corrupt') {
        logCorruptRecord('enterLink');
        return unavailable;
      }
      if (state.status !== 'found') return state;
      const { link } = state;
      const found = readStudyWithCurrent(ws, link.studyId);
      if (!found) return notFound;
      const paused = found.study.collecting === 'paused';
      if (!open && paused) return { status: 'paused' };
      const expired = link.expiresAt !== null && link.expiresAt <= now;
      const { protocol } = found.current;
      return {
        status: 'offered',
        linkId,
        studyId: link.studyId,
        revision: found.study.revision,
        ground: studyGround(link.studyId, protocol.ground),
        languages: protocol.languages,
        page: protocol.languages.map((language) => renderConsentPage(protocol, language)),
        ...(open ? { resumable: { sessionDigest: open.id_digest, startedAt: open.accepted_at } } : {}),
        ...(expired ? { closed: 'expired' as const } : paused ? { closed: 'paused' as const } : {}),
      };
    });
  } catch (error) {
    logStorageFailure('enterLink', error);
    return unavailable;
  }
};
