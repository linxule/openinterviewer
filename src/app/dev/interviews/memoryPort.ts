// The Interviews place's port kept in this page's memory, for the development
// page and for tests. It answers as the object is specified to: a reader's
// write is `forbidden`, a decision is compare-and-set, only a memo's author
// changes it, a passage's words are the transcript's own at the chosen offsets,
// a reply that carries a person's id carries that person.

import { withPeople, type InterviewsPort } from '@/components/interviews/port';
import { MAX_ANSWER_CHARS, MAX_IMPORTED_TRANSCRIPT_CHARS } from '@/lib/conversation/types';
import { isInterviewLanguage } from '@/lib/i18n/languages';
import { MAX_SEARCH_CHARS, phrasePattern } from '@/lib/reading/locate';
import { positionsOf } from '@/lib/reading/positions';
import type { Person, ProjectRole } from '@/lib/people/types';
import { isValidRecordingOffsetMs } from '@/lib/import/timestamps';
import type { Code, ModelChoice } from '@/lib/protocol/types';
import { MAX_MEMO_CHARS, targetKey, type Memo, type Passage, type ResearcherDecision } from '@/lib/reading/types';
import type { InterviewListItem, MethodReply, SearchMatch, Transcript } from '@/lib/storage/methods';

export type MemoryReading = Extract<MethodReply<'listReadings'>, { status: 'readings' }>['readings'][number];

/** One study's records. The port changes them in place, so two people's ports on one study see each other's writes. */
export interface MemoryStudy {
  studyId: string;
  /** Everyone the installation knows, former members included. */
  people: Person[];
  revision: number;
  /** The model the study's protocol names for readings: a reading asked for without one is made by it. */
  readingModel: ModelChoice;
  codebook: Code[];
  interviews: { item: InterviewListItem; transcript: Transcript }[];
  readings: MemoryReading[];
  passages: Passage[];
  decisions: ResearcherDecision[];
  memos: Memo[];
  /** What a requested reading finds when it finishes: the next read of the interview's readings shows it. */
  nextReading?: { summary: string; passages: Omit<Extract<Passage, { source: 'reading' }>, 'id' | 'interviewId' | 'readingId'>[] };
  /** Monotonic interview numbering and idempotency records shared across ports on this study. */
  nextInterviewNumber?: number;
  importedKeys?: Map<string, { payloadKey: string; interviewId: string }>;
  /** What each reading request asked for, by interview and key: the same key with other terms is not the same request. */
  readingKeys?: Map<string, { fingerprint: string; runId: string; generation: number }>;
}

const MAX_IMPORT_KEY_CHARS = 256;
const MAX_SOURCE_LABEL_CHARS = 500;
const MAX_SPEAKER_LABEL_CHARS = 200;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

/** Interviews read by one search call, and how much of a turn is kept on each side of the found words. */
const SEARCHED_PER_CALL = 50;
const EXCERPT_AROUND = 60;

/** The found words with the turn's words around them, cut between words where the turn has spaces. */
function excerptAround(text: string, start: number, end: number): SearchMatch['excerpt'] {
  let from = Math.max(0, start - EXCERPT_AROUND);
  let to = Math.min(text.length, end + EXCERPT_AROUND);
  if (from > 0 && text.slice(from, start).includes(' ')) from = text.indexOf(' ', from) + 1;
  if (to < text.length && text.slice(end, to).includes(' ')) to = text.lastIndexOf(' ', to);
  return { before: text.slice(from, start), found: text.slice(start, end), after: text.slice(end, to), cutBefore: from > 0, cutAfter: to < text.length };
}

