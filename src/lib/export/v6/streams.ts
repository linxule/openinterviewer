// Streaming Export v2 archives and open-format files over 6.0 snapshot reads.
// Every page read and finalization step verifies the study's snapshot digest:
// if a study or project mutates mid-export, the stream aborts before writing
// its completion marker, manifest, or ZIP central directory.

import { createHash } from 'node:crypto';
import type { Actor } from '@/lib/people/types';
import type { ExportItem, ExportItemPartCursor, ProjectView, WorkspaceMethods } from '@/lib/storage/methods';
import { ExportSnapshotChangedError, ExportStorageUnavailableError } from './http';
export { ExportSnapshotChangedError, ExportStorageUnavailableError };
import { createZipStream, type ZipStream, type ZipStreamLimits } from '../zipStream';
import { escapeMarkdownInline } from '../transcriptsMarkdown';
import { isLiveInterviewConfigured } from '@/lib/protocol/slices';
import {
  analysisProtocolEntryName,
  buildCodesV2Csv,
  buildExportV2Readme,
  buildStudyExportContext,
  buildStudyMetadataObject,
  consentEntryName,
  createCodeUsageAccumulator,
  EXPORT_MANIFEST_V2_SCHEMA,
  EXPORT_V2_SCHEMA,
  instructionsEntryName,
  interviewMemosV2CsvRows,
  interviewProtocolEntryName,
  interviewsV2CsvHeader,
  interviewsV2CsvRow,
  memosV2CsvHeader,
  passagesV2CsvHeader,
  passagesV2CsvRows,
  projectExportInterview,
  projectTranscriptsV2CompleteMarker,
  readingsV2CsvHeader,
  readingsV2CsvRows,
  recordCodeUsage,
  renderAnalysisProtocolMarkdown,
  renderConsentPageMarkdown,
  renderInstructionsMarkdown,
  renderInterviewProtocolMarkdown,
  slugifyExportName,
  stimulusEntryName,
  studyMemosV2CsvRows,
  transcriptsV2Footer,
  transcriptsV2Header,
  transcriptsV2Interview,
  turnsV2CsvHeader,
  turnsV2CsvRows,
  type ExportManifestFile,
  type FoundExportStudy,
  type ProjectedExportInterview,
  type ProjectExportManifest,
  type StudyExportContext,
  type StudyExportManifest,
} from './formats';

export const EXPORT_V6_DEFAULT_PAGE_SIZE = 100;

export type ExportV6Port = Pick<
  WorkspaceMethods,
  'readExportStudy' | 'readExportInterviews' | 'listProjects' | 'listStudies'
>;

export type SingleStudyFormat =
  | 'transcripts'
  | 'json'
  | 'jsonl'
  | 'interviews-csv'
  | 'turns-csv'
  | 'readings-csv'
  | 'passages-csv'
  | 'codes-csv'
  | 'memos-csv';

export type ProtocolStudyFormat = 'interview-protocol' | 'analysis-protocol';

function partCursorAdvances(prev: ExportItemPartCursor, next: ExportItemPartCursor): boolean {
  if (next.interviewNumber !== prev.interviewNumber) return false;
  const a = [prev.turnOffset, prev.readingOffset, prev.passageOffset, prev.decisionOffset, prev.memoOffset];
  const b = [next.turnOffset, next.readingOffset, next.passageOffset, next.decisionOffset, next.memoOffset];
  for (let i = 0; i < a.length; i += 1) {
    if (b[i] > a[i]) return true;
    if (b[i] < a[i]) return false;
  }
  return false;
}

function mergeExportItemPart(target: ExportItem, part: ExportItem): void {
  if (target.transcript.kind === 'turns' && part.transcript.kind === 'turns') {
    target.transcript = {
      ...target.transcript,
      turns: [...target.transcript.turns, ...part.transcript.turns],
    };
  } else if (target.transcript.kind === 'imported' && part.transcript.kind === 'imported') {
    target.transcript = {
      ...target.transcript,
      turns: [...target.transcript.turns, ...part.transcript.turns],
    };
  }
  if (part.stimulusEvents && part.stimulusEvents.length > 0) {
    target.stimulusEvents = [...(target.stimulusEvents ?? []), ...part.stimulusEvents];
  }
  target.readings.push(...part.readings);
  target.passages.push(...part.passages);
  target.decisions.push(...part.decisions);
  target.memos.push(...part.memos);
}

