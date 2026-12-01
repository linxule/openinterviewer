// @vitest-environment node
import { expect, it } from 'vitest';
import { readStudyExport } from '@/lib/mcp/export';
import type { WorkspaceMethods } from '@/lib/storage/methods';
import { ADA, revisionBy } from '../fixtures/workerRuntime';

it('reassembles every RPC part before slicing Markdown and drops it all if the final fence changes', async () => {
  const studyId = 'field-study', snapshot = 'snapshot-a';
  const cursor = { interviewNumber: 8, turnOffset: 1, passageOffset: 0, readingOffset: 0, decisionOffset: 0, memoOffset: 0 };
  let changed = false;
  const port: Pick<WorkspaceMethods, 'readExportStudy' | 'readExportInterviews'> = {
    readExportStudy: async input => {
      expect(input.actor).toEqual(ADA);
      expect(input.expectedSnapshot).toBe(snapshot);
      if (input.verifyOnly && changed) return { status: 'changed' };
      return { status: 'found', snapshot, interviewCount: 3,
        study: {id: studyId, projectId: 'p', createdAt: 1, updatedAt: 2, collecting: 'open', revision: 1},
        revisions: [revisionBy(ADA, {studyId})], aggregate: null, crossCase: [], memos: [], decisions: [], explorations: [], people: [] };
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
