import { serializedBytes, utf8Bytes } from '@/lib/byteSize';
import {
  buildStudyExportContext, buildStudyMetadataObject, createStudyExportZipStream,
  ExportSnapshotChangedError, ExportStorageUnavailableError, iterateStudyExportPages,
  projectExportInterview, renderAnalysisProtocolMarkdown, renderInterviewProtocolMarkdown,
  transcriptsV2Interview, verifyStudySnapshot,
  type FoundExportStudy, type StudyExportManifest,
} from '@/lib/export/v6';
import { isLiveInterviewConfigured } from '@/lib/protocol/slices';
import { ZipLimitError } from '@/lib/export/zipStream';
import { readStreamBytes } from '@/lib/requestBody';
import type { PersonActor } from '@/lib/researcherActor';
import type { ReadExportStudySectionCursor, WorkspaceMethods } from '@/lib/storage/methods';
import { STIMULUS_ID } from '@/lib/stimulus/bridge';
import { MAX_INTERVIEW_EXPORT_BYTES, MAX_RESULT_BYTES } from './limits';

type ExportPort = Pick<WorkspaceMethods, 'readExportStudy' | 'readExportInterviews'> &
  Partial<Pick<WorkspaceMethods, 'readStudyStimulus'>>;
export const ARTIFACTS = [
  'manifest',
  'protocol',
  'interview-protocol',
  'analysis-protocol',
  'codebook',
  'readings',
  'comparisons',
  'interview',
  'stimulus',
] as const;
export type ArtifactInput = {
  studyId: string;
  artifact: (typeof ARTIFACTS)[number];
  expectedSnapshot?: string;
  revision?: number;
  /** For readings or interview Markdown: the first interview strictly after this number (default 0). */
  cursor?: number;
  /** UTF-16 offset within one interview's Markdown or one stimulus's HTML. */
  offset?: number;
  /** Maximum Unicode code points in a Markdown or stimulus slice (Markdown default 16,384, max 32,768). */
  limit?: number;
  /** For artifact 'stimulus': id of an HTML stimulus referenced by at least one saved revision. */
  stimulusId?: string;
};

class ExportTooLargeError extends Error {}

// An RPC page may hold several complete interviews or one part of a single
// interview. Charge each part before either the Markdown reader or the ZIP
// writer merges it; a new interview gets a fresh budget.
function withBoundedInterviewParts(port: ExportPort): ExportPort {
  let interviewBytes = 0;
  return {
    readExportStudy: port.readExportStudy.bind(port),
    ...(port.readStudyStimulus ? { readStudyStimulus: port.readStudyStimulus.bind(port) } : {}),
    async readExportInterviews(input) {
      const page = await port.readExportInterviews(input);
      if (page.status === 'page') {
        for (const item of page.items) {
          interviewBytes = (input.partCursor ? interviewBytes : 0) + serializedBytes(item);
          if (interviewBytes > MAX_INTERVIEW_EXPORT_BYTES) throw new ExportTooLargeError();
        }
      }
      return page;
    },
  };
}