/**
 * Walks every interview of `studyId` in ascending `number` order against
 * `snapshot`, throwing `ExportSnapshotChangedError` if the study changed or
 * disappeared and `ExportStorageUnavailableError` on storage failure.
 */
export async function* iterateStudyExportPages(
  port: Pick<WorkspaceMethods, 'readExportInterviews'>,
  actor: Actor,
  studyId: string,
  snapshot: string,
  expectedCount: number,
  pageSize = EXPORT_V6_DEFAULT_PAGE_SIZE,
): AsyncGenerator<ExportItem[]> {
  let cursor: number | null = null;
  let partCursor: ExportItemPartCursor | undefined;
  let pendingItem: ExportItem | null = null;
  let partCount = 0;
  let emitted = 0;
  let lastNumber = 0;
  const maxOuterPages = expectedCount + 2;
  let outerPages = 0;

  while (outerPages < maxOuterPages) {
    if (partCursor === undefined) {
      outerPages += 1;
    }
    const reply = await port.readExportInterviews({
      actor,
      studyId,
      cursor,
      maximum: pageSize,
      expectedSnapshot: snapshot,
      paged: true,
      v7: true,
      v8: true,
      ...(partCursor ? { partCursor } : {}),
    });
    if (reply.status === 'changed' || reply.status === 'not-found' || reply.status === 'forbidden') {
      throw new ExportSnapshotChangedError();
    }
    if (reply.status !== 'page') {
      throw new ExportStorageUnavailableError();
    }

    if (pendingItem !== null) {
      if (
        reply.items.length !== 1
        || reply.items[0].interview.id !== pendingItem.interview.id
        || reply.items[0].interview.number !== pendingItem.interview.number
      ) {
        throw new ExportStorageUnavailableError();
      }
      mergeExportItemPart(pendingItem, reply.items[0]);
      if (reply.nextPartCursor !== undefined) {
        partCount += 1;
        if (partCount > 256 || !partCursor || !partCursorAdvances(partCursor, reply.nextPartCursor)) {
          throw new ExportStorageUnavailableError();
        }
        partCursor = reply.nextPartCursor;
        continue;
      }
      const completed = pendingItem;
      pendingItem = null;
      partCursor = undefined;
      partCount = 0;
      lastNumber = completed.interview.number;
      emitted += 1;
      if (emitted > expectedCount) {
        throw new ExportSnapshotChangedError();
      }
      yield [completed];
      if (reply.nextCursor === null) {
        if (emitted !== expectedCount) throw new ExportSnapshotChangedError();
        return;
      }
      if (reply.nextCursor !== lastNumber) {
        throw new ExportStorageUnavailableError();
      }
      cursor = reply.nextCursor;
      continue;
    }

    if (reply.nextPartCursor !== undefined) {
      if (
        reply.items.length !== 1
        || reply.items[0].interview.studyId !== studyId
        || reply.items[0].interview.number <= lastNumber
        || reply.nextPartCursor.interviewNumber !== reply.items[0].interview.number
      ) {
        throw new ExportStorageUnavailableError();
      }
      const firstPart = reply.items[0];
      pendingItem = {
        ...firstPart,
        transcript: firstPart.transcript.kind === 'turns'
          ? { ...firstPart.transcript, turns: [...firstPart.transcript.turns] }
          : firstPart.transcript.kind === 'imported'
            ? { ...firstPart.transcript, turns: [...firstPart.transcript.turns] }
            : firstPart.transcript,
        ...(firstPart.stimulusEvents ? { stimulusEvents: [...firstPart.stimulusEvents] } : {}),
        readings: [...firstPart.readings],
        passages: [...firstPart.passages],
        decisions: [...firstPart.decisions],
        memos: [...firstPart.memos],
      };
      partCursor = reply.nextPartCursor;
      partCount = 1;
      continue;
    }

    for (const item of reply.items) {
      if (item.interview.studyId !== studyId || item.interview.number <= lastNumber) {
        throw new ExportStorageUnavailableError();
      }
      lastNumber = item.interview.number;
    }
    emitted += reply.items.length;
    if (emitted > expectedCount) {
      throw new ExportSnapshotChangedError();
    }
    if (reply.items.length > 0) {
      yield reply.items;
    }
    if (reply.nextCursor === null) {
      if (emitted !== expectedCount) throw new ExportSnapshotChangedError();
      return;
    }
    if (reply.items.length === 0 || reply.nextCursor !== lastNumber) {
      throw new ExportStorageUnavailableError();
    }
    cursor = reply.nextCursor;
  }
  throw new ExportStorageUnavailableError();
}

