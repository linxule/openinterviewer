import { serializedBytes } from '@/lib/byteSize';
import {
  buildStudyExportContext, buildStudyMetadataObject, createStudyExportZipStream,
  ExportSnapshotChangedError, ExportStorageUnavailableError, iterateStudyExportPages,
  projectExportInterview, transcriptsV2Interview, verifyStudySnapshot,
  type FoundExportStudy, type StudyExportManifest,
} from '@/lib/export/v6';
import { ZipLimitError } from '@/lib/export/zipStream';
import { readStreamBytes } from '@/lib/requestBody';
import type { PersonActor } from '@/lib/researcherActor';
import type { WorkspaceMethods } from '@/lib/storage/methods';
import { MAX_INTERVIEW_EXPORT_BYTES, MAX_RESULT_BYTES } from './limits';

type ExportPort = Pick<WorkspaceMethods, 'readExportStudy' | 'readExportInterviews'>;
export type ArtifactInput = {
  studyId: string;
  artifact: 'manifest' | 'protocol' | 'codebook' | 'readings' | 'comparisons' | 'interview';
  expectedSnapshot?: string;
  revision?: number;
  /** For readings or interview Markdown: the first interview strictly after this number (default 0). */
  cursor?: number;
  /** UTF-16 offsets within one interview's Markdown. */
  offset?: number;
  /** Maximum Unicode code points in a Markdown slice (1–32,768). */
  limit?: number;
};

class ExportTooLargeError extends Error {}

// An RPC page may hold several complete interviews or one part of a single
// interview. Charge each part before either the Markdown reader or the ZIP
// writer merges it; a new interview gets a fresh budget.
function withBoundedInterviewParts(port: ExportPort): ExportPort {
  let interviewBytes = 0;
  return {
    readExportStudy: port.readExportStudy.bind(port),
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

export async function readStudyExport(source: ExportPort, actor: PersonActor, input: ArtifactInput) {
  const { studyId, artifact, cursor = 0, offset = 0, limit = 16_384, expectedSnapshot } = input;
  if (!integer(cursor, 0) || !integer(offset, 0) || !integer(limit, 1) || limit > 32_768 ||
    (input.revision !== undefined && !integer(input.revision, 1)) ||
    ((cursor || offset) && !expectedSnapshot)) return { status: 'invalid' } as const;
  const port = withBoundedInterviewParts(source);
  const found = await port.readExportStudy({ actor, studyId, expectedSnapshot, v7: true });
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
    if (artifact === 'codebook') return { ...common, artifact, codes: ctx.codesInOrder };
    if (artifact === 'comparisons') return { ...common, artifact, comparisons: metadata().comparisons };
    if (artifact !== 'interview' && artifact !== 'readings') return { status: 'invalid' } as const;

    const request = { actor, studyId, cursor: cursor || null, maximum: 1, expectedSnapshot: snapshot, paged: true, v7: true };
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
