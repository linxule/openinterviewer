// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { utf8Bytes } from '@/lib/byteSize';
import type { FoundExportStudy } from '@/lib/export/v6';
import { readStimulusSlice, readStudyExport } from '@/lib/mcp/export';
import { MAX_RESULT_BYTES } from '@/lib/mcp/limits';
import type { WorkspaceMethods } from '@/lib/storage/methods';
import { STIMULUS_ID } from '@/lib/stimulus/bridge';
import { ADA, revisionBy } from '../fixtures/workerRuntime';

const studyId = 'field-study', snapshot = 'snapshot-a';
const found: FoundExportStudy = {
  status: 'found', snapshot, interviewCount: 1,
  study: { id: studyId, projectId: 'p', createdAt: 1, updatedAt: 2, collecting: 'open', revision: 1 },
  revisions: [revisionBy(ADA, { studyId })], aggregate: null, crossCase: [], memos: [], decisions: [], explorations: [], people: [],
};

it('reassembles every RPC part before slicing Markdown and drops it all if the final fence changes', async () => {
  const cursor = { interviewNumber: 8, turnOffset: 1, passageOffset: 0, readingOffset: 0, decisionOffset: 0, memoOffset: 0 };
  let changed = false;
  const port: Pick<WorkspaceMethods, 'readExportStudy' | 'readExportInterviews'> = {
    readExportStudy: async input => {
      expect(input.actor).toEqual(ADA);
      expect(input.expectedSnapshot).toBe(snapshot);
      if (input.verifyOnly && changed) return { status: 'changed' };
      return { ...found, interviewCount: 3 };
    },
    readExportInterviews: async input => {
      expect(input).toMatchObject({ actor: ADA, studyId, cursor: 4, expectedSnapshot: snapshot, paged: true, maximum: 1 });
      if (input.partCursor) expect(input.partCursor).toEqual(cursor);
      const n = input.partCursor ? 2 : 1;
      return { status: 'page', nextCursor: n === 2 ? 8 : null, ...(n === 1 ? {nextPartCursor: cursor} : {}),
        items: [{interview: {id:'i', studyId, number:8, completedAt:10, ended:{sessionDigest:'digest',how:'concluded',at:10}},
          transcript: {kind:'turns', revision:1, language:'en', turns:[
            {role:'participant', seq:n, at:n, messageId:'m' + n, text:n === 1 ? 'The first half. 🧪' : 'The second half.'},
          ]}, readings:[], decisions:[], passages:[], memos:[]}] };
    },
  };
  const input = { studyId, artifact: 'interview' as const, expectedSnapshot: snapshot, cursor: 4 };
  const reply = await readStudyExport(port, ADA, input);
  expect(reply).toMatchObject({ status: 'artifact', number: 8, markdown: expect.stringMatching(/The first half\.[\s\S]*The second half\./), nextCursor: 8, nextOffset: null });
  if (!('markdown' in reply) || !reply.markdown) throw new Error('Expected interview Markdown');
  const offset = reply.markdown.indexOf('🧪');
  expect(await readStudyExport(port, ADA, { ...input, offset, limit: 1 })).toMatchObject({ markdown: '🧪', nextOffset: offset + 2 });
  changed = true;
  expect(await readStudyExport(port, ADA, input)).toEqual({ status: 'changed' });
});

it.each(['interview', 'manifest'] as const)('stops reading RPC parts when one interview exceeds 16 MiB for %s', async artifact => {
  let pages = 0;
  const text = '猫'.repeat(2048);
  const port: Pick<WorkspaceMethods, 'readExportStudy' | 'readExportInterviews'> = {
    readExportStudy: async () => found,
    readExportInterviews: async ({ partCursor }) => {
      if (++pages > 3) return { status: 'unavailable' };
      const start = partCursor?.turnOffset ?? 0;
      const turns = Array.from({ length: 1024 }, (_, i) => ({
        role: 'participant' as const, seq: start + i + 1, at: 1, messageId: 'm' + (start + i), text,
      }));
      return {
        status: 'page', nextCursor: null,
        nextPartCursor: { interviewNumber: 1, turnOffset: start + turns.length, passageOffset: 0, readingOffset: 0, decisionOffset: 0, memoOffset: 0 },
        items: [{
          interview: { id: 'i', studyId, number: 1, completedAt: 10, ended: { sessionDigest: 'digest', how: 'concluded', at: 10 } },
          transcript: { kind: 'turns', revision: 1, language: 'en', turns }, readings: [], decisions: [], passages: [], memos: [],
        }],
      };
    },
  };
  expect(await readStudyExport(port, ADA, { studyId, artifact })).toEqual({ status: 'too-large' });
  expect(pages).toBe(3);
});

