// Runtime validation for AI provider domain outputs.
// Pure and dependency-free: validators raise plain Errors describing the shape
// problem (never echoing provider data); providers wrap them in
// ProviderFailure('invalid-response'). Malformed output is rejected outright —
// we never substitute canned speech or default domain data for missing fields.

import type { ProfileUpdate } from '@/lib/conversation/types';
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

const PROFILE_UPDATE_STATUSES: readonly string[] = ['extracted', 'vague', 'refused'];
const MAX_PROVIDER_TEXT = 20_000;
const MAX_PROVIDER_LIST_ITEMS = 100;
const MAX_PROFILE_UPDATES = 50;
const MAX_FIELD_ID = 100;
const MAX_PROFILE_VALUE = 4_000;
const MAX_EVIDENCE_QUOTE = 2_000;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_PROVIDER_TEXT;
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
// Interviewer reply and practice conversation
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
