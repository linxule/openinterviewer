// What the Overview place needs from the study's store. Each call is one of
// the store's methods with its own input and closed reply; the page that
// renders the place supplies them over the researcher routes, which add who is
// asking and the time. The one difference from the store is a new link's
// address: the store replies with the link's code, and the route, which knows
// the installation's public origin, replies with the address built from it.

import type { MethodInput, MethodReply } from '@/lib/storage/methods';
import type { Protocol } from '@/lib/protocol/types';

type Read = 'readStudy' | 'readRevision' | 'countInProgress' | 'listInterviews' | 'listLinks';
type Write = 'setCollecting' | 'endInProgress' | 'revokeLink';

type Ask<M extends Read | Write | 'createLink'> = Omit<MethodInput<M>, 'actor' | 'now'>;
type Created = Extract<MethodReply<'createLink'>, { status: 'created' }>;

export type CreateLinkReply = Exclude<MethodReply<'createLink'>, Created> | (Omit<Created, 'code'> & { url: string });

export type OverviewPort = {
  readonly [M in Read | Write]: (input: Ask<M>) => Promise<MethodReply<M>>;
} & {
  readonly createLink: (input: Ask<'createLink'>) => Promise<CreateLinkReply>;
};

type Found<M extends Read, S extends string> = Extract<MethodReply<M>, { status: S }>;

/** Everything the place shows, as the store's replies gave it. */
export interface OverviewData {
  study: Found<'readStudy', 'found'>['study'];
  current: Found<'readStudy', 'found'>['current'];
  inProgress: Pick<Found<'countInProgress', 'counted'>, 'open' | 'byRevision'>;
  /** The unfinished setting of each version with an interview in progress; absent when that version could not be read. */
  retention: Record<number, Protocol['unfinished']>;
  interviews: Found<'listInterviews', 'interviews'>['interviews'];
  links: Found<'listLinks', 'links'>['links'];
  /** Whoever saved the current version. */
  people: Found<'readStudy', 'found'>['people'];
  /** When this was read: a link's expiry is told against it. */
  readAt: number;
}

export type OverviewRead =
  | { status: 'read'; data: OverviewData }
  | { status: Exclude<MethodReply<Read>['status'], 'found' | 'counted' | 'interviews' | 'links'> };

/**
 * Reads the study once: its state, counts, interviews and links together, then
 * the setting of each older version still in progress. The first of the four
 * replies that is not an answer is the reply; an older version that cannot be
 * read is left out of `retention`.
 */
export async function readOverview(port: OverviewPort, studyId: string): Promise<OverviewRead> {
  const [study, counted, interviews, links] = await Promise.all([
    port.readStudy({ studyId }),
    port.countInProgress({ studyId }),
    port.listInterviews({ studyId }),
    port.listLinks({ studyId }),
  ]);
  if (study.status !== 'found') return { status: study.status };
  if (counted.status !== 'counted') return { status: counted.status };
  if (interviews.status !== 'interviews') return { status: interviews.status };
  if (links.status !== 'links') return { status: links.status };

  const older = Object.keys(counted.byRevision).map(Number)
    .filter((revision) => counted.byRevision[revision] > 0 && revision !== study.current.revision);
  const revisions = await Promise.all(older.map((revision) => port.readRevision({ studyId, revision })));

  const retention: OverviewData['retention'] = { [study.current.revision]: study.current.protocol.unfinished };
  for (const reply of revisions) {
    if (reply.status === 'found') retention[reply.revision.revision] = reply.revision.protocol.unfinished;
  }
  return {
    status: 'read',
    data: {
      study: study.study,
      current: study.current,
      inProgress: { open: counted.open, byRevision: counted.byRevision },
      retention,
      interviews: interviews.interviews,
      links: links.links,
      people: study.people,
      readAt: Date.now(),
    },
  };
}
