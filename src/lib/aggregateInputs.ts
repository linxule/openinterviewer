// Bounded inputs for aggregate synthesis and follow-up generation: the
// current-revision analyzed interviews of one study, paged from the workspace
// store and refused, never truncated, past the count or byte ceiling.

import type { StoredInterview, StoredStudy } from '@/types';
import type { WorkspaceStorePort } from './storage/types';
import { serializedBytes } from './byteSize';

/** The most interviews one aggregate or follow-up request may read. */
export const MAX_AGGREGATE_INTERVIEWS = 1_000;
/**
 * Serialized (UTF-8 JSON) interview bytes one aggregate request may assemble
 * in a Worker. Larger inputs are refused with AGGREGATE_INPUT_TOO_LARGE, never
 * truncated. Sizing evidence (V8 heap proxy in Node, the real route path with
 * structured-clone pages and the real prompt builder): the live heap at the
 * provider call is 1.4-1.9x the input bytes (about 43 MiB for 23 MiB of short
 * ASCII turns). One 128 MB isolate serves concurrent requests on top of the
 * OpenNext baseline, so 16 MiB (about 30 MiB live, plus one transient 4 MiB
 * page, up to twice that as UTF-16 in RPC transit) keeps a single aggregate
 * request under a quarter of the isolate. A workerd measurement against a
 * deployed Worker remains a remote gate.
 */
export const MAX_AGGREGATE_INPUT_BYTES = 16 * 1024 * 1024;
export const AGGREGATE_INPUT_PAGE_BYTES = 4 * 1024 * 1024;
const AGGREGATE_INPUT_PAGE_SIZE = 100;

export type EligibleInputsPass = 'done' | 'stopped' | 'too-large' | 'unavailable';

/**
 * Pages the store's current-revision analyzed interviews for one study
 * (newest first), handing each page's eligible records to `visit`; `visit`
 * returns false to stop early. A record is eligible when it belongs to the
 * study, was saved at its current revision and has a synthesis. A study
 * holding more than MAX_AGGREGATE_INTERVIEWS interviews of any revision or
 * analysis state is `too-large`: its stored interview count (the store keeps
 * it equal to its interview rows) is checked before any page is read, and so
 * is the number of eligible records met while paging, which grows when
 * interviews are saved meanwhile.
 *
 * `purpose` names the paid route the inputs feed; the store fences each page
 * like that route (aggregate: open only; follow-up: open or draining), so a
 * maintenance transition after the route's readiness check still refuses
 * before the provider is paid. It defaults to the stricter aggregate.
 */
export async function forEachEligibleAggregateInput(
  store: WorkspaceStorePort,
  study: StoredStudy,
  visit: (interviews: StoredInterview[]) => boolean,
  purpose: 'aggregate' | 'follow-up' = 'aggregate',
): Promise<EligibleInputsPass> {
  if (study.interviewCount > MAX_AGGREGATE_INTERVIEWS) return 'too-large';
  let cursor: string | null = null;
  let seen = 0;
  // Every non-final page carries at least one row, which bounds the loop.
  for (let pages = 0; pages <= MAX_AGGREGATE_INTERVIEWS + 1; pages += 1) {
    const page = await store.readAggregateInputs({
      studyId: study.id,
      studyRevision: study.revision,
      cursor,
      pageSize: AGGREGATE_INPUT_PAGE_SIZE,
      maxPageBytes: AGGREGATE_INPUT_PAGE_BYTES,
      purpose,
    });
    if (page.status !== 'ok' || !Array.isArray(page.interviews)) return 'unavailable';
    if (page.totalEligible > MAX_AGGREGATE_INTERVIEWS) return 'too-large';
    seen += page.interviews.length;
    if (seen > MAX_AGGREGATE_INTERVIEWS) return 'too-large';
    const eligible = page.interviews.filter(
      interview => interview.studyId === study.id
        && interview.studyRevision === study.revision
        && Boolean(interview.synthesis),
    );
    if (!visit(eligible)) return 'stopped';
    if (page.nextCursor === null) return 'done';
    if (page.interviews.length === 0 || page.nextCursor === cursor) return 'unavailable';
    cursor = page.nextCursor;
  }
  return 'unavailable';
}

export type AggregateInputsResult =
  /** `bytes`: the UTF-8 length of `JSON.stringify(interviews)`, counted while paging. */
  | { status: 'ok'; interviews: StoredInterview[]; bytes: number }
  | { status: 'too-large' }
  | { status: 'input-too-large' }
  | { status: 'unavailable' };

/** Assembles every eligible aggregate input within MAX_AGGREGATE_INPUT_BYTES. */
export async function loadAggregateInputs(
  store: WorkspaceStorePort,
  study: StoredStudy,
): Promise<AggregateInputsResult> {
  const interviews: StoredInterview[] = [];
  let bytes = 0;
  const pass = await forEachEligibleAggregateInput(store, study, page => {
    for (const interview of page) {
      bytes += serializedBytes(interview);
      if (bytes > MAX_AGGREGATE_INPUT_BYTES) return false;
      interviews.push(interview);
    }
    return true;
  });
  if (pass === 'stopped') return { status: 'input-too-large' };
  // The array's brackets and separating commas.
  if (pass === 'done') return { status: 'ok', interviews, bytes: bytes + Math.max(interviews.length - 1, 0) + 2 };
  return { status: pass };
}

export function aggregateInputTooLargeBody(): Record<string, unknown> {
  return {
    error: 'The analyzed interviews in this study are too large for an interactive aggregate analysis.',
    code: 'AGGREGATE_INPUT_TOO_LARGE',
  };
}