// The archive writer emits each ZIP header as one chunk, and manifest.json
// is its last member. Retain only that member and the directory that follows
// it. Read through EOF: an errored stream is never a completed manifest.
async function archiveManifest(port: ExportPort, actor: PersonActor, found: FoundExportStudy): Promise<StudyExportManifest> {
  const name = new TextEncoder().encode('manifest.json');
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let bufferedBytes = 0;
  let uncompressedBytes = 0;
  let position = 0, localOffset = -1, compressedBytes: number | undefined;
  const reader = createStudyExportZipStream({ port, actor, found }).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const view = new DataView(value.buffer, value.byteOffset, value.byteLength);
    const signature = value.length < 4 ? 0 : view.getUint32(0, true);
    const namedHeader = (fixed: number) => value.length === fixed + name.length && name.every((b, i) => value[fixed + i] === b);
    if (signature === 0x04034b50 && namedHeader(30)) {
      localOffset = position;
      compressedBytes = undefined;
      chunks.length = 0;
      bufferedBytes = 0;
    } else if (localOffset >= 0 && compressedBytes === undefined) {
      if (signature === 0x02014b50 && namedHeader(46) && view.getUint32(42, true) === localOffset) {
        compressedBytes = view.getUint32(20, true);
        uncompressedBytes = view.getUint32(24, true);
      } else {
        bufferedBytes += value.byteLength;
        if (bufferedBytes > MAX_RESULT_BYTES * 2) {
          const error = new ExportTooLargeError();
          await reader.cancel(error).catch(() => undefined);
          throw error;
        }
        chunks.push(value.slice());
      }
    }
    position += value.length;
  }
  if (compressedBytes === undefined) throw new ExportStorageUnavailableError();
  if (uncompressedBytes > MAX_RESULT_BYTES) throw new ExportTooLargeError();
  const data = new Blob(chunks).slice(0, compressedBytes);
  const bytes = await readStreamBytes(data.stream().pipeThrough(new DecompressionStream('deflate-raw')), MAX_RESULT_BYTES);
  if (bytes === null) throw new ExportTooLargeError();
  return JSON.parse(new TextDecoder().decode(bytes)) as StudyExportManifest;
}
const integer = (v: unknown, min: number) => typeof v === 'number' && Number.isSafeInteger(v) && v >= min;

