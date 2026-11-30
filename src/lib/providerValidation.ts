// Runtime validation for AI provider domain outputs.
// Pure and dependency-free: validators raise plain Errors describing the shape
// problem (never echoing provider data); providers wrap them in
// ProviderFailure('invalid-response'). Malformed output is rejected outright —
// we never substitute canned speech or default domain data for missing fields.

import {
  AIInterviewResponse,
  InterviewPhase,
  SynthesisResult,
  SynthesisTheme,
  EvidenceRef,
  AggregateSynthesisProviderPayload,
  AggregateQuoteClaim,
} from '@/types';
import type { ProfileUpdate } from '@/lib/conversation/types';
import { MAX_AGGREGATE_QUOTE_REFS } from '@/lib/prompts/synthesis';
import type { InterviewerReply } from './ai';
import type { PromptTurn } from './prompts/interview';
import { serializedBytes } from './byteSize';
import type { ExplorationProviderPayload, ExplorationQuoteClaim } from './exploration/types';
import { MAX_EXPLORATION_SELECTED_INTERVIEWS } from './exploration/types';
import {
  MAX_EXPLORATION_ANSWER_CHARS,
  MAX_EXPLORATION_CLAIMS,
  MAX_EXPLORATION_FINDINGS,
  MAX_EXPLORATION_INTERPRETATION_CHARS,
  MAX_EXPLORATION_LIMITATIONS,
  MAX_EXPLORATION_PAYLOAD_BYTES,
} from './providerSchemas';

type UnknownRecord = Record<string, unknown>;

const INTERVIEW_PHASES: readonly string[] = [
  'background',
  'core-questions',
  'exploration',
  'feedback',
  'wrap-up',
];

const PROFILE_UPDATE_STATUSES: readonly string[] = ['extracted', 'vague', 'refused'];
const MAX_PROVIDER_TEXT = 20_000;
const MAX_PROVIDER_LIST_ITEMS = 100;
const MAX_PROFILE_UPDATES = 50;
const MAX_FIELD_ID = 100;
const MAX_PROFILE_VALUE = 4_000;
// Matches synthesisResponseSchema's evidenceRefs.maxItems (providerSchemas.ts).
// tests/unit/synthesisSchema.roundTrip.test.ts pins the two values equal.
export const MAX_EVIDENCE_REFS = 3;
const MAX_EVIDENCE_QUOTE = 2_000;
const INTERVIEW_ID = /^[A-Za-z0-9_-]{1,120}$/;
// Matches the aggregate route's own collection ceiling
// (getStudyInterviewsChecked(..., 1_000) in aggregate/route.ts and
// generate-followup/route.ts). Bounds the shape only; the route is the one
// place that knows how many interviews actually loaded.
const MAX_AGGREGATE_INTERVIEW_INDEX = 1_000;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_PROVIDER_TEXT;
}

function isFiniteNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

// 0-based question index: whole numbers only.
function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

// 1-based turn index: whole numbers only.
function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function isStringArray(
  value: unknown,
  maximumItems = MAX_PROVIDER_LIST_ITEMS,
  maximumLength = MAX_PROVIDER_TEXT
): value is string[] {
  return Array.isArray(value)
    && value.length <= maximumItems
    && value.every(item => typeof item === 'string' && item.length <= maximumLength);
}

function isOneOf(value: unknown, allowed: readonly string[]): value is string {
  return typeof value === 'string' && allowed.includes(value);
}

function fail(shape: string, field: string, expectation: string): never {
  throw new Error(`invalid ${shape}: ${field} ${expectation}`);
}

// ============================================
// Interview response
// ============================================

