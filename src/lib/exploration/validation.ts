// Portable closed validators shared by the routes and the Durable Object. No
// provider/runtime imports: a malformed artifact never authorizes a write.
import type { EvidenceRef } from '@/types';
import {
  EXPLORATION_STATUSES,
  MAX_EXPLORATION_QUESTION_CHARS,
  MAX_EXPLORATION_SELECTED_INTERVIEWS,
  type CompleteExplorationInput,
  type DatasetManifest,
  type DatasetSelection,
  type ExplorationAnswer,
  type ExplorationReservation,
  type ExplorationResponse,
  type FailExplorationInput,
  type RecordedExecution,
  type RecordedProfileFilter,
} from './types';
import { normalizeComparisonGroups, type ComparisonGroup } from '../reading/types';
import { validateProvenance } from '../synthesisProvenance';
import { serializedBytes } from '../byteSize';
import { HEX64 } from '../wire/types';

export const MAX_EXPLORATION_RESULT_BYTES = 128 * 1024;
export const MAX_EXPLORATION_ARTIFACT_BYTES = 192 * 1024;
export const MAX_DATASET_RETAINED_INTERVIEWS = 1_000;
export const MAX_DATASET_FILTERS = 20;
const SAFE_ID = /^[A-Za-z0-9_-]{1,120}$/;
const FAILURE_KIND = /^[a-z][a-z0-9-]{0,99}$/;
type RecordValue = Record<string, unknown>;