export function memoryPort(study: MemoryStudy, as: { person: Person; role: ProjectRole }, now: () => number = Date.now): InterviewsPort {
  let ids = 0;
  const id = (prefix: string) => `${prefix}-${as.person.id}-${(ids += 1)}`;
  const reader = as.role === 'read';
  const named = (ids: Iterable<string>) => {
    const wanted = new Set(ids);
    return withPeople(study.people, [as.person]).filter((person) => wanted.has(person.id));
  };
  const interview = (interviewId: string) => study.interviews.find((entry) => entry.item.id === interviewId);
  const onInterview = (interviewId: string) => {
    const passageIds = new Set(study.passages.filter((passage) => passage.interviewId === interviewId).map((passage) => passage.id));
    const aboutPassage = (target: Memo['target'] | ResearcherDecision['target']) => target.kind === 'passage' && passageIds.has(target.passageId);
    return {
      readings: study.readings.filter((reading) => reading.interviewId === interviewId),
      passages: study.passages.filter((passage) => passage.interviewId === interviewId),
      decisions: study.decisions.filter((decision) => aboutPassage(decision.target)),
      memos: study.memos.filter((memo) => (memo.target.kind === 'interview' && memo.target.interviewId === interviewId) || aboutPassage(memo.target)),
    };
  };

  /** A reading that was asked for is still being made at the first look, and done at the next. */
  const seenPending = new Set<string>();
  const finishReadings = (interviewId: string) => {
    for (const reading of study.readings) {
      if (reading.interviewId !== interviewId || reading.state !== 'pending' || !study.nextReading) continue;
      if (!seenPending.has(reading.id)) {
        seenPending.add(reading.id);
        continue;
      }
      reading.state = 'complete';
      reading.summary = study.nextReading.summary;
      reading.execution = { release: 'dev', model: reading.model?.model ?? study.readingModel.model, routedProvider: null };
      reading.completedAt = now();
      study.passages.push(...study.nextReading.passages.map((passage) => ({ ...passage, id: id('passage'), interviewId, readingId: reading.id })));
    }
  };

  return {
    async listInterviews() {
      return { status: 'interviews', interviews: study.interviews.map((entry) => entry.item) };
    },

    async readInterview({ number }) {
      const found = study.interviews.find((entry) => entry.item.number === number);
      return found
        ? {
            status: 'found',
            interview: found.item,
            transcript: found.transcript,
            people: found.transcript.kind === 'imported' ? named([found.transcript.importedBy]) : [],
          }
        : { status: 'not-found' };
    },

    async importInterview({ studyId, idempotencyKey, language, turns, conductedAt, sourceLabel }) {
      if (reader) return { status: 'forbidden' };
      if (studyId !== study.studyId) return { status: 'not-found' };
      if (typeof idempotencyKey !== 'string' || !isInterviewLanguage(language)) return { status: 'invalid' };
      const trimmedKey = idempotencyKey.trim();
      if (trimmedKey.length === 0 || idempotencyKey.length > MAX_IMPORT_KEY_CHARS || CONTROL_CHAR_RE.test(idempotencyKey)) {
        return { status: 'invalid' };
      }
      if (conductedAt !== undefined && conductedAt !== null && (!Number.isSafeInteger(conductedAt) || conductedAt < 0)) {
        return { status: 'invalid' };
      }
      const normalizedConductedAt = conductedAt ?? null;
      if (
        sourceLabel !== undefined
        && sourceLabel !== null
        && (typeof sourceLabel !== 'string' || sourceLabel.length > MAX_SOURCE_LABEL_CHARS || CONTROL_CHAR_RE.test(sourceLabel))
      ) {
        return { status: 'invalid' };
      }
      const trimmedSource = typeof sourceLabel === 'string' ? sourceLabel.trim() : '';
      const normalizedSourceLabel = trimmedSource.length > 0 ? trimmedSource : null;

      if (!Array.isArray(turns) || turns.length === 0) return { status: 'invalid' };
      const normalizedTurns: Array<{ role: 'interviewer' | 'participant'; speaker: string | null; text: string; offsetMs?: number }> = [];
      let totalChars = 0;
      let hasParticipant = false;
      for (const turn of turns) {
        if (!turn || (turn.role !== 'interviewer' && turn.role !== 'participant')) return { status: 'invalid' };
        if (typeof turn.text !== 'string' || turn.text.trim() === '' || turn.text.length > MAX_ANSWER_CHARS) {
          return { status: 'invalid' };
        }
        if (
          turn.speaker !== undefined
          && turn.speaker !== null
          && (typeof turn.speaker !== 'string' || turn.speaker.length > MAX_SPEAKER_LABEL_CHARS || CONTROL_CHAR_RE.test(turn.speaker))
        ) {
          return { status: 'invalid' };
        }
        if (turn.offsetMs !== undefined && turn.offsetMs !== null && !isValidRecordingOffsetMs(turn.offsetMs)) return { status: 'invalid' };
        totalChars += turn.text.length;
        if (totalChars > MAX_IMPORTED_TRANSCRIPT_CHARS) return { status: 'invalid' };
        if (turn.role === 'participant') hasParticipant = true;
        const speaker = typeof turn.speaker === 'string' && turn.speaker.trim() !== '' ? turn.speaker.trim() : null;
        normalizedTurns.push({ role: turn.role, speaker, text: turn.text, ...(typeof turn.offsetMs === 'number' ? { offsetMs: turn.offsetMs } : {}) });
      }
      if (!hasParticipant) return { status: 'invalid' };

      const payloadKey = JSON.stringify({
        language,
        conductedAt: normalizedConductedAt,
        sourceLabel: normalizedSourceLabel,
        turns: normalizedTurns,
      });
      const keys = (study.importedKeys ??= new Map());
      const existing = keys.get(trimmedKey);
      if (existing) {
        if (existing.payloadKey !== payloadKey) return { status: 'key-reused' };
        const kept = study.interviews.find((entry) => entry.item.id === existing.interviewId);
        return kept ? { status: 'imported', interview: kept.item, replayed: true } : { status: 'unavailable' };
      }

      const floor = Math.max(0, ...study.interviews.map((entry) => entry.item.number)) + 1;
      const number = Math.max(study.nextInterviewNumber ?? floor, floor);
      study.nextInterviewNumber = number + 1;

      const importedAt = now();
      const completedAt = normalizedConductedAt ?? importedAt;
      const interviewId = id('interview');
      const item: InterviewListItem = {
        id: interviewId,
        studyId: study.studyId,
        number,
        ended: null,
        imported: {
          at: importedAt,
          by: as.person.id,
          conductedAt: normalizedConductedAt,
          sourceLabel: normalizedSourceLabel,
        },
        completedAt,
      };
      const transcript: Transcript = {
        kind: 'imported',
        language,
        turns: normalizedTurns.map((turn, index) => ({ seq: index + 1, ...turn })),
        importedAt,
        importedBy: as.person.id,
        conductedAt: normalizedConductedAt,
        sourceLabel: normalizedSourceLabel,
      };
      study.people = withPeople(study.people, [as.person]);
      study.interviews.push({ item, transcript });
      keys.set(trimmedKey, { payloadKey, interviewId });
      return { status: 'imported', interview: item, replayed: false };
    },

    async searchInterviews({ words, afterNumber = 0 }) {
      if (words.length > MAX_SEARCH_CHARS) return { status: 'invalid' };
      const matches: SearchMatch[] = [];
      const phrase = phrasePattern(words, 'giu');
      if (!phrase) return { status: 'matches', matches };
      const ordered = study.interviews.filter((entry) => entry.item.number > afterNumber).sort((a, b) => a.item.number - b.item.number);
      for (const entry of ordered.slice(0, SEARCHED_PER_CALL)) {
        positionsOf(entry.transcript).forEach((said, position) => {
          if (said.role === 'system') return;
          for (const found of said.text.matchAll(phrase)) {
            const end = found.index + found[0].length;
            matches.push({ number: entry.item.number, turn: position + 1, role: said.role, start: found.index, end, excerpt: excerptAround(said.text, found.index, end) });
          }
        });
      }
      return ordered.length > SEARCHED_PER_CALL ? { status: 'matches', matches, next: ordered[SEARCHED_PER_CALL - 1].item.number } : { status: 'matches', matches };
    },

    async deleteInterview({ interviewId }) {
      if (reader) return { status: 'forbidden' };
      if (!interview(interviewId)) return { status: 'not-found' };
      const gone = onInterview(interviewId);
      study.interviews = study.interviews.filter((entry) => entry.item.id !== interviewId);
      study.readings = study.readings.filter((reading) => !gone.readings.includes(reading));
      study.passages = study.passages.filter((passage) => !gone.passages.includes(passage));
      study.decisions = study.decisions.filter((decision) => !gone.decisions.includes(decision));
      study.memos = study.memos.filter((memo) => !gone.memos.includes(memo));
      return { status: 'deleted' };
    },

    async listReadings({ interviewId }) {
      if (!interview(interviewId)) return { status: 'not-found' };
      finishReadings(interviewId);
      const { readings, passages, decisions } = onInterview(interviewId);
      const people = named([...passages.flatMap((passage) => (passage.source === 'person' ? [passage.by] : [])), ...decisions.map((decision) => decision.by)]);
      return { status: 'readings', readings, passages, decisions, people };
    },

    async requestReading({ interviewId, expectedGeneration, idempotencyKey, model }) {
      if (reader) return { status: 'forbidden' };
      if (!interview(interviewId)) return { status: 'not-found' };
      const fingerprint = JSON.stringify([expectedGeneration, model ?? null]);
      const keys = (study.readingKeys ??= new Map());
      const held = keys.get(`${interviewId}:${idempotencyKey}`);
      if (held) return held.fingerprint === fingerprint ? { status: 'existing', runId: held.runId, generation: held.generation } : { status: 'invalid' };
      const generation = Math.max(0, ...onInterview(interviewId).readings.map((reading) => reading.generation));
      if (generation !== expectedGeneration) return { status: 'state-changed' };
      const reading: MemoryReading = {
        id: id('reading'), interviewId, runId: id('run'), summary: null,
        generation: generation + 1, specRevision: study.revision, state: 'pending', model: model ?? study.readingModel, execution: null, completedAt: null,
      };
      study.readings.push(reading);
      keys.set(`${interviewId}:${idempotencyKey}`, { fingerprint, runId: reading.runId, generation: reading.generation });
      return { status: 'accepted', runId: reading.runId, generation: reading.generation };
    },

    async addCode({ label, definition }) {
      if (reader) return { status: 'forbidden' };
      const existing = study.codebook.find((code) => code.label.trim().toLowerCase() === label.trim().toLowerCase());
      if (existing) return { status: 'exists', code: existing, people: named([existing.addedBy]) };
      const code: Code = { id: id('code'), label: label.trim(), addedBy: as.person.id, ...(definition ? { definition } : {}) };
      study.codebook.push(code);
      study.revision += 1;
      return { status: 'added', code, revision: study.revision, people: named([code.addedBy]) };
    },

    async addPassage({ interviewId, span, code }) {
      if (reader) return { status: 'forbidden' };
      const found = interview(interviewId);
      if (!found) return { status: 'not-found' };
      const turn = positionsOf(found.transcript)[span.turn - 1];
      if (!turn || turn.role !== 'participant' || span.start < 0 || span.start >= span.end || span.end > turn.text.length) {
        return { status: 'bad-span' };
      }
      const passage: Passage = {
        id: id('passage'), interviewId, text: turn.text.slice(span.start, span.end),
        source: 'person', by: as.person.id, span, code,
      };
      study.passages.push(passage);
      return { status: 'added', passage };
    },

    async setDecision(input) {
      if (reader) return { status: 'forbidden' };
      const key = targetKey(input.target);
      const current = study.decisions.find((decision) => targetKey(decision.target) === key);
      if ((current?.version ?? 0) !== input.expectedVersion) return current ? { status: 'conflict', current, people: named([current.by]) } : { status: 'not-found' };
      const version = input.expectedVersion + 1;
      const next = { version, by: as.person.id, at: now(), target: input.target, change: input.change } as ResearcherDecision;
      study.decisions = [...study.decisions.filter((decision) => decision !== current), next];
      return { status: 'saved', version };
    },

    async listMemos({ target, withPassages }) {
      const key = targetKey(target);
      const memos = withPassages && target.kind === 'interview'
        ? onInterview(target.interviewId).memos
        : study.memos.filter((memo) => targetKey(memo.target) === key);
      return { status: 'memos', memos, people: named(memos.map((memo) => memo.by)) };
    },

    async addMemo({ studyId, target, text }) {
      if (reader) return { status: 'forbidden' };
      if (text.length > MAX_MEMO_CHARS) return { status: 'too-long' };
      const memo: Memo = { id: id('memo'), studyId, target, by: as.person.id, at: now(), editedAt: null, text };
      study.memos.push(memo);
      return { status: 'added', memo };
    },

    async editMemo({ memoId, text, expectedAt }) {
      if (reader) return { status: 'forbidden' };
      const current = study.memos.find((memo) => memo.id === memoId);
      if (!current) return { status: 'not-found' };
      if (current.by !== as.person.id) return { status: 'not-yours' };
      if ((current.editedAt ?? current.at) !== expectedAt) return { status: 'conflict', current };
      if (text.length > MAX_MEMO_CHARS) return { status: 'too-long' };
      const memo: Memo = { ...current, text, editedAt: now() };
      study.memos = study.memos.map((entry) => (entry === current ? memo : entry));
      return { status: 'saved', memo };
    },

    async deleteMemo({ memoId }) {
      if (reader) return { status: 'forbidden' };
      const current = study.memos.find((memo) => memo.id === memoId);
      if (!current) return { status: 'not-found' };
      if (current.by !== as.person.id) return { status: 'not-yours' };
      study.memos = study.memos.filter((memo) => memo !== current);
      return { status: 'deleted' };
    },
  };
}