function validateProfileUpdates(shape: string, field: string, input: unknown): ProfileUpdate[] {
  if (!Array.isArray(input)) {
    fail(shape, field, 'must be an array');
  }
  if (input.length > MAX_PROFILE_UPDATES) {
    fail(shape, field, `must contain at most ${MAX_PROFILE_UPDATES} items`);
  }
  return input.map((item, i) => {
    if (!isRecord(item)) {
      fail(shape, `${field}[${i}]`, 'must be an object');
    }
    if (!isNonEmptyString(item.fieldId) || item.fieldId.length > MAX_FIELD_ID) {
      fail(shape, `${field}[${i}].fieldId`, 'must be a non-empty string');
    }
    if (!isOneOf(item.status, PROFILE_UPDATE_STATUSES)) {
      fail(shape, `${field}[${i}].status`, 'must be extracted, vague, or refused');
    }
    if (
      item.value !== null
      && (typeof item.value !== 'string' || item.value.length > MAX_PROFILE_VALUE)
    ) {
      fail(shape, `${field}[${i}].value`, 'must be a string or null');
    }
    return { fieldId: item.fieldId, value: item.value, status: item.status as ProfileUpdate['status'] };
  });
}

/** What an interviewer reports with each reply. Guide ids and turn numbers are checked for shape only; the prompt's fold ignores any the guide or transcript does not hold. */
/**
 * A guide id as the guide holds it. A model sometimes writes an id the way a
 * prompt once printed it, in square brackets; recorded as written, the item
 * would stay outstanding in the record after it was asked.
 */
function guideId(id: string): string {
  const trimmed = id.trim();
  return /^\[[^\]]+\]$/.test(trimmed) ? trimmed.slice(1, -1).trim() : trimmed;
}

function interviewerReport(shape: string, prefix: string, input: UnknownRecord): Pick<InterviewerReply, 'covered' | 'revisit' | 'profile'> {
  if (!isStringArray(input.covered, MAX_PROVIDER_LIST_ITEMS, MAX_FIELD_ID)) {
    fail(shape, `${prefix}covered`, 'must be an array of guide ids');
  }
  if (
    !Array.isArray(input.revisit)
    || input.revisit.length > MAX_PROVIDER_LIST_ITEMS
    || !input.revisit.every(isPositiveInteger)
  ) {
    fail(shape, `${prefix}revisit`, 'must be an array of turn numbers');
  }
  return {
    covered: input.covered.map(guideId),
    revisit: input.revisit as number[],
    profile: validateProfileUpdates(shape, `${prefix}profile`, input.profile).map((update) => ({ ...update, fieldId: guideId(update.fieldId) })),
  };
}

/** The interviewer's reply as the model wrote it. `settleInterviewerReply` (ai.ts) turns it into the turn the store records. */
export type InterviewerModelReply = Pick<InterviewerReply, 'text' | 'covered' | 'revisit' | 'profile'> & {
  /** The model's decision, made before its words: this reply ends the interview. */
  ends: boolean;
  /** The guide item the message asks, by id; null for a follow-up. Checked for shape only. */
  asks: string | null;
};

export function validateInterviewerReply(input: unknown): InterviewerModelReply {
  const shape = 'interviewer reply';
  if (!isRecord(input)) {
    fail(shape, 'root', 'must be an object');
  }
  if (input.next !== 'continue' && input.next !== 'end') {
    fail(shape, 'next', 'must be "continue" or "end"');
  }
  if (!isNonEmptyString(input.text)) {
    fail(shape, 'text', 'must be a non-empty string');
  }
  const asks = typeof input.asks === 'string' && input.asks.trim() === '' ? null : input.asks;
  if (asks !== null && !(isNonEmptyString(asks) && asks.length <= MAX_FIELD_ID)) {
    fail(shape, 'asks', 'must be a guide id or null');
  }
  return { ends: input.next === 'end', text: input.text, asks: asks === null ? null : guideId(asks), ...interviewerReport(shape, '', input) };
}

const MAX_PRACTICE_TURNS = 400;

/**
 * A practice conversation the "Try it" page sends back with its next answer:
 * its turns in order, each interviewer turn with what the route returned for
 * it. Seqs are assigned here, by position.
 */
export function validatePracticeTurns(input: unknown): PromptTurn[] {
  const shape = 'practice conversation';
  if (!Array.isArray(input) || input.length > MAX_PRACTICE_TURNS) {
    fail(shape, 'turns', `must be an array of at most ${MAX_PRACTICE_TURNS} turns`);
  }
  return input.map((turn, i): PromptTurn => {
    const prefix = `turns[${i}].`;
    if (!isRecord(turn)) {
      fail(shape, `turns[${i}]`, 'must be an object');
    }
    if (!isNonEmptyString(turn.text)) {
      fail(shape, `${prefix}text`, 'must be a non-empty string');
    }
    const seq = i + 1;
    if (turn.role === 'participant') return { seq, role: 'participant', text: turn.text };
    if (turn.role === 'interviewer') return { seq, role: 'interviewer', text: turn.text, ...interviewerReport(shape, prefix, turn) };
    fail(shape, `${prefix}role`, 'must be participant or interviewer');
  });
}

