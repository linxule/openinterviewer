// One synthetic study held in memory, answering the Overview's port as the
// store does: the same closed replies, roles checked first, an ended
// interview kept or deleted by its own version's setting. `useShell` stands in
// for the shell, the study's one reader. The development page and the place's
// tests share both. Nothing here is a real study.

import { useCallback, useState } from 'react';
import type { CreateLinkReply, OverviewPort, StudyFound } from '@/components/study/port';
import type { Ending } from '@/lib/conversation/types';
import type { Person, ProjectRole } from '@/lib/people/types';
import {
  applyStudyFraming,
  canonicalStudyFramingJson,
  extractStudyFraming,
} from '@/lib/protocol/slices';
import type { StudyRevision } from '@/lib/protocol/types';
import { validateProtocol } from '@/lib/protocol/validate';
import type { Collecting, InterviewListItem, LinkListItem, MethodReply } from '@/lib/storage/methods';

export interface MemoryStudyStart {
  studyId: string;
  projectId: string;
  collecting: Collecting;
  /** Every version, oldest first; the last is current. */
  revisions: StudyRevision[];
  /** Everyone a version may name as whoever saved it. */
  people: Person[];
  links: LinkListItem[];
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
  const usedFramingKeys = new Map<string, { revision: number; body: string }>();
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
      links = links.map((link) => (link.id === session.linkId ? { ...link, interviews: link.interviews + 1 } : link));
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
      countInProgress: () => answer<MethodReply<'countInProgress'>>('countInProgress', false, () => ({
        status: 'counted',
        open: sessions.length,
        byRevision: [...revisions].reverse().flatMap((revision) => {
          const open = sessions.filter((session) => session.revision === revision.revision).length;
          return open > 0 ? [{ revision: revision.revision, open, unfinished: revision.protocol.unfinished }] : [];
        }),
      })),
      listInterviews: () => answer<MethodReply<'listInterviews'>>('listInterviews', false, () => ({ status: 'interviews', interviews: [...interviews] })),
      listLinks: () => answer<MethodReply<'listLinks'>>('listLinks', false, () => ({ status: 'links', links: [...links] })),
      listCrossCaseReadings: () => answer<MethodReply<'listCrossCaseReadings'>>('listCrossCaseReadings', false, () => ({
        status: 'cross-case-readings',
        readings: [],
        runs: [],
        decisions: [],
        people: [],
      })),
      setCollecting: (input) => answer<MethodReply<'setCollecting'>>('setCollecting', true, () => {
        collecting = input.collecting;
        return { status: 'set' };
      }),
      saveStudyFraming: (input) => answer<MethodReply<'saveStudyFraming'>>('saveStudyFraming', true, () => {
        if (input.studyId !== studyId) return { status: 'not-found' };
        const baseJson = canonicalStudyFramingJson(input.base);
        const submittedJson = canonicalStudyFramingJson(input.framing);
        if (baseJson === null || submittedJson === null) return { status: 'invalid' };
        const latest = current();
        const used = usedFramingKeys.get(input.idempotencyKey);
        if (used) {
          return used.body === submittedJson
            ? { status: 'saved', revision: used.revision, current: latest, people: namedBy(latest) }
            : { status: 'key-reused' };
        }
        const validated = validateProtocol(applyStudyFraming(latest.protocol, input.framing));
        if (!validated.ok) return { status: 'invalid' };
        if (canonicalStudyFramingJson(extractStudyFraming(latest.protocol)) !== baseJson) {
          return { status: 'stale', current: latest, people: namedBy(latest) };
        }
        const authorId = latest.createdBy === 'upgrade' ? (people[0]?.id ?? 'person-memory') : latest.createdBy.by;
        const next: StudyRevision = {
          studyId,
          revision: latest.revision + 1,
          createdAt: now(),
          createdBy: { by: authorId },
          protocol: validated.protocol,
        };
        revisions.push(next);
        usedFramingKeys.set(input.idempotencyKey, { revision: next.revision, body: submittedJson });
        return { status: 'saved', revision: next.revision, current: next, people: namedBy(next) };
      }),
      endInProgress: () => answer<MethodReply<'endInProgress'>>('endInProgress', true, () => {
        const ended = sessions.length;
        const kept = end(sessions, 'ended-by-researcher');
        return { status: 'ended', ended, kept, deleted: ended - kept };
      }),
      createLink: ({ label, expiresAt }) => answer<CreateLinkReply>('createLink', true, () => {
        minted += 1;
        const link = { id: `link-memory-${minted}`, studyId, label, createdAt: now(), expiresAt, revokedAt: null };
        links.push({ ...link, interviews: 0 });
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
    /** What the shell reads once and hands every place. */
    found: (): StudyFound => ({
      status: 'found',
      study: { id: studyId, projectId, revision: current().revision, collecting, createdAt: revisions[0].createdAt, updatedAt: current().createdAt },
      current: current(),
      people: namedBy(current()),
    }),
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

/** The shell's part for a place on a memory study: the study as read, and a refresh that reads it again. */
export function useShell(study: MemoryStudy) {
  const [found, setFound] = useState(study.found);
  const refresh = useCallback(() => setFound(study.found()), [study]);
  return { found, refresh };
}