it('refuses a manifest whose compressed data fits but whose decompressed UTF-8 exceeds 256 KiB', async () => {
  const revision = found.revisions[0];
  let name = revision.protocol.name;
  const port: Pick<WorkspaceMethods, 'readExportStudy' | 'readExportInterviews'> = {
    readExportStudy: async () => ({ ...found, interviewCount: 0,
      revisions: [{ ...revision, protocol: { ...revision.protocol, name } }] }),
    readExportInterviews: async () => ({ status: 'page', items: [], nextCursor: null }),
  };
  const input = { studyId, artifact: 'manifest' } as const;
  expect(await readStudyExport(port, ADA, input)).toMatchObject({ status: 'artifact', manifest: { studyName: name, complete: true } });
  name = '猫'.repeat(90_000);
  expect((await readStudyExport(port, ADA, input)).status).toBe('too-large');
});


it('slices heavy UTF-8 and JSON-escaped HTML within MAX_RESULT_BYTES without splitting surrogates and reassembles exactly', async () => {
  const html = '<div>' + ('🧪猫"\\\n\u2028').repeat(50_000) + '</div>';
  const stimulusId = 'stim-escaped';
  const readStudyStimulus = vi.fn(async () => ({
    status: 'found' as const, stimulusId, html, sha256: 'a'.repeat(64),
    byteLength: utf8Bytes(html), createdAt: 1, createdBy: 'p1',
  }));
  const source = { readStudyStimulus };

  let offset = 0;
  let joined = '';
  let count = 0;
  for (;;) {
    const slice = await readStimulusSlice(source, ADA, studyId, { stimulusId, offset });
    if (slice.status !== 'found') throw new Error('Expected found slice');
    expect(utf8Bytes(JSON.stringify(slice))).toBeLessThanOrEqual(MAX_RESULT_BYTES);
    expect(Buffer.byteLength(JSON.stringify(slice))).toBeLessThanOrEqual(MAX_RESULT_BYTES);
    expect(slice.offset).toBe(offset);
    if (slice.html.length > 0) {
      expect(html.slice(slice.offset, slice.offset + slice.html.length)).toBe(slice.html);
    }
    joined += slice.html;
    count += 1;
    if (slice.nextOffset === null) break;
    expect(slice.nextOffset).toBeGreaterThan(offset);
    offset = slice.nextOffset;
  }
  expect(count).toBeGreaterThan(3);
  expect(joined).toBe(html);
  expect(STIMULUS_ID.test(stimulusId)).toBe(true);

  await expect(readStimulusSlice(source, ADA, studyId, { stimulusId: '../draft' })).resolves.toEqual({ status: 'invalid' });
  await expect(readStimulusSlice(source, ADA, studyId, { stimulusId, offset: -1 })).resolves.toEqual({ status: 'invalid' });
  await expect(readStimulusSlice(source, ADA, studyId, { stimulusId, limit: 0 })).resolves.toEqual({ status: 'invalid' });
  expect(readStudyStimulus).toHaveBeenCalledTimes(count);
});