export function validateInterviewResponse(input: unknown): AIInterviewResponse {
  if (!isRecord(input)) {
    fail('interview response', 'root', 'must be an object');
  }
  if (!isNonEmptyString(input.message)) {
    fail('interview response', 'message', 'must be a non-empty string');
  }
  if (input.questionAddressed === undefined
    || (input.questionAddressed !== null && !isNonNegativeInteger(input.questionAddressed))) {
    fail('interview response', 'questionAddressed', 'must be a non-negative integer or null');
  }
  if (input.phaseTransition === undefined
    || (input.phaseTransition !== null && !isOneOf(input.phaseTransition, INTERVIEW_PHASES))) {
    fail('interview response', 'phaseTransition', 'must be a valid interview phase or null');
  }
  const profileUpdates = validateProfileUpdates('interview response', 'profileUpdates', input.profileUpdates);
  if (typeof input.shouldConclude !== 'boolean') {
    fail('interview response', 'shouldConclude', 'must be a boolean');
  }
  return {
    message: input.message,
    questionAddressed: input.questionAddressed === null
      ? null
      : input.questionAddressed,
    phaseTransition: input.phaseTransition === null
      ? null
      : (input.phaseTransition as InterviewPhase),
    profileUpdates,
    shouldConclude: input.shouldConclude,
  };
}

// ============================================
// Interview synthesis
// ============================================

export function validateSynthesisResult(input: unknown): SynthesisResult {
  if (!isRecord(input)) {
    fail('synthesis', 'root', 'must be an object');
  }
  if (!isStringArray(input.statedPreferences)) {
    fail('synthesis', 'statedPreferences', 'must be an array of strings');
  }
  if (!isStringArray(input.revealedPreferences)) {
    fail('synthesis', 'revealedPreferences', 'must be an array of strings');
  }
  if (!Array.isArray(input.themes)) {
    fail('synthesis', 'themes', 'must be an array');
  }
  if (input.themes.length > MAX_PROVIDER_LIST_ITEMS) {
    fail('synthesis', 'themes', `must contain at most ${MAX_PROVIDER_LIST_ITEMS} items`);
  }
  const themes: SynthesisTheme[] = input.themes.map((theme, i) => {
    if (!isRecord(theme)) {
      fail('synthesis', `themes[${i}]`, 'must be an object');
    }
    if (!isNonEmptyString(theme.theme)) {
      fail('synthesis', `themes[${i}].theme`, 'must be a non-empty string');
    }
    if (!isFiniteNonNegativeNumber(theme.frequency)) {
      fail('synthesis', `themes[${i}].frequency`, 'must be a finite non-negative number');
    }

    const hasLegacy = theme.evidence !== undefined;
    const hasRefs = theme.evidenceRefs !== undefined;
    if (hasLegacy === hasRefs) {
      fail('synthesis', `themes[${i}]`, 'must carry exactly one of evidence or evidenceRefs');
    }

    if (hasLegacy) {
      if (!isNonEmptyString(theme.evidence)) {
        fail('synthesis', `themes[${i}].evidence`, 'must be a non-empty string');
      }
      return {
        theme: theme.theme,
        evidence: theme.evidence,
        frequency: theme.frequency,
      };
    }

    if (!Array.isArray(theme.evidenceRefs) || theme.evidenceRefs.length > MAX_EVIDENCE_REFS) {
      fail('synthesis', `themes[${i}].evidenceRefs`, `must be an array of at most ${MAX_EVIDENCE_REFS} items`);
    }
    const evidenceRefs: EvidenceRef[] = theme.evidenceRefs.map((ref, j) => {
      if (!isRecord(ref)) {
        fail('synthesis', `themes[${i}].evidenceRefs[${j}]`, 'must be an object');
      }
      if (
        typeof ref.quote !== 'string'
        || ref.quote.length < 1
        || ref.quote.length > MAX_EVIDENCE_QUOTE
      ) {
        fail('synthesis', `themes[${i}].evidenceRefs[${j}].quote`, `must be a string with length between 1 and ${MAX_EVIDENCE_QUOTE}`);
      }
      if (!isPositiveInteger(ref.turnIndex)) {
        fail('synthesis', `themes[${i}].evidenceRefs[${j}].turnIndex`, 'must be an integer of at least 1');
      }
      if (ref.interviewId !== undefined && (typeof ref.interviewId !== 'string' || !INTERVIEW_ID.test(ref.interviewId))) {
        fail('synthesis', `themes[${i}].evidenceRefs[${j}].interviewId`, 'must be a valid id');
      }
      const knownKeys = new Set(['quote', 'turnIndex', 'interviewId']);
      if (Object.keys(ref).some((key) => !knownKeys.has(key))) {
        fail('synthesis', `themes[${i}].evidenceRefs[${j}]`, 'must not carry unknown fields');
      }
      const turnIndex = ref.turnIndex;
      return {
        quote: ref.quote,
        turnIndex,
        ...(ref.interviewId !== undefined ? { interviewId: ref.interviewId as string } : {}),
      };
    });
    return {
      theme: theme.theme,
      frequency: theme.frequency,
      evidenceRefs,
    };
  });
  if (!isStringArray(input.contradictions)) {
    fail('synthesis', 'contradictions', 'must be an array of strings');
  }
  if (!isStringArray(input.keyInsights)) {
    fail('synthesis', 'keyInsights', 'must be an array of strings');
  }
  if (!isNonEmptyString(input.bottomLine)) {
    fail('synthesis', 'bottomLine', 'must be a non-empty string');
  }
  return {
    statedPreferences: input.statedPreferences,
    revealedPreferences: input.revealedPreferences,
    themes,
    contradictions: input.contradictions,
    keyInsights: input.keyInsights,
    bottomLine: input.bottomLine,
  };
}

