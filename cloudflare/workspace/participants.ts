// Participant links and link entry. Link ids are sha256 digests minted by the
// caller: no raw participant code is ever stored here. Expiry is absolute and
// checked at access, independent of cleanup.

import { METHODS } from '../../src/lib/storage/methods';
import type * as Port from '../../src/lib/storage/types';
import type { LinkListItem } from '../../src/lib/storage/methods';
import { defaultLinkLabel, MAX_LINK_LABEL_CHARS } from '../../src/lib/storage/types';
import { renderConsentPage } from '../../src/lib/protocol/consentPage';
import { studyGround } from '../../src/lib/protocol/ground';
import { typedName } from '../../src/lib/projects/validation';
import type * as Rpc from './rpcTypes';
import type { WorkspaceContext } from './context';
import {
  holdFor,
  isHex64,
  isSafeTime,
  keysetCursorAfter,
  logCorruptRecord,
  logStorageFailure,
  parseKeysetCursor,
  readStudyWithCurrent,
} from './studies';
import { endSession, lapsesAt, OPEN_AT, openAtBindings, openSessions } from './conversation';
import type { ObjectReply, OpenStep, ResearcherStep } from './access';

/** Unexpired, unrevoked links per workspace. */
export const MAX_ACTIVE_LINKS = 1_000;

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
  if (!readStudyWithCurrent(ws, studyId)?.current) return notFound;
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
      const held = holdFor(ws, METHODS.enterLink.operationClass);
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
      if (!found?.current) return notFound;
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