it('exports a saved-revision-referenced stimulus with v8 and never exposes an uploaded but unreferenced draft stimulus', async () => {
  const stimulusId = 'stim-referenced-1';
  const html = '🧪' + '猫'.repeat(200_000) + '"\\end';
  const revision = revisionBy(ADA, { studyId });
  const referencing = {
    ...revision,
    protocol: {
      ...revision.protocol,
      stimulus: { title: 'Task', task: 'Try it', source: { kind: 'html' as const, stimulusId, sha256: 'b'.repeat(64) } },
    },
  };
  const calls: string[] = [];
  let snapshotDrift = false;
  const port: Pick<WorkspaceMethods, 'readExportStudy' | 'readExportInterviews' | 'readStudyStimulus'> = {
    readExportStudy: async input => {
      calls.push(`study:${input.onlyRevisions ? 'only' : input.verifyOnly ? 'verify' : 'cursor'}`);
      expect(input.v8).toBe(true);
      expect(input.v7).toBe(true);
      if (input.verifyOnly) return snapshotDrift ? { status: 'changed' } : { ...found, revisions: [], stimuli: [] };
      const cursor = input.cursor;
      return {
        ...found,
        revisions: cursor && cursor.revisionAfter > 0 ? [] : [referencing],
        // Raw export pages may carry other stimuli; export must slice only via readStudyStimulus.
        stimuli: [{ id: 'stim-other', sha256: 'c'.repeat(64), byteLength: 10, createdAt: 1, createdBy: 'p', html: 'other-secret' }],
      };
    },
    readExportInterviews: async input => {
      expect(input.v8).toBe(true);
      return { status: 'page', items: [], nextCursor: null };
    },
    readStudyStimulus: async input => {
      calls.push('read:' + input.stimulusId);
      expect(input).toEqual({ actor: ADA, studyId, stimulusId: input.stimulusId });
      return {
        status: 'found' as const, stimulusId: input.stimulusId, html, sha256: 'b'.repeat(64),
        byteLength: utf8Bytes(html), createdAt: 1, createdBy: 'p',
      };
    },
  };

  const first = await readStudyExport(port, ADA, { studyId, artifact: 'stimulus', stimulusId });
  expect(first).toMatchObject({ status: 'artifact', snapshot, artifact: 'stimulus', stimulusId, offset: 0 });
  if (!('html' in first) || first.html === undefined) throw new Error('Expected stimulus HTML');
  let reassembled = first.html;
  let offset = first.nextOffset;
  while (offset !== null) {
    const next = await readStudyExport(port, ADA, { studyId, artifact: 'stimulus', stimulusId, expectedSnapshot: snapshot, offset });
    if (!('html' in next) || next.html === undefined || next.status !== 'artifact') throw new Error('Expected continuation');
    expect(next.stimulusId).toBe(stimulusId);
    reassembled += next.html;
    offset = next.nextOffset;
  }
  expect(reassembled).toBe(html);
  expect(calls.some(c => c.startsWith('read:stim-other'))).toBe(false);
  expect(JSON.stringify(first)).not.toContain('other-secret');

  expect(await readStudyExport(port, ADA, { studyId, artifact: 'stimulus', stimulusId: 'stim-unreferenced' })).toEqual({ status: 'not-found' });
  expect(calls).not.toContain('read:stim-unreferenced');
  expect(await readStudyExport(port, ADA, { studyId, artifact: 'stimulus', stimulusId, offset: 2 })).toEqual({ status: 'invalid' });

  snapshotDrift = true;
  expect(await readStudyExport(port, ADA, { studyId, artifact: 'stimulus', stimulusId, expectedSnapshot: snapshot })).toEqual({ status: 'changed' });
});

it('renders standalone interview-protocol and analysis-protocol Markdown artifacts over MCP readStudyExport', async () => {
  const revision = revisionBy(ADA, { studyId });
  const port: Pick<WorkspaceMethods, 'readExportStudy' | 'readExportInterviews'> = {
    readExportStudy: async () => ({ ...found, interviewCount: 0, revisions: [revision] }),
    readExportInterviews: async () => ({ status: 'page', items: [], nextCursor: null }),
  };

  const iproto = await readStudyExport(port, ADA, { studyId, artifact: 'interview-protocol' });
  expect(iproto).toMatchObject({
    status: 'artifact',
    snapshot,
    artifact: 'interview-protocol',
    version: 1,
    markdown: expect.stringContaining('# Keeping up with work — interview protocol'),
  });

  const aproto = await readStudyExport(port, ADA, { studyId, artifact: 'analysis-protocol' });
  expect(aproto).toMatchObject({
    status: 'artifact',
    snapshot,
    artifact: 'analysis-protocol',
    version: 1,
    markdown: expect.stringContaining('# Keeping up with work — analysis protocol'),
  });
});