// ============================================
// Aggregate synthesis (cross-interview)
// ============================================

/**
 * What an AIProvider returns for an aggregate: quote claims positioned by
 * `interviewIndex` into the prompt's catalogue, never named by id.
 */
export function validateAggregateSynthesisPayload(input: unknown): AggregateSynthesisProviderPayload {
  if (!isRecord(input)) {
    fail('aggregate synthesis', 'root', 'must be an object');
  }
  if (!Array.isArray(input.commonThemes)) {
    fail('aggregate synthesis', 'commonThemes', 'must be an array');
  }
  if (input.commonThemes.length > MAX_PROVIDER_LIST_ITEMS) {
    fail('aggregate synthesis', 'commonThemes', `must contain at most ${MAX_PROVIDER_LIST_ITEMS} items`);
  }
  const commonThemes = input.commonThemes.map((rawTheme, i) => {
    if (!isRecord(rawTheme)) {
      fail('aggregate synthesis', `commonThemes[${i}]`, 'must be an object');
    }
    if (!isNonEmptyString(rawTheme.theme)) {
      fail('aggregate synthesis', `commonThemes[${i}].theme`, 'must be a non-empty string');
    }
    if (!isFiniteNonNegativeNumber(rawTheme.frequency)) {
      fail('aggregate synthesis', `commonThemes[${i}].frequency`, 'must be a finite non-negative number');
    }
    if (rawTheme.representativeQuotes !== undefined) {
      fail('aggregate synthesis', `commonThemes[${i}]`, 'must not carry representativeQuotes');
    }
    if (!Array.isArray(rawTheme.quoteRefs) || rawTheme.quoteRefs.length > MAX_AGGREGATE_QUOTE_REFS) {
      fail('aggregate synthesis', `commonThemes[${i}].quoteRefs`, `must be an array of at most ${MAX_AGGREGATE_QUOTE_REFS} items`);
    }
    const quoteRefs: AggregateQuoteClaim[] = rawTheme.quoteRefs.map((claim, j) => {
      if (!isRecord(claim)) {
        fail('aggregate synthesis', `commonThemes[${i}].quoteRefs[${j}]`, 'must be an object');
      }
      if (
        typeof claim.quote !== 'string'
        || claim.quote.length < 1
        || claim.quote.length > MAX_EVIDENCE_QUOTE
      ) {
        fail('aggregate synthesis', `commonThemes[${i}].quoteRefs[${j}].quote`, `must be a string with length between 1 and ${MAX_EVIDENCE_QUOTE}`);
      }
      if (!isPositiveInteger(claim.turnIndex)) {
        fail('aggregate synthesis', `commonThemes[${i}].quoteRefs[${j}].turnIndex`, 'must be an integer of at least 1');
      }
      if (!isPositiveInteger(claim.interviewIndex) || claim.interviewIndex > MAX_AGGREGATE_INTERVIEW_INDEX) {
        fail('aggregate synthesis', `commonThemes[${i}].quoteRefs[${j}].interviewIndex`, `must be an integer between 1 and ${MAX_AGGREGATE_INTERVIEW_INDEX}`);
      }
      const knownKeys = new Set(['quote', 'turnIndex', 'interviewIndex']);
      if (Object.keys(claim).some((key) => !knownKeys.has(key))) {
        fail('aggregate synthesis', `commonThemes[${i}].quoteRefs[${j}]`, 'must not carry unknown fields');
      }
      return {
        quote: claim.quote,
        turnIndex: claim.turnIndex,
        interviewIndex: claim.interviewIndex,
      };
    });
    return { theme: rawTheme.theme, frequency: rawTheme.frequency, quoteRefs };
  });

  if (!Array.isArray(input.divergentViews)) {
    fail('aggregate synthesis', 'divergentViews', 'must be an array');
  }
  if (input.divergentViews.length > MAX_PROVIDER_LIST_ITEMS) {
    fail('aggregate synthesis', 'divergentViews', `must contain at most ${MAX_PROVIDER_LIST_ITEMS} items`);
  }
  const divergentViews = input.divergentViews.map((view, i) => {
    if (!isRecord(view)) {
      fail('aggregate synthesis', `divergentViews[${i}]`, 'must be an object');
    }
    if (!isNonEmptyString(view.topic)) {
      fail('aggregate synthesis', `divergentViews[${i}].topic`, 'must be a non-empty string');
    }
    if (!isNonEmptyString(view.viewA)) {
      fail('aggregate synthesis', `divergentViews[${i}].viewA`, 'must be a non-empty string');
    }
    if (!isNonEmptyString(view.viewB)) {
      fail('aggregate synthesis', `divergentViews[${i}].viewB`, 'must be a non-empty string');
    }
    return { topic: view.topic, viewA: view.viewA, viewB: view.viewB };
  });

  if (!isStringArray(input.keyFindings)) {
    fail('aggregate synthesis', 'keyFindings', 'must be an array of strings');
  }
  if (!isStringArray(input.researchImplications)) {
    fail('aggregate synthesis', 'researchImplications', 'must be an array of strings');
  }
  if (!isNonEmptyString(input.bottomLine)) {
    fail('aggregate synthesis', 'bottomLine', 'must be a non-empty string');
  }
  return {
    commonThemes,
    divergentViews,
    keyFindings: input.keyFindings,
    researchImplications: input.researchImplications,
    bottomLine: input.bottomLine,
  };
}