function record(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function closed(value: RecordValue, allowed: readonly string[]): boolean {
  return Object.keys(value).every(key => allowed.includes(key));
}

function text(value: unknown, maximum: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maximum;
}

function integer(value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

export function isExplorationId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID.test(value);
}

export function isExplorationDigest(value: unknown): value is string {
  return typeof value === 'string' && HEX64.test(value);
}

export function isExplorationQuestion(value: unknown): value is string {
  return text(value, MAX_EXPLORATION_QUESTION_CHARS);
}


function unique(values: readonly unknown[]): boolean {
  return new Set(values).size === values.length;
}

export function isRecordedProfileFilter(value: unknown): value is RecordedProfileFilter {
  if (!record(value) || !isExplorationId(value.fieldId)) return false;
  if (value.operator === 'equals') {
    return closed(value, ['fieldId', 'operator', 'value']) && text(value.value, 256);
  }
  if (value.operator === 'one-of') {
    return closed(value, ['fieldId', 'operator', 'values'])
      && Array.isArray(value.values) && value.values.length > 0 && value.values.length <= 20
      && value.values.every(item => text(item, 256)) && unique(value.values);
  }
  return value.operator === 'number-between'
    && closed(value, ['fieldId', 'operator', 'minimum', 'maximum'])
    && typeof value.minimum === 'number' && Number.isFinite(value.minimum)
    && typeof value.maximum === 'number' && Number.isFinite(value.maximum)
    && value.minimum <= value.maximum;
}

/**
 * Comparison groups as an answer stores them: already in the form
 * `normalizeComparisonGroups` gives, dividing exactly the chosen interviews
 * when the selection names them.
 */
function isSelectionGroups(value: unknown, interviewIds: string[] | undefined): value is ComparisonGroup[] {
  const groups = normalizeComparisonGroups(value, interviewIds);
  return groups !== null && (value as unknown[]).every((entry, index) => record(entry)
    && closed(entry, ['id', 'label', 'interviewIds'])
    && entry.id === groups[index].id && entry.label === groups[index].label
    && groups[index].interviewIds.every(isExplorationId));
}

export function isDatasetSelection(value: unknown): value is DatasetSelection {
  if (!record(value) || !closed(value, ['interviewIds', 'revisions', 'filters', 'groups'])) return false;
  if (value.interviewIds !== undefined && (!Array.isArray(value.interviewIds)
    || value.interviewIds.length > MAX_EXPLORATION_SELECTED_INTERVIEWS
    || !value.interviewIds.every(isExplorationId) || !unique(value.interviewIds))) return false;
  if (value.revisions !== undefined && (!Array.isArray(value.revisions)
    || value.revisions.length > 100 || !value.revisions.every(item => integer(item, 1))
    || !unique(value.revisions))) return false;
  if (value.filters !== undefined && (!Array.isArray(value.filters)
    || value.filters.length > MAX_DATASET_FILTERS || !value.filters.every(isRecordedProfileFilter)
    || !unique(value.filters.map(item => item.fieldId)))) return false;
  if (value.groups !== undefined && !isSelectionGroups(value.groups, value.interviewIds as string[] | undefined)) return false;
  return true;
}

export function isDatasetManifest(value: unknown): value is DatasetManifest {
  if (!record(value) || !closed(value, [
    'studyId', 'selection', 'sources', 'totalSaved', 'selectedCount', 'excludedCount',
    'unknownProfileCount', 'pendingAnalysisCount', 'sourceFingerprint',
  ]) || !isExplorationId(value.studyId) || !isDatasetSelection(value.selection)
    || !Array.isArray(value.sources) || value.sources.length > MAX_DATASET_RETAINED_INTERVIEWS
    || !isExplorationDigest(value.sourceFingerprint)) return false;
  if (!value.sources.every(source => record(source)
    && closed(source, ['interviewId', 'studyRevision', 'contentHash'])
    && isExplorationId(source.interviewId)
    && (source.studyRevision === null || integer(source.studyRevision, 1))
    && isExplorationDigest(source.contentHash))) return false;
  if (!unique(value.sources.map(source => source.interviewId))) return false;
  const selection = value.selection;
  if (selection.interviewIds !== undefined
    && value.sources.some(source => !selection.interviewIds?.includes(source.interviewId))) return false;
  if (selection.revisions !== undefined
    && value.sources.some(source => source.studyRevision === null || !selection.revisions?.includes(source.studyRevision))) return false;
  // Groups divide what was read: every source is in exactly one.
  if (selection.groups !== undefined) {
    const sourceIds = new Set(value.sources.map(source => source.interviewId));
    const grouped = selection.groups.flatMap(group => group.interviewIds);
    if (grouped.length !== sourceIds.size || grouped.some(id => !sourceIds.has(id))) return false;
  }
  if (!integer(value.totalSaved, 0, MAX_DATASET_RETAINED_INTERVIEWS)
    || !integer(value.selectedCount, 0, value.totalSaved)
    || value.selectedCount !== value.sources.length
    || !integer(value.excludedCount, 0, value.totalSaved)
    || value.excludedCount + value.selectedCount !== value.totalSaved
    || !integer(value.unknownProfileCount, 0, value.excludedCount)
    || !integer(value.pendingAnalysisCount, 0, value.selectedCount)) return false;
  return serializedBytes(value) <= 256 * 1024;
}

/** The provenance rule of `validateProvenance`, on an exploration answer's field names. */
export function isProviderExecution(value: unknown): value is RecordedExecution {
  return record(value) && closed(value, ['provider', 'requestedModel', 'model', 'routedProvider', 'aiTransport'])
    && validateProvenance({ aiProvider: value.provider, aiModel: value.model, requestedAiModel: value.requestedModel,
      routedProvider: value.routedProvider, aiTransport: value.aiTransport }) !== null;
}

function isEvidenceRef(value: unknown): value is EvidenceRef {
  return record(value) && closed(value, ['quote', 'turnIndex', 'interviewId'])
    && text(value.quote, 2_000) && integer(value.turnIndex, 1, 100_000)
    && (value.interviewId === undefined || isExplorationId(value.interviewId));
}

function response<Ref>(value: unknown, isRef: (input: unknown) => input is Ref): value is ExplorationResponse<Ref> {
  return record(value) && closed(value, ['answer', 'findings', 'limitations'])
    && text(value.answer, 20_000) && Array.isArray(value.findings) && value.findings.length <= 20
    && value.findings.every(finding => record(finding)
      && closed(finding, ['heading', 'interpretation', 'supporting', 'challenging', 'uncertain'])
      && text(finding.heading, 200) && text(finding.interpretation, 8_000)
      && ['supporting', 'challenging', 'uncertain'].every(kind => Array.isArray(finding[kind])
        && finding[kind].length <= 10 && finding[kind].every(isRef)))
    && Array.isArray(value.limitations) && value.limitations.length <= 20
    && value.limitations.every(item => text(item, 2_000))
    && serializedBytes(value) <= MAX_EXPLORATION_RESULT_BYTES;
}

export function isExplorationResponse(value: unknown): value is ExplorationResponse {
  return response(value, isEvidenceRef);
}

type AnswerIdentity = Pick<ExplorationAnswer, 'studyId' | 'id' | 'requestFingerprint' | 'createdAt' | 'updatedAt' | 'status'>;

/** Identity and state of an already stored answer. Its payload was checked at entry. */
export function hasExplorationIdentity(value: unknown): value is AnswerIdentity & RecordValue {
  return record(value) && isExplorationId(value.id) && isExplorationId(value.studyId)
    && isExplorationDigest(value.requestFingerprint) && integer(value.createdAt) && integer(value.updatedAt, value.createdAt)
    && (EXPLORATION_STATUSES as readonly unknown[]).includes(value.status);
}

/** A stored answer may still carry `promptVersion`, which nothing reads. */
const answerFields = {
  id: true, studyId: true, question: true, parentAnswerId: true, scope: true,
  createdAt: true, updatedAt: true, status: true, requestFingerprint: true,
  result: true, execution: true, failureKind: true, promptVersion: true,
} satisfies Record<keyof ExplorationAnswer | 'promptVersion', true>;

/** Project the envelope, retaining the validated payload and the wire shape of historical records. */
export function projectStoredAnswer(answer: AnswerIdentity): ExplorationAnswer {
  return Object.fromEntries(Object.entries(answer).filter(([key]) => Object.hasOwn(answerFields, key))) as unknown as ExplorationAnswer;
}

export function isExplorationAnswer(value: unknown): value is ExplorationAnswer & RecordValue {
  if (!hasExplorationIdentity(value) || !Object.keys(value).every(key => Object.hasOwn(answerFields, key))
    || !isExplorationQuestion(value.question)
    || (value.parentAnswerId !== undefined && (!isExplorationId(value.parentAnswerId) || value.parentAnswerId === value.id))
    || !isDatasetManifest(value.scope) || value.scope.studyId !== value.studyId
    || value.scope.selectedCount < 1 || value.scope.selectedCount > MAX_EXPLORATION_SELECTED_INTERVIEWS) return false;
  if (value.status === 'complete') {
    if (!isExplorationResponse(value.result) || !isProviderExecution(value.execution) || value.failureKind !== undefined) return false;
    const sourceIds = new Set(value.scope.sources.map(source => source.interviewId));
    if (value.result.findings.some(finding => [...finding.supporting, ...finding.challenging, ...finding.uncertain]
      .some(ref => ref.interviewId !== undefined && !sourceIds.has(ref.interviewId)))) return false;
  } else if (value.status === 'running') {
    if (value.result !== undefined || value.execution !== undefined || value.failureKind !== undefined) return false;
  } else {
    if (value.result !== undefined || value.execution !== undefined || typeof value.failureKind !== 'string'
      || !FAILURE_KIND.test(value.failureKind)) return false;
  }
  return serializedBytes(value) <= MAX_EXPLORATION_ARTIFACT_BYTES;
}

export function isExplorationReservation(value: unknown): value is ExplorationReservation {
  return record(value) && closed(value, ['answer', 'keyDigest', 'expectedStudyRevision'])
    && isExplorationAnswer(value.answer) && value.answer.status === 'running'
    && isExplorationDigest(value.keyDigest) && integer(value.expectedStudyRevision, 1);
}

export function isCompleteExplorationInput(value: unknown): value is CompleteExplorationInput {
  return record(value) && closed(value, ['studyId', 'answerId', 'requestFingerprint', 'result', 'execution', 'now'])
    && isExplorationId(value.studyId) && isExplorationId(value.answerId)
    && isExplorationDigest(value.requestFingerprint) && isExplorationResponse(value.result)
    && isProviderExecution(value.execution) && integer(value.now)
    && serializedBytes(value) <= MAX_EXPLORATION_ARTIFACT_BYTES;
}

export function isFailExplorationInput(value: unknown): value is FailExplorationInput {
  return record(value) && closed(value, ['studyId', 'answerId', 'requestFingerprint', 'status', 'failureKind', 'now'])
    && isExplorationId(value.studyId) && isExplorationId(value.answerId)
    && isExplorationDigest(value.requestFingerprint)
    && (value.status === 'failed' || value.status === 'recovery-required')
    && typeof value.failureKind === 'string' && FAILURE_KIND.test(value.failureKind) && integer(value.now);
}
