// One synthetic study held in memory, answering the Overview's port as the
// store does: the same closed replies, roles checked first, an ended
// interview kept or deleted by its own version's setting. The development
// page and the place's tests share it. Nothing here is a real study.

import type { CreateLinkReply, OverviewPort } from '@/components/study/port';
import type { Ending } from '@/lib/conversation/types';
import type { Person, ProjectRole } from '@/lib/people/types';
import type { StudyRevision } from '@/lib/protocol/types';
import type { Collecting, InterviewListItem, MethodReply } from '@/lib/storage/methods';
import type { ParticipantLink } from '@/lib/storage/types';

export interface MemoryStudyStart {
  studyId: string;
  projectId: string;
  collecting: Collecting;
  /** Every version, oldest first; the last is current. */
  revisions: StudyRevision[];
  /** Everyone a version may name as whoever saved it. */
  people: Person[];
  links: ParticipantLink[];
  interviews: InterviewListItem[];
  /** Interviews in progress: the version each runs under and the link it came through. */
  sessions: { revision: number; linkId: string }[];
  now: () => number;
}

type Refusal = 'forbidden' | 'not-found' | 'held' | 'unavailable' | 'ambiguous';

export function memoryStudy(start: MemoryStudyStart) {
  const { studyId, projectId, revisions, people, now } = start;
  let collecting = start.collecting;
  let links = [...start.links];
  let interviews = [...start.interviews];
  let sessions = [...start.sessions];
  let nextNumber = Math.max(0, ...interviews.map((interview) => interview.number)) + 1;
  let minted = 0;
  const refusals = new Map<keyof OverviewPort, Refusal>();

  const current = () => revisions[revisions.length - 1];
  const namedBy = (revision: StudyRevision) =>
    people.filter((person) => revision.createdBy !== 'upgrade' && person.id === revision.createdBy.by);
  const held = { status: 'held', reason: 'maintenance' } as const;

  /** Ends the given sessions as the store does; returns how many were kept. */
  function end(ending: typeof sessions, how: Ending): number {
    let kept = 0;
    for (const session of ending) {
      const revision = revisions.find((candidate) => candidate.revision === session.revision);
      if (revision?.protocol.unfinished !== 'keep') continue;
      kept += 1;
      const number = nextNumber++;
      interviews.push({
        id: `session-memory-${number}`,
        studyId,
        number,
        ended: { sessionDigest: `digest-${number}`, how, at: now() },
        completedAt: now(),
      });
    }
    sessions = sessions.filter((session) => !ending.includes(session));
    return kept;
  }

  function port(role: ProjectRole): OverviewPort {
    /** The scripted reply for this call, the role's refusal of a write, or nothing. */
    function refused(method: keyof OverviewPort, writes: boolean) {
      const scripted = refusals.get(method);
      refusals.delete(method);
      if (scripted === 'held') return held;
      if (scripted) return { status: scripted } as { status: Exclude<Refusal, 'held'> };
      if (writes && role === 'read') return { status: 'forbidden' } as const;
      return null;
    }
    const answer = <R>(method: keyof OverviewPort, writes: boolean, reply: () => R) =>
      Promise.resolve((refused(method, writes) ?? reply()) as R);

    return {
      readStudy: () => answer<MethodReply<'readStudy'>>('readStudy', false, () => ({
        status: 'found',
        study: { id: studyId, projectId, revision: current().revision, collecting, createdAt: revisions[0].createdAt, updatedAt: current().createdAt },
        current: current(),
        people: namedBy(current()),
      })),
      readRevision: ({ revision }) => answer<MethodReply<'readRevision'>>('readRevision', false, () => {
        const found = revisions.find((candidate) => candidate.revision === revision);
        return found ? { status: 'found', revision: found, people: namedBy(found) } : { status: 'not-found' };
      }),
      countInProgress: () => answer<MethodReply<'countInProgress'>>('countInProgress', false, () => {
        const byRevision: Record<number, number> = {};
        for (const session of sessions) byRevision[session.revision] = (byRevision[session.revision] ?? 0) + 1;
        return { status: 'counted', open: sessions.length, byRevision };
      }),
      listInterviews: () => answer<MethodReply<'listInterviews'>>('listInterviews', false, () => ({ status: 'interviews', interviews: [...interviews] })),
      listLinks: () => answer<MethodReply<'listLinks'>>('listLinks', false, () => ({ status: 'links', links: [...links] })),
      setCollecting: (input) => answer<MethodReply<'setCollecting'>>('setCollecting', true, () => {
        collecting = input.collecting;
        return { status: 'set' };
      }),
      endInProgress: () => answer<MethodReply<'endInProgress'>>('endInProgress', true, () => {
        const ended = sessions.length;
        const kept = end(sessions, 'ended-by-researcher');
        return { status: 'ended', ended, kept, deleted: ended - kept };
      }),
      createLink: ({ label, expiresAt }) => answer<CreateLinkReply>('createLink', true, () => {
        if (collecting === 'paused') return { status: 'paused' };
        minted += 1;
        const link: ParticipantLink = { id: `link-memory-${minted}`, studyId, label, createdAt: now(), expiresAt, revokedAt: null };
        links.push(link);
        return { status: 'created', link, url: `https://interviews.uni.example/p/Xk3fQ9wLm2Rt7VbN${minted}` };
      }),
      revokeLink: ({ linkId }) => answer<MethodReply<'revokeLink'>>('revokeLink', true, () => {
        if (!links.some((link) => link.id === linkId)) return { status: 'not-found' };
        links = links.map((link) => (link.id === linkId && link.revokedAt === null ? { ...link, revokedAt: now() } : link));
        const through = sessions.filter((session) => session.linkId === linkId);
        return { status: 'revoked', ended: through.length, kept: end(through, 'link-revoked') };
      }),
    };
  }

  return {
    port,
    /** A participant starts an interview. */
    join(revision: number, linkId: string) {
      sessions.push({ revision, linkId });
    },
    /** The next call of this method gets this reply instead of an answer. */
    refuseNext(method: keyof OverviewPort, reply: Refusal) {
      refusals.set(method, reply);
    },
  };
}

export type MemoryStudy = ReturnType<typeof memoryStudy>;