// Leaves room for an export wrapper (status, snapshot, artifact) around a slice.
const SLICE_BUDGET = MAX_RESULT_BYTES - 1_024;
const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** One stimulus slice in UTF-16 offsets, bounded by JSON-serialized UTF-8 bytes and never splitting a surrogate pair. */
export async function readStimulusSlice(
  source: Pick<WorkspaceMethods, 'readStudyStimulus'>,
  actor: PersonActor,
  studyId: string,
  input: { stimulusId: string; offset?: number; limit?: number },
) {
  const offset = input.offset ?? 0;
  if (typeof studyId !== 'string' || !studyId || typeof input.stimulusId !== 'string' || !STIMULUS_ID.test(input.stimulusId) ||
    !integer(offset, 0) || (input.limit !== undefined && !integer(input.limit, 1))) return { status: 'invalid' } as const;
  const reply = await source.readStudyStimulus({ actor, studyId, stimulusId: input.stimulusId });
  if (reply.status !== 'found') return reply;

  const full = reply.html;
  const totalChars = full.length;
  let start = Math.min(offset, totalChars);
  if (start > 0 && start < totalChars && isHighSurrogate(full.charCodeAt(start - 1)) && isLowSurrogate(full.charCodeAt(start))) {
    start += 1;
  }
  let maxEnd = start;
  let points = 0;
  const maxUnits = Math.min(totalChars, start + SLICE_BUDGET);
  while (maxEnd < maxUnits && (input.limit === undefined || points < input.limit)) {
    maxEnd += full.codePointAt(maxEnd)! > 0xffff ? 2 : 1;
    points += 1;
  }

  const envelope = (html: string, nextOffset: number | null) => ({
    status: 'found' as const,
    stimulusId: reply.stimulusId,
    sha256: reply.sha256,
    byteLength: reply.byteLength,
    totalChars,
    offset: start,
    html,
    nextOffset,
  });
  const fits = (end: number) => {
    const wire = JSON.stringify(envelope(full.slice(start, end), end < totalChars ? end : null));
    return wire.length <= SLICE_BUDGET && utf8Bytes(wire) <= SLICE_BUDGET;
  };
  let lo = start, hi = maxEnd, best = start;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (fits(mid)) { best = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (best > start && best < totalChars && isHighSurrogate(full.charCodeAt(best - 1)) && isLowSurrogate(full.charCodeAt(best))) {
    best -= 1;
  }
  return envelope(full.slice(start, best), best < totalChars ? best : null);
}

async function readStimulusExport(port: ExportPort, actor: PersonActor, input: ArtifactInput) {
  const { studyId, stimulusId, expectedSnapshot } = input;
  const offset = input.offset ?? 0;
  if (typeof studyId !== 'string' || !studyId || typeof stimulusId !== 'string' || !STIMULUS_ID.test(stimulusId) ||
    !integer(offset, 0) || (input.limit !== undefined && !integer(input.limit, 1)) ||
    input.cursor || (offset > 0 && !expectedSnapshot)) return { status: 'invalid' } as const;
  if (!port.readStudyStimulus) return { status: 'unavailable' } as const;
  const readStimulus = port.readStudyStimulus.bind(port);

  try {
    let resolvedSnapshot = expectedSnapshot;
    if (!resolvedSnapshot) {
      // onlyRevisions returns revisions plus current without aggregating stimulus bodies.
      const initial = await port.readExportStudy({ actor, studyId, onlyRevisions: [1], v7: true, v8: true });
      if (initial.status !== 'found') return initial;
      resolvedSnapshot = initial.snapshot;
    }
    const snapshot = resolvedSnapshot;

    // Read revision pages directly (cursor set, so the client never aggregates
    // all pages or their stimulus HTML). Revisions come first on every page, so
    // once revisionAfter reaches MAX_SAFE_INTEGER every saved revision was read.
    let cursor: ReadExportStudySectionCursor = {
      revisionAfter: 0, crossCaseOffset: 0, decisionOffset: 0, memoOffset: 0, explorationOffset: 0, stimulusOffset: 0,
    };
    let referenced = false;
    let revisionsExhausted = false;
    for (let pageIndex = 0; pageIndex < 512; pageIndex++) {
      const page = await port.readExportStudy({
        actor, studyId, expectedSnapshot: snapshot, paged: true, cursor, v7: true, v8: true,
      });
      if (page.status !== 'found') return page;
      if (page.revisions.some((rev) => {
        const source = rev.protocol.stimulus?.source;
        return source?.kind === 'html' && source.stimulusId === stimulusId;
      })) {
        referenced = true;
        break;
      }
      const next = page.nextCursor;
      if (!next || next.revisionAfter === Number.MAX_SAFE_INTEGER) {
        revisionsExhausted = true;
        break;
      }
      cursor = next;
    }
    if (!referenced) return revisionsExhausted ? { status: 'not-found' } as const : { status: 'unavailable' } as const;

    const slice = await readStimulusSlice({ readStudyStimulus: readStimulus }, actor, studyId, {
      stimulusId, offset, ...(input.limit !== undefined ? { limit: input.limit } : {}),
    });
    if (slice.status !== 'found') return slice;
    const verified = await port.readExportStudy({
      actor, studyId, expectedSnapshot: snapshot, verifyOnly: true, v7: true, v8: true,
    });
    if (verified.status !== 'found') return verified;
    return {
      status: 'artifact' as const,
      snapshot,
      artifact: 'stimulus' as const,
      stimulusId: slice.stimulusId,
      sha256: slice.sha256,
      byteLength: slice.byteLength,
      totalChars: slice.totalChars,
      offset: slice.offset,
      html: slice.html,
      nextOffset: slice.nextOffset,
    };
  } catch (error) {
    return error instanceof ExportSnapshotChangedError ? { status: 'changed' } as const : { status: 'unavailable' } as const;
  }
}

export async function readStudyExport(source: ExportPort, actor: PersonActor, input: ArtifactInput) {
  if (input.artifact === 'stimulus') return readStimulusExport(source, actor, input);
  const { studyId, artifact, cursor = 0, offset = 0, limit = 16_384, expectedSnapshot } = input;
  if (!integer(cursor, 0) || !integer(offset, 0) || !integer(limit, 1) || limit > 32_768 ||
    (input.revision !== undefined && !integer(input.revision, 1)) ||
    ((cursor || offset) && !expectedSnapshot)) return { status: 'invalid' } as const;
  const port = withBoundedInterviewParts(source);
  const found = await port.readExportStudy({ actor, studyId, expectedSnapshot, v7: true, v8: true });
  if (found.status !== 'found') return found;
  const { snapshot } = found;
  const ctx = buildStudyExportContext(found);
  const metadata = () => buildStudyMetadataObject(ctx, new Date());
  const common = { status: 'artifact', snapshot } as const;
  try {
    if (artifact === 'manifest') return { ...common, artifact, manifest: await archiveManifest(port, actor, found) };
    if (artifact === 'protocol') {
      const version = ctx.revisionsByNumber.get(input.revision ?? found.study.revision);
      return version ? { ...common, artifact, version } : { status: 'not-found' } as const;
    }
    if (artifact === 'analysis-protocol' || artifact === 'interview-protocol') {
      const version = ctx.revisionsByNumber.get(input.revision ?? found.study.revision);
      if (!version) return { status: 'not-found' } as const;
      if (artifact === 'analysis-protocol') {
        const markdown = renderAnalysisProtocolMarkdown(version, ctx.peopleById);
        if (utf8Bytes(markdown) > SLICE_BUDGET) return { status: 'too-large' } as const;
        return { ...common, artifact, version: version.revision, markdown };
      }
      let liveCollectionUsed = found.study.collecting === 'open';
      if (!liveCollectionUsed && !isLiveInterviewConfigured(version.protocol) && found.interviewCount > 0) {
        for await (const page of iterateStudyExportPages(port, actor, studyId, snapshot, found.interviewCount)) {
          for (const item of page) {
            if (item.transcript.kind === 'turns' || item.transcript.kind === 'v5') {
              liveCollectionUsed = true;
            }
          }
        }
        await verifyStudySnapshot(port, actor, studyId, snapshot);
      }
      const markdown = renderInterviewProtocolMarkdown(version, ctx.peopleById, { liveCollectionUsed });
      if (utf8Bytes(markdown) > SLICE_BUDGET) return { status: 'too-large' } as const;
      return { ...common, artifact, version: version.revision, markdown };
    }
    if (artifact === 'codebook') return { ...common, artifact, codes: ctx.codesInOrder };
    if (artifact === 'comparisons') return { ...common, artifact, comparisons: metadata().comparisons };
    if (artifact !== 'interview' && artifact !== 'readings') return { status: 'invalid' } as const;

    const request = { actor, studyId, cursor: cursor || null, maximum: 1, expectedSnapshot: snapshot, paged: true, v7: true, v8: true };
    const first = await port.readExportInterviews(request);
    if (first.status !== 'page') return first;
    if (!first.items.length) return { ...common, artifact, nextCursor: null };
    // Reuse the exporter's split-interview reassembly, scoped to this one
    // interview. A number cursor advances only after its last part arrives.
    let nextCursor = first.nextCursor;
    const single: ExportPort['readExportInterviews'] = async ({ partCursor }) => {
      const page = partCursor ? await port.readExportInterviews({ ...request, partCursor }) : first;
      if (page.status !== 'page') return page;
      nextCursor = page.nextCursor;
      return { ...page, nextCursor: null };
    };
    for await (const [item] of iterateStudyExportPages({ readExportInterviews: single }, actor, studyId, snapshot, 1, 1)) {
      if (item.interview.number <= cursor) throw new ExportStorageUnavailableError();
      const projected = projectExportInterview(ctx, item);
      await verifyStudySnapshot(port, actor, studyId, snapshot);
      const number = item.interview.number;
      if (artifact === 'readings') return { ...common, artifact, number, readings: projected.readings, nextCursor };
      const markdown = transcriptsV2Interview(projected);
      if (offset > 0 && (markdown.codePointAt(offset - 1) ?? 0) > 0xffff) return { status: 'invalid' } as const;
      let end = offset;
      for (let count = 0; count < limit && end < markdown.length; count++) {
        end += markdown.codePointAt(end)! > 0xffff ? 2 : 1;
      }
      return { ...common, artifact, number, markdown: markdown.slice(offset, end),
        nextOffset: end < markdown.length ? end : null, nextCursor };
    }
    return { status: 'unavailable' } as const;
  } catch (error) {
    if (error instanceof ExportTooLargeError || error instanceof ZipLimitError) return { status: 'too-large' } as const;
    return error instanceof ExportSnapshotChangedError ? { status: 'changed' } as const : { status: 'unavailable' } as const;
  }
}