// ============================================
// Follow-up study
// ============================================

export interface FollowupStudy {
  name: string;
  researchQuestion: string;
  coreQuestions: string[];
}

export function validateFollowupStudy(input: unknown): FollowupStudy {
  if (!isRecord(input)) {
    fail('follow-up study', 'root', 'must be an object');
  }
  if (!isNonEmptyString(input.name)) {
    fail('follow-up study', 'name', 'must be a non-empty string');
  }
  if (!isNonEmptyString(input.researchQuestion)) {
    fail('follow-up study', 'researchQuestion', 'must be a non-empty string');
  }
  if (!isStringArray(input.coreQuestions, 50, 2_000) || input.coreQuestions.length === 0) {
    fail('follow-up study', 'coreQuestions', 'must be a non-empty array of strings');
  }
  return {
    name: input.name,
    researchQuestion: input.researchQuestion,
    coreQuestions: input.coreQuestions,
  };
}

// ============================================
// Transcript-backed researcher exploration
// ============================================

function explorationKeys(value: UnknownRecord, keys: readonly string[], field: string): void {
  if (Object.keys(value).some((key) => !keys.includes(key))) {
    fail('exploration', field, 'must not carry unknown fields');
  }
}

function explorationText(value: unknown, maximum: number, field: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) {
    fail('exploration', field, `must be a non-empty string of at most ${maximum} characters`);
  }
  return value;
}