export async function verifyStudySnapshot(
  port: Pick<WorkspaceMethods, 'readExportStudy'>,
  actor: Actor,
  studyId: string,
  snapshot: string,
): Promise<void> {
  const reply = await port.readExportStudy({ actor, studyId, expectedSnapshot: snapshot, verifyOnly: true, v7: true, v8: true });
  if (reply.status === 'changed' || reply.status === 'not-found' || reply.status === 'forbidden') {
    throw new ExportSnapshotChangedError();
  }
  if (reply.status !== 'found') {
    throw new ExportStorageUnavailableError();
  }
}

async function addHashedFile(
  zip: ZipStream,
  manifestFiles: ExportManifestFile[],
  name: string,
  source: string | Iterable<string> | AsyncIterable<string>,
): Promise<void> {
  const hash = createHash('sha256');
  const encoder = new TextEncoder();
  let bytes = 0;

  async function* tracked(): AsyncGenerator<string> {
    if (typeof source === 'string') {
      const encoded = encoder.encode(source);
      bytes += encoded.byteLength;
      hash.update(encoded);
      yield source;
      return;
    }
    for await (const chunk of source) {
      if (chunk.length === 0) continue;
      const encoded = encoder.encode(chunk);
      bytes += encoded.byteLength;
      hash.update(encoded);
      yield chunk;
    }
  }

  await zip.addFile(name, tracked());
  manifestFiles.push({ name, bytes, sha256: hash.digest('hex') });
}

interface StudyArchiveSummary {
  counts: StudyExportManifest['counts'];
}

