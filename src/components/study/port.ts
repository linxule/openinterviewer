// What the Overview place needs from the study's store. Each call is one of
// the store's methods with its own input and closed reply; the page that
// renders the place supplies them over the researcher routes, which add who is
// asking and the time. The one difference from the store is a new link's
// address: the store replies with the link's code, and the route, which knows
// the installation's public origin, replies with the address built from it.
// The study itself is not read here: the shell reads it once and hands it on.

import type { MethodInput, MethodReply } from '@/lib/storage/methods';
import { collectPages } from '@/lib/storage/pages';

type CoreRead = 'countInProgress' | 'listInterviews' | 'listLinks';
type Read = CoreRead | 'listCrossCaseReadings';
type Write = 'setCollecting' | 'endInProgress' | 'revokeLink' | 'saveStudyFraming';

type Ask<M extends Read | Write | 'createLink'> = Omit<MethodInput<M>, 'actor' | 'now'>;
type Created = Extract<MethodReply<'createLink'>, { status: 'created' }>;

export type CreateLinkReply = Exclude<MethodReply<'createLink'>, Created> | (Omit<Created, 'code'> & { url: string });

export type OverviewPort = {
  readonly [M in Read | Write]: (input: Ask<M>) => Promise<MethodReply<M>>;
} & {
  readonly createLink: (input: Ask<'createLink'>) => Promise<CreateLinkReply>;
};

/** The study as the shell read it: its state, its current version and whoever saved that. */
export type StudyFound = Extract<MethodReply<'readStudy'>, { status: 'found' }>;

type Answer<M extends CoreRead, S extends string> = Extract<MethodReply<M>, { status: S }>;

/** What the place reads for itself, as the store's replies gave it. */
export interface OverviewData {
  inProgress: Pick<Answer<'countInProgress', 'counted'>, 'open' | 'byRevision'>;
  interviews: Answer<'listInterviews', 'interviews'>['interviews'];
  links: Answer<'listLinks', 'links'>['links'];
  /** When this was read: a link's expiry is told against it. */
  readAt: number;
}

export interface CrossCaseSummary {
  comparisons: number;
  running: number;
}

export type OverviewRead =
  | { status: 'read'; data: OverviewData }
  | { status: Exclude<MethodReply<CoreRead>['status'], 'counted' | 'interviews' | 'links'> };

/** Reads the counts, the interviews and the links together, following continuation cursors. */
export async function readOverview(port: OverviewPort, studyId: string): Promise<OverviewRead> {
  const [counted, interviews, links] = await Promise.all([
    port.countInProgress({ studyId }),
    collectPages(
      (cursor) => port.listInterviews({ studyId, ...(cursor ? { cursor } : {}) }),
      'interviews',
      (page) => page.interviews,
      (item) => item.id,
    ),
    collectPages(
      (cursor) => port.listLinks({ studyId, ...(cursor ? { cursor } : {}) }),
      'links',
      (page) => page.links,
      (link) => link.id,
    ),
  ]);
  if (counted.status !== 'counted') return { status: counted.status };
  if (interviews.status !== 'interviews') return { status: interviews.status };
  if (links.status !== 'links') return { status: links.status };
  return {
    status: 'read',
    data: {
      inProgress: { open: counted.open, byRevision: counted.byRevision },
      interviews: interviews.items,
      links: links.items,
      readAt: Date.now(),
    },
  };
}

/**
 * Reads cross-case comparison counts for the Overview living module summary.
 * Returns `null` when unavailable so core Overview data is never blocked.
 */
export async function readCrossCaseSummary(port: OverviewPort, studyId: string): Promise<CrossCaseSummary | null> {
  try {
    const reply = await port.listCrossCaseReadings({ studyId });
    if (reply.status !== 'cross-case-readings') return null;
    const running = (reply.runs ?? []).filter(
      (run) => run.state === 'pending' || run.state === 'claimed' || run.state === 'started',
    ).length;
    return { comparisons: reply.readings.length, running };
  } catch {
    return null;
  }
}