function explorationClaims(value: unknown, field: string): ExplorationQuoteClaim[] {
  if (!Array.isArray(value) || value.length > MAX_EXPLORATION_CLAIMS) {
    fail('exploration', field, `must be an array of at most ${MAX_EXPLORATION_CLAIMS} claims`);
  }
  return value.map((claim, i) => {
    const path = `${field}[${i}]`;
    if (!isRecord(claim)) fail('exploration', path, 'must be an object');
    explorationKeys(claim, ['interviewIndex', 'turnIndex', 'quote'], path);
    if (!Number.isSafeInteger(claim.interviewIndex)
      || typeof claim.interviewIndex !== 'number'
      || claim.interviewIndex < 1
      || claim.interviewIndex > MAX_EXPLORATION_SELECTED_INTERVIEWS) {
      fail('exploration', `${path}.interviewIndex`, `must be an integer between 1 and ${MAX_EXPLORATION_SELECTED_INTERVIEWS}`);
    }
    if (!Number.isSafeInteger(claim.turnIndex) || typeof claim.turnIndex !== 'number' || claim.turnIndex < 1 || claim.turnIndex > 100_000) {
      fail('exploration', `${path}.turnIndex`, 'must be an integer between 1 and 100000');
    }
    return {
      interviewIndex: claim.interviewIndex,
      turnIndex: claim.turnIndex,
      quote: explorationText(claim.quote, MAX_EVIDENCE_QUOTE, `${path}.quote`),
    };
  });
}

/** Shape and resource bounds only; the server resolves positions and quotations. */
export function validateExplorationPayload(input: unknown): ExplorationProviderPayload {
  if (!isRecord(input)) fail('exploration', 'root', 'must be an object');
  explorationKeys(input, ['answer', 'findings', 'limitations'], 'root');
  const answer = explorationText(input.answer, MAX_EXPLORATION_ANSWER_CHARS, 'answer');
  if (!Array.isArray(input.findings) || input.findings.length > MAX_EXPLORATION_FINDINGS) {
    fail('exploration', 'findings', `must be an array of at most ${MAX_EXPLORATION_FINDINGS} items`);
  }
  const findings = input.findings.map((finding, i) => {
    const path = `findings[${i}]`;
    if (!isRecord(finding)) fail('exploration', path, 'must be an object');
    explorationKeys(finding, ['heading', 'interpretation', 'supporting', 'challenging', 'uncertain'], path);
    return {
      heading: explorationText(finding.heading, 200, `${path}.heading`),
      interpretation: explorationText(finding.interpretation, MAX_EXPLORATION_INTERPRETATION_CHARS, `${path}.interpretation`),
      supporting: explorationClaims(finding.supporting, `${path}.supporting`),
      challenging: explorationClaims(finding.challenging, `${path}.challenging`),
      uncertain: explorationClaims(finding.uncertain, `${path}.uncertain`),
    };
  });
  if (!Array.isArray(input.limitations) || input.limitations.length > MAX_EXPLORATION_LIMITATIONS) {
    fail('exploration', 'limitations', `must be an array of at most ${MAX_EXPLORATION_LIMITATIONS} items`);
  }
  const limitations = input.limitations.map((value, i) => explorationText(value, 2_000, `limitations[${i}]`));
  const result = { answer, findings, limitations };
  if (serializedBytes(result) > MAX_EXPLORATION_PAYLOAD_BYTES) {
    fail('exploration', 'root', `must serialize to at most ${MAX_EXPLORATION_PAYLOAD_BYTES} bytes`);
  }
  return result;
}