async function writeStudyEntries(
  zip: ZipStream,
  manifestFiles: ExportManifestFile[],
  prefix: string,
  ctx: StudyExportContext,
  pages: () => AsyncIterable<ExportItem[]>,
  exportedAt: Date,
): Promise<StudyArchiveSummary> {
  const { study } = ctx;
  const studyId = study.study.id;

  const stimuli = study.stimuli ?? [];
  if (prefix) await zip.addDirectory(prefix);
  await zip.addDirectory(`${prefix}consent/`);
  await zip.addDirectory(`${prefix}interview-protocol/`);
  await zip.addDirectory(`${prefix}analysis-protocol/`);
  await zip.addDirectory(`${prefix}instructions/`);
  if (stimuli.length > 0) {
    await zip.addDirectory(`${prefix}stimulus/`);
  }

  await addHashedFile(zip, manifestFiles, `${prefix}README.md`, buildExportV2Readme(ctx));
  await addHashedFile(
    zip,
    manifestFiles,
    `${prefix}study.json`,
    `${JSON.stringify(buildStudyMetadataObject(ctx, exportedAt), null, 2)}\n`,
  );

  for (const rev of study.revisions) {
    for (const language of rev.protocol.languages) {
      await addHashedFile(
        zip,
        manifestFiles,
        `${prefix}${consentEntryName(rev.revision, language)}`,
        renderConsentPageMarkdown(rev, language, ctx.peopleById),
      );
    }
    await addHashedFile(
      zip,
      manifestFiles,
      `${prefix}${instructionsEntryName(rev.revision)}`,
      renderInstructionsMarkdown(rev, ctx.peopleById),
    );
  }

  for (const stim of stimuli) {
    await addHashedFile(
      zip,
      manifestFiles,
      `${prefix}${stimulusEntryName(stim.id)}`,
      stim.html,
    );
  }

  const codeUsage = createCodeUsageAccumulator();
  let turnCount = 0;
  let readingCount = 0;
  let passageCount = 0;
  let interviewMemoCount = 0;
  let liveInterviewCount = 0;
  const interviewNumbers: number[] = [];

  // Pass 1: transcripts.md + accumulate exact counts and code usage.
  async function* transcriptChunks(): AsyncGenerator<string> {
    yield transcriptsV2Header(ctx, exportedAt);
    let count = 0;
    for await (const page of pages()) {
      for (const item of page) {
        if (item.transcript.kind === 'turns' || item.transcript.kind === 'v5') {
          liveInterviewCount += 1;
        }
        const projected = projectExportInterview(ctx, item);
        interviewNumbers.push(projected.interview.number);
        count += 1;
        turnCount += projected.turns.length;
        readingCount += projected.readings.length;
        passageCount += projected.passages.length;
        interviewMemoCount += projected.memos.length;
        recordCodeUsage(codeUsage, projected);
        yield transcriptsV2Interview(projected);
      }
    }
    if (count !== study.interviewCount) throw new ExportSnapshotChangedError();
    yield transcriptsV2Footer(studyId, count);
  }
  await addHashedFile(zip, manifestFiles, `${prefix}transcripts.md`, transcriptChunks());

  const liveCollectionUsed = study.study.collecting === 'open' || liveInterviewCount > 0;
  for (const rev of study.revisions) {
    await addHashedFile(
      zip,
      manifestFiles,
      `${prefix}${interviewProtocolEntryName(rev.revision)}`,
      renderInterviewProtocolMarkdown(rev, ctx.peopleById, { liveCollectionUsed }),
    );
    await addHashedFile(
      zip,
      manifestFiles,
      `${prefix}${analysisProtocolEntryName(rev.revision)}`,
      renderAnalysisProtocolMarkdown(rev, ctx.peopleById),
    );
  }

  async function* replayProjected(
    header: string,
    render: (projected: ProjectedExportInterview) => string,
  ): AsyncGenerator<string> {
    if (header) yield header;
    let index = 0;
    for await (const page of pages()) {
      for (const item of page) {
        if (item.interview.number !== interviewNumbers[index]) {
          throw new ExportSnapshotChangedError();
        }
        index += 1;
        const line = render(projectExportInterview(ctx, item));
        if (line) yield line;
      }
    }
    if (index !== interviewNumbers.length) throw new ExportSnapshotChangedError();
  }

  await addHashedFile(
    zip,
    manifestFiles,
    `${prefix}interviews.jsonl`,
    replayProjected('', (projected) => `${JSON.stringify(projected)}\n`),
  );
  await addHashedFile(
    zip,
    manifestFiles,
    `${prefix}interviews.csv`,
    replayProjected(interviewsV2CsvHeader(), interviewsV2CsvRow),
  );
  await addHashedFile(
    zip,
    manifestFiles,
    `${prefix}turns.csv`,
    replayProjected(turnsV2CsvHeader(), turnsV2CsvRows),
  );
  await addHashedFile(
    zip,
    manifestFiles,
    `${prefix}readings.csv`,
    replayProjected(readingsV2CsvHeader(), readingsV2CsvRows),
  );
  await addHashedFile(
    zip,
    manifestFiles,
    `${prefix}passages.csv`,
    replayProjected(passagesV2CsvHeader(), passagesV2CsvRows),
  );
  await addHashedFile(
    zip,
    manifestFiles,
    `${prefix}codes.csv`,
    buildCodesV2Csv(ctx, codeUsage),
  );
  await addHashedFile(
    zip,
    manifestFiles,
    `${prefix}memos.csv`,
    replayProjected(memosV2CsvHeader() + studyMemosV2CsvRows(ctx), interviewMemosV2CsvRows),
  );

  return {
    counts: {
      versions: study.revisions.length,
      interviews: study.interviewCount,
      turns: turnCount,
      readings: readingCount,
      passages: passageCount,
      codes: ctx.codesInOrder.length + codeUsage.byProposed.size,
      memos: study.memos.length + interviewMemoCount,
      comparisons: study.crossCase.length,
    },
  };
}

