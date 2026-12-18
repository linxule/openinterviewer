import type { AnalysisPlacePort } from '@/components/studyAnalysis';
import type { ExplorationAnswer } from '@/lib/exploration/types';
import type { Person, ProjectRole } from '@/lib/people/types';
import { followupProtocol } from '@/lib/prompts/reading';
import type { Code, Protocol } from '@/lib/protocol/types';
import { effectivePassages, selectPinnedReading, type ModelPassage, type PersonPassage } from '@/lib/reading/passages';
import { targetKey, type Memo } from '@/lib/reading/types';
import type { SyntheticAnalysisDataset } from './fixtures';

export interface MemoryAnalysisController {
  port: AnalysisPlacePort;
  dataset: SyntheticAnalysisDataset;
  savedProtocols: Array<{ studyId: string; projectId?: string; protocol: Protocol }>;
}

export function createMemoryAnalysisPort(
  dataset: SyntheticAnalysisDataset,
  viewer: { person: Person; role: ProjectRole },
): MemoryAnalysisController {
  const canWrite = viewer.role === 'write' || viewer.role === 'owner';
  const savedProtocols: Array<{ studyId: string; projectId?: string; protocol: Protocol }> = [];
  const followupDraftReceipts = new Map<string, { fingerprint: string; reply: Awaited<ReturnType<AnalysisPlacePort['draftFollowup']>> }>();

  const port: AnalysisPlacePort = {
    async listInterviews({ studyId }) {
      if (studyId !== dataset.found.study.id) return { status: 'not-found' };
      return { status: 'interviews', interviews: dataset.interviews.map((i) => i.item) };
    },

    async readInterview({ studyId, number }) {
      if (studyId !== dataset.found.study.id) return { status: 'not-found' };
      const found = dataset.interviews.find((i) => i.item.number === number);
      if (!found) return { status: 'not-found' };
      const importedBy = found.transcript.kind === 'imported' ? found.transcript.importedBy : null;
      const people = importedBy ? dataset.people.filter((person) => person.id === importedBy) : [];
      return { status: 'found', interview: found.item, transcript: found.transcript, people };
    },

    async listReadings({ interviewId }) {
      const found = dataset.interviews.find((i) => i.item.id === interviewId);
      if (!found) return { status: 'not-found' };
      const passageIds = new Set(found.passages.map((p) => p.id));
      const decisions = dataset.decisions.filter(
        (d) => d.target.kind === 'passage' && passageIds.has(d.target.passageId),
      );
      return {
        status: 'readings',
        readings: found.readings,
        passages: found.passages,
        decisions,
        people: dataset.people,
      };
    },

    async listCrossCaseReadings({ studyId }) {
      if (studyId !== dataset.found.study.id) return { status: 'not-found' };
      const decisions = dataset.decisions.filter((d) => d.target.kind === 'pattern');
      return {
        status: 'cross-case-readings',
        readings: [...dataset.comparisons],
        runs: [...dataset.comparisonRuns],
        decisions,
        people: dataset.people,
      };
    },

    async requestCrossCase({ studyId, interviewIds, groups, readingModel, model }) {
      if (!canWrite) return { status: 'forbidden' };
      if (studyId !== dataset.found.study.id) return { status: 'not-found' };
      const selected = dataset.interviews.filter((i) => interviewIds.includes(i.item.id));
      let totalPassages = 0;
      const unread: string[] = [];
      for (const entry of selected) {
        const pinnedReading = selectPinnedReading(entry.readings, readingModel ?? null);
        const fromModels = entry.passages.filter((p): p is ModelPassage => p.source === 'reading');
        const pinned = fromModels.filter((p) => p.readingId === pinnedReading?.id);
        const manual = entry.passages.filter((p): p is PersonPassage => p.source === 'person');
        const held = effectivePassages(pinned, manual, dataset.decisions, fromModels).length;
        if (readingModel && !pinnedReading && held === 0) unread.push(entry.item.id);
        totalPassages += held;
      }
      if (unread.length > 0) return { status: 'unread-by-model', interviewIds: unread };
      if (totalPassages === 0) return { status: 'empty' };
      const runId = `run-cc-${dataset.comparisonRuns.length + 2}`;
      dataset.comparisonRuns.push({
        runId,
        specRevision: dataset.found.study.revision,
        state: 'pending',
        allocatedAt: Date.now(),
        ...(model ? { model } : {}),
        ...(readingModel ? { readingModel } : {}),
        ...(groups ? { groups: groups.map((group) => ({ id: group.id, label: group.label, originalCount: group.interviewIds.length })) } : {}),
      });
      return { status: 'accepted', runId };
    },

    async addCode({ studyId, label, definition }) {
      if (!canWrite) return { status: 'forbidden' };
      if (studyId !== dataset.found.study.id) return { status: 'not-found' };
      const codebook = dataset.found.current.protocol.reading.codebook;
      const existing = codebook.find((c) => c.label.toLowerCase() === label.trim().toLowerCase());
      if (existing) return { status: 'exists', code: existing, people: dataset.people };
      const code: Code = {
        id: `code-${codebook.length + 1}`,
        label: label.trim(),
        ...(definition?.trim() ? { definition: definition.trim() } : {}),
        addedBy: viewer.person.id,
      };
      codebook.push(code);
      dataset.found.study.revision += 1;
      return { status: 'added', code, revision: dataset.found.study.revision, people: dataset.people };
    },

    async setDecision({ target, change, expectedVersion }) {
      if (!canWrite) return { status: 'forbidden' };
      const key = targetKey(target);
      const current = dataset.decisions.find((d) => targetKey(d.target) === key);
      const currentVersion = current?.version ?? 0;
      if (expectedVersion !== currentVersion && current) {
        return { status: 'conflict', current, people: dataset.people };
      }
      const nextVersion = currentVersion + 1;
      const updated = {
        target,
        change,
        version: nextVersion,
        by: viewer.person.id,
        at: Date.now(),
      } as (typeof dataset.decisions)[number];
      dataset.decisions = [...dataset.decisions.filter((d) => targetKey(d.target) !== key), updated];
      return { status: 'saved', version: nextVersion };
    },

    async saveRevision(input) {
      if (!canWrite) return { status: 'forbidden' };
      savedProtocols.push({
        studyId: input.studyId,
        ...('projectId' in input ? { projectId: input.projectId } : {}),
        protocol: input.protocol,
      });
      return { status: 'saved', revision: input.expectedRevision + 1 };
    },

    async listMemos({ studyId, target, withPassages }) {
      if (studyId !== dataset.found.study.id) return { status: 'not-found' };
      if (withPassages && target.kind === 'interview') {
        const foundInt = dataset.interviews.find((i) => i.item.id === target.interviewId);
        const passageIds = new Set(foundInt?.passages.map((p) => p.id) ?? []);
        const memos = dataset.memos.filter(
          (m) =>
            targetKey(m.target) === targetKey(target)
            || (m.target.kind === 'passage' && passageIds.has(m.target.passageId)),
        );
        return { status: 'memos', memos, people: dataset.people };
      }
      const memos = dataset.memos.filter((m) => targetKey(m.target) === targetKey(target));
      return { status: 'memos', memos, people: dataset.people };
    },

    async addMemo({ studyId, target, text }) {
      if (!canWrite) return { status: 'forbidden' };
      const memo: Memo = {
        id: `memo-${dataset.memos.length + 1}`,
        studyId,
        target,
        by: viewer.person.id,
        at: Date.now(),
        editedAt: null,
        text,
      };
      dataset.memos.push(memo);
      return { status: 'added', memo };
    },

    async editMemo({ memoId, text, expectedAt }) {
      if (!canWrite) return { status: 'forbidden' };
      const found = dataset.memos.find((m) => m.id === memoId);
      if (!found) return { status: 'not-found' };
      if (found.by !== viewer.person.id) return { status: 'not-yours' };
      const currentAt = found.editedAt ?? found.at;
      if (currentAt !== expectedAt) return { status: 'conflict', current: found };
      found.text = text;
      found.editedAt = Date.now();
      return { status: 'saved', memo: { ...found } };
    },

    async deleteMemo({ memoId }) {
      if (!canWrite) return { status: 'forbidden' };
      const found = dataset.memos.find((m) => m.id === memoId);
      if (!found) return { status: 'not-found' };
      if (found.by !== viewer.person.id) return { status: 'not-yours' };
      dataset.memos = dataset.memos.filter((m) => m.id !== memoId);
      return { status: 'deleted' };
    },

    async draftFollowup({ studyId, crossCaseId, patternId, idempotencyKey }) {
      if (!canWrite) return { status: 'forbidden' };
      const view = dataset.comparisons.find((c) => c.reading.id === crossCaseId);
      const pattern = view?.reading.patterns.find((p) => p.id === patternId);
      if (!view || !pattern) return { status: 'not-found' };
      const pKey = targetKey({ kind: 'pattern', crossCaseId, patternId });
      const decision = dataset.decisions.find((d) => targetKey(d.target) === pKey);
      const effectiveIdea =
        decision?.target.kind === 'pattern' && decision.change?.kind === 'edit'
          ? decision.change.text
          : pattern.centralIdea;
      const fingerprint = JSON.stringify([studyId, crossCaseId, patternId, effectiveIdea]);
      const existing = followupDraftReceipts.get(idempotencyKey);
      if (existing) {
        return existing.fingerprint === fingerprint ? existing.reply : { status: 'key-reuse' };
      }
      const suggestion = {
        name: `Follow-up: ${pattern.heading.slice(0, 60)}`,
        researchQuestion: `Why do some students verify generated steps privately while others rely on peer group chats?`,
        coreQuestions: [
          'Walk me through the last assignment where you checked an AI answer before submitting.',
          'What makes a piece of coursework feel too personal to put into a tool?',
          'When you share an answer in a group chat, how do classmates react?',
        ],
      };
      const protocol = followupProtocol(dataset.found.current.protocol, studyId, suggestion);
      const reply = {
        status: 'generated' as const,
        protocol,
        suggestion,
        execution: {
          release: '6.0.0',
          model: dataset.found.current.protocol.models.crossCase.model,
          routedProvider: null,
        },
      };
      followupDraftReceipts.set(idempotencyKey, { fingerprint, reply });
      return reply;
    },

    async listQuestions({ studyId }) {
      if (studyId !== dataset.found.study.id) return { status: 'not-found' };
      return { status: 'answers', answers: [...dataset.answers] };
    },

    async askQuestion({ studyId, question, interviewIds, groups }) {
      if (!canWrite) return { status: 'forbidden' };
      const selected = interviewIds
        ? dataset.interviews.filter((i) => interviewIds.includes(i.item.id))
        : dataset.interviews;
      if (selected.length === 0) return { status: 'empty' };
      const answer: ExplorationAnswer = {
        id: `ask-${dataset.answers.length + 1}`,
        studyId,
        question,
        scope: {
          studyId,
          selection: {
            ...(interviewIds ? { interviewIds: [...interviewIds] } : {}),
            ...(groups ? { groups: groups.map((group) => ({ ...group, interviewIds: [...group.interviewIds] })) } : {}),
          },
          sources: selected.map((i) => ({
            interviewId: i.item.id,
            studyRevision: 3,
            contentHash: 'd'.repeat(64),
          })),
          totalSaved: dataset.interviews.length,
          selectedCount: selected.length,
          excludedCount: dataset.interviews.length - selected.length,
          unknownProfileCount: 0,
          pendingAnalysisCount: 0,
          sourceFingerprint: 'e'.repeat(64),
        },
        createdAt: Date.now(),
        updatedAt: Date.now(),
        status: 'complete',
        requestFingerprint: 'f'.repeat(64),
        execution: {
          provider: dataset.found.current.protocol.models.explore.provider,
          requestedModel: dataset.found.current.protocol.models.explore.model,
          model: dataset.found.current.protocol.models.explore.model,
        },
        result: {
          answer: 'Across the saved transcripts, verification habits split between private paper re-derivation and group-chat spot checks.',
          findings: [],
          limitations: [],
        },
      };
      dataset.answers.unshift(answer);
      return { status: 'answered', answer };
    },

    async saveQuestion({ studyId, answer }) {
      if (!canWrite) return { status: 'forbidden' };
      if (studyId !== dataset.found.study.id) return { status: 'not-found' };
      dataset.answers = [answer, ...dataset.answers.filter((a) => a.id !== answer.id)];
      return { status: 'saved', answer };
    },
  };

  return { port, dataset, savedProtocols };
}