export interface StudyExportZipOptions {
  port: Pick<WorkspaceMethods, 'readExportStudy' | 'readExportInterviews'>;
  actor: Actor;
  found: FoundExportStudy;
  pageSize?: number;
  modifiedAt?: Date;
  limits?: Partial<ZipStreamLimits>;
  onError?: (error: unknown) => void;
}

export function createStudyExportZipStream(options: StudyExportZipOptions): ReadableStream<Uint8Array> {
  const exportedAt = options.modifiedAt ?? new Date();
  const zip = createZipStream({ modifiedAt: exportedAt, limits: options.limits });
  const ctx = buildStudyExportContext(options.found);
  const { studyId } = { studyId: options.found.study.id };
  const currentRev = ctx.revisionsByNumber.get(options.found.study.revision) ?? options.found.revisions.at(-1);
  const studyName = currentRev?.protocol.name ?? studyId;

  const run = async () => {
    const manifestFiles: ExportManifestFile[] = [];
    const pages = () =>
      iterateStudyExportPages(
        options.port,
        options.actor,
        studyId,
        options.found.snapshot,
        options.found.interviewCount,
        options.pageSize,
      );
    const summary = await writeStudyEntries(zip, manifestFiles, '', ctx, pages, exportedAt);
    await verifyStudySnapshot(options.port, options.actor, studyId, options.found.snapshot);

    const manifest: StudyExportManifest = {
      schema: EXPORT_MANIFEST_V2_SCHEMA,
      complete: true,
      scope: 'study',
      studyId,
      studyName,
      exportedAt: exportedAt.toISOString(),
      currentVersion: options.found.study.revision,
      counts: summary.counts,
      files: manifestFiles,
    };
    await zip.addFile('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);
    await zip.finish();
  };

  run().catch(async (error: unknown) => {
    try {
      options.onError?.(error);
    } catch {
      // Observer failures must not leave the ZIP open.
    }
    await zip.abort(error);
  });

  return zip.readable;
}

export interface StudySingleExportOptions {
  port: Pick<WorkspaceMethods, 'readExportStudy' | 'readExportInterviews'>;
  actor: Actor;
  found: FoundExportStudy;
  format: SingleStudyFormat | ProtocolStudyFormat;
  version?: number;
  pageSize?: number;
  exportedAt?: Date;
  onError?: (error: unknown) => void;
}

export function createStudySingleExportStream(options: StudySingleExportOptions): ReadableStream<Uint8Array> {
  const exportedAt = options.exportedAt ?? new Date();
  const ctx = buildStudyExportContext(options.found);
  const studyId = options.found.study.id;
  const encoder = new TextEncoder();
  const transform = new TransformStream<Uint8Array, Uint8Array>(
    undefined,
    undefined,
    new ByteLengthQueuingStrategy({ highWaterMark: 256 * 1024 }),
  );
  const writer = transform.writable.getWriter();
  const write = (text: string) => (text.length > 0 ? writer.write(encoder.encode(text)) : Promise.resolve());

  const pages = () =>
    iterateStudyExportPages(
      options.port,
      options.actor,
      studyId,
      options.found.snapshot,
      options.found.interviewCount,
      options.pageSize,
    );

  const run = async () => {
    const { format } = options;
    if (format === 'analysis-protocol' || format === 'interview-protocol') {
      const targetVersion = options.version ?? options.found.study.revision;
      const revision = ctx.revisionsByNumber.get(targetVersion);
      if (!revision) throw new ExportStorageUnavailableError();
      if (format === 'analysis-protocol') {
        await verifyStudySnapshot(options.port, options.actor, studyId, options.found.snapshot);
        await write(renderAnalysisProtocolMarkdown(revision, ctx.peopleById));
        await writer.close();
        return;
      }
      let liveCollectionUsed = options.found.study.collecting === 'open';
      if (!liveCollectionUsed && !isLiveInterviewConfigured(revision.protocol) && options.found.interviewCount > 0) {
        for await (const page of pages()) {
          for (const item of page) {
            if (item.transcript.kind === 'turns' || item.transcript.kind === 'v5') {
              liveCollectionUsed = true;
            }
          }
        }
      }
      await verifyStudySnapshot(options.port, options.actor, studyId, options.found.snapshot);
      await write(renderInterviewProtocolMarkdown(revision, ctx.peopleById, { liveCollectionUsed }));
      await writer.close();
      return;
    }

    if (format === 'codes-csv') {
      const usage = createCodeUsageAccumulator();
      for await (const page of pages()) {
        for (const item of page) {
          recordCodeUsage(usage, projectExportInterview(ctx, item));
        }
      }
      await verifyStudySnapshot(options.port, options.actor, studyId, options.found.snapshot);
      await write(buildCodesV2Csv(ctx, usage));
      await writer.close();
      return;
    }

    if (format === 'json') {
      const metadata = buildStudyMetadataObject(ctx, exportedAt);
      const head = JSON.stringify(metadata, null, 2).slice(0, -2);
      await write(`${head},\n  "interviews": [`);
      let index = 0;
      for await (const page of pages()) {
        for (const item of page) {
          const prefix = index === 0 ? '\n    ' : ',\n    ';
          index += 1;
          await write(`${prefix}${JSON.stringify(projectExportInterview(ctx, item))}`);
        }
      }
      await verifyStudySnapshot(options.port, options.actor, studyId, options.found.snapshot);
      const closing = index > 0 ? '\n  ]' : ']';
      await write(
        `${closing},\n  "complete": ${JSON.stringify({ schema: EXPORT_V2_SCHEMA, studyId, interviews: index })}\n}\n`,
      );
      await writer.close();
      return;
    }

    if (format === 'transcripts') await write(transcriptsV2Header(ctx, exportedAt));
    else if (format === 'interviews-csv') await write(interviewsV2CsvHeader());
    else if (format === 'turns-csv') await write(turnsV2CsvHeader());
    else if (format === 'readings-csv') await write(readingsV2CsvHeader());
    else if (format === 'passages-csv') await write(passagesV2CsvHeader());
    else if (format === 'memos-csv') await write(memosV2CsvHeader() + studyMemosV2CsvRows(ctx));

    let count = 0;
    for await (const page of pages()) {
      let chunk = '';
      for (const item of page) {
        count += 1;
        const projected = projectExportInterview(ctx, item);
        if (format === 'transcripts') chunk += transcriptsV2Interview(projected);
        else if (format === 'jsonl') chunk += `${JSON.stringify(projected)}\n`;
        else if (format === 'interviews-csv') chunk += interviewsV2CsvRow(projected);
        else if (format === 'turns-csv') chunk += turnsV2CsvRows(projected);
        else if (format === 'readings-csv') chunk += readingsV2CsvRows(projected);
        else if (format === 'passages-csv') chunk += passagesV2CsvRows(projected);
        else if (format === 'memos-csv') chunk += interviewMemosV2CsvRows(projected);
      }
      await write(chunk);
    }

    await verifyStudySnapshot(options.port, options.actor, studyId, options.found.snapshot);
    if (format === 'transcripts') {
      await write(transcriptsV2Footer(studyId, count));
    }
    await writer.close();
  };

  run().catch(async (error: unknown) => {
    try {
      options.onError?.(error);
    } catch {
      // Ignore observer errors during stream abort.
    }
    await writer.abort(error).catch(() => undefined);
  });

  return transform.readable;
}

// ---------- Project exports ("Download project") ----------

export interface PreparedProjectExport {
  project: ProjectView;
  studyIds: string[];
}

async function* projectStudies(
  { port, actor, prepared }: Pick<ProjectExportZipOptions, 'port' | 'actor' | 'prepared'>,
  snapshots: Map<string, string>,
) {
  for (const studyId of prepared.studyIds) {
    const found = await port.readExportStudy({ actor, studyId, v7: true, v8: true });
    if (found.status === 'changed' || found.status === 'not-found' || found.status === 'forbidden') throw new ExportSnapshotChangedError();
    if (found.status !== 'found') throw new ExportStorageUnavailableError();
    if (found.study.projectId !== prepared.project.id || found.study.id !== studyId) throw new ExportSnapshotChangedError();
    snapshots.set(studyId, found.snapshot);
    yield found;
  }
}

async function verifyProjectExportUnchanged(
  port: ExportV6Port,
  actor: Actor,
  prepared: PreparedProjectExport,
  snapshots: ReadonlyMap<string, string>,
): Promise<void> {
  for (const [studyId, snapshot] of snapshots) await verifyStudySnapshot(port, actor, studyId, snapshot);
  const [projectsReply, studiesReply] = await Promise.all([
    port.listProjects({ actor }),
    port.listStudies({ actor, projectId: prepared.project.id, now: Date.now() }),
  ]);
  if (projectsReply.status !== 'projects') throw new ExportStorageUnavailableError();
  const liveProject = projectsReply.projects.find((p) => p.id === prepared.project.id);
  if (!liveProject || !liveProject.role || liveProject.name !== prepared.project.name) {
    throw new ExportSnapshotChangedError();
  }
  if (studiesReply.status === 'not-found' || studiesReply.status === 'forbidden') {
    throw new ExportSnapshotChangedError();
  }
  if (studiesReply.status !== 'studies') throw new ExportStorageUnavailableError();
  const expectedIds = prepared.studyIds;
  if (
    studiesReply.studies.length !== expectedIds.length
    || studiesReply.studies.some((s, idx) => s.id !== expectedIds[idx])
  ) {
    throw new ExportSnapshotChangedError();
  }
}

export interface ProjectExportZipOptions {
  port: ExportV6Port;
  actor: Actor;
  prepared: PreparedProjectExport;
  pageSize?: number;
  modifiedAt?: Date;
  limits?: Partial<ZipStreamLimits>;
  onError?: (error: unknown) => void;
}

export function createProjectExportZipStream(options: ProjectExportZipOptions): ReadableStream<Uint8Array> {
  const exportedAt = options.modifiedAt ?? new Date();
  const zip = createZipStream({ modifiedAt: exportedAt, limits: options.limits });

  const run = async () => {
    const manifestFiles: ExportManifestFile[] = [];
    const studyManifestEntries: ProjectExportManifest['studies'] = [];
    let totalInterviews = 0;

    const projectReadmeLines = [
      `# ${escapeMarkdownInline(options.prepared.project.name)} — project export (${EXPORT_V2_SCHEMA})`,
      '',
      `- Project ID: ${escapeMarkdownInline(options.prepared.project.id)}`,
      `- Exported: ${exportedAt.toISOString()}`,
      `- Studies: ${options.prepared.studyIds.length}`,
      '',
      'Each study folder holds its own open-format tables (`interviews.csv`, `turns.csv`, `readings.csv`, `passages.csv`, `codes.csv`, `memos.csv`), `interviews.jsonl`, `transcripts.md`, `consent/`, `interview-protocol/`, `analysis-protocol/`, `instructions/`, `study.json`, `README.md`, and `manifest.json`.',
      '`project-manifest.json` is written last after verifying that the project and every study snapshot remained unchanged.',
      '',
    ];
    await addHashedFile(zip, manifestFiles, 'README.md', `${projectReadmeLines.join('\n')}\n`);

    const snapshots = new Map<string, string>();
    for await (const found of projectStudies(options, snapshots)) {
      const index = studyManifestEntries.length;
      const ctx = buildStudyExportContext(found);
      const currentRev = ctx.revisionsByNumber.get(found.study.revision) ?? found.revisions.at(-1);
      const studyName = currentRev?.protocol.name ?? found.study.id;
      const slug = slugifyExportName(studyName, 'study', found.study.id);
      const dir = `${String(index + 1).padStart(2, '0')}-${slug}`;
      const prefix = `${dir}/`;

      const studyFiles: ExportManifestFile[] = [];
      const pages = () =>
        iterateStudyExportPages(
          options.port,
          options.actor,
          found.study.id,
          found.snapshot,
          found.interviewCount,
          options.pageSize,
        );
      const summary = await writeStudyEntries(zip, studyFiles, prefix, ctx, pages, exportedAt);
      await verifyStudySnapshot(options.port, options.actor, found.study.id, found.snapshot);

      const studyManifest: StudyExportManifest = {
        schema: EXPORT_MANIFEST_V2_SCHEMA,
        complete: true,
        scope: 'study',
        studyId: found.study.id,
        studyName,
        exportedAt: exportedAt.toISOString(),
        currentVersion: found.study.revision,
        counts: summary.counts,
        files: studyFiles.map((file) => ({
          ...file,
          name: file.name.slice(prefix.length),
        })),
      };
      await addHashedFile(zip, studyFiles, `${prefix}manifest.json`, `${JSON.stringify(studyManifest, null, 2)}\n`);
      manifestFiles.push(...studyFiles);
      totalInterviews += found.interviewCount;
      studyManifestEntries.push({
        studyId: found.study.id,
        studyName,
        directory: dir,
        interviews: found.interviewCount,
      });
    }

    await verifyProjectExportUnchanged(options.port, options.actor, options.prepared, snapshots);

    const projectManifest: ProjectExportManifest = {
      schema: EXPORT_MANIFEST_V2_SCHEMA,
      complete: true,
      scope: 'project',
      projectId: options.prepared.project.id,
      projectName: options.prepared.project.name,
      exportedAt: exportedAt.toISOString(),
      counts: {
        studies: options.prepared.studyIds.length,
        interviews: totalInterviews,
      },
      studies: studyManifestEntries,
      files: manifestFiles,
    };
    await zip.addFile('project-manifest.json', `${JSON.stringify(projectManifest, null, 2)}\n`);
    await zip.finish();
  };

  run().catch(async (error: unknown) => {
    try {
      options.onError?.(error);
    } catch {
      // Ignore observer error on abort.
    }
    await zip.abort(error);
  });

  return zip.readable;
}

export interface ProjectTranscriptsV2Options {
  port: ExportV6Port;
  actor: Actor;
  prepared: PreparedProjectExport;
  pageSize?: number;
  exportedAt?: Date;
  onError?: (error: unknown) => void;
}

export function createProjectTranscriptsV2Stream(options: ProjectTranscriptsV2Options): ReadableStream<Uint8Array> {
  const exportedAt = options.exportedAt ?? new Date();
  const encoder = new TextEncoder();
  const transform = new TransformStream<Uint8Array, Uint8Array>(
    undefined,
    undefined,
    new ByteLengthQueuingStrategy({ highWaterMark: 256 * 1024 }),
  );
  const writer = transform.writable.getWriter();
  const write = (text: string) => (text.length > 0 ? writer.write(encoder.encode(text)) : Promise.resolve());

  const run = async () => {
    const { project, studyIds } = options.prepared;
    await write(
      `# ${escapeMarkdownInline(project.name)} — project transcripts\n\n`
        + `- Project ID: ${escapeMarkdownInline(project.id)}\n`
        + `- Exported: ${exportedAt.toISOString()}\n`
        + `- Studies: ${studyIds.length}\n\n`
        + `<!-- openinterviewer-project-export-v2 studies: ${studyIds.length} -->\n\n`,
    );

    let totalInterviews = 0;
    const snapshots = new Map<string, string>();
    for await (const found of projectStudies(options, snapshots)) {
      const ctx = buildStudyExportContext(found);
      await write(
        `---\n\n<!-- openinterviewer-project-export-v2 study: ${found.study.id}; ${found.interviewCount} ${found.interviewCount === 1 ? 'interview' : 'interviews'} -->\n\n`,
      );
      await write(transcriptsV2Header(ctx, exportedAt));
      let count = 0;
      for await (const page of iterateStudyExportPages(
        options.port,
        options.actor,
        found.study.id,
        found.snapshot,
        found.interviewCount,
        options.pageSize,
      )) {
        let chunk = '';
        for (const item of page) {
          count += 1;
          chunk += transcriptsV2Interview(projectExportInterview(ctx, item));
        }
        await write(chunk);
      }
      await verifyStudySnapshot(options.port, options.actor, found.study.id, found.snapshot);
      await write(transcriptsV2Footer(found.study.id, count));
      await write('\n');
      totalInterviews += count;
    }

    await verifyProjectExportUnchanged(options.port, options.actor, options.prepared, snapshots);
    await write(`${projectTranscriptsV2CompleteMarker(project.id, studyIds.length, totalInterviews)}\n`);
    await writer.close();
  };

  run().catch(async (error: unknown) => {
    try {
      options.onError?.(error);
    } catch {
      // Ignore observer error on abort.
    }
    await writer.abort(error).catch(() => undefined);
  });

  return transform.readable;
}
