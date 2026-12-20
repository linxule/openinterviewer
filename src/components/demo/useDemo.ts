import { useState } from 'react';
import type { Place } from '@/components/ui';
import type { DemoFile } from './previewFiles';
import { importedInterview, readingMetaFromModel, type DemoInterview, type DemoStudy } from './records';
import { answerRun, contrastingReadingFor, keepRun, ownAnswer, sampleRun, startRun, type DemoRun } from './run';
import { QUESTION_COUNT, type DemoChoice, type DemoScript } from './script';
import { DEMO_SCRIPTS } from './scripts';
import { TEACHERS } from './scripts/teachers';
import type { DemoLanguage, DemoProtocol } from './study';

export type DemoSide = 'participant' | 'researcher';
export type ParticipantView = 'choose' | 'consent' | 'interview' | 'complete' | 'thank-you' | 'deleted';
export type DemoFocus = 'heading' | 'choices' | 'kept-reading' | 'file-visitor' | 'participant-row' | 'evidence';
export type DemoInterviewStage = 'guide' | 'interviewer' | 'consent';
export type DemoAnalysisStage = 'focus' | 'codebook' | 'models';
export type DemoAnalysisMode = 'compare' | 'ask';

interface WorkspaceView {
  search: string;
  file: DemoFile;
  protocolLanguage: DemoLanguage;
  interviewStage: DemoInterviewStage | null;
  analysisStage: DemoAnalysisStage | null;
  analysisMode: DemoAnalysisMode;
  askedQuestionId: string | null;
  memoDrafts: Record<number, string | undefined>;
}

// Each study as the demo opens it: one object per script, so an untouched study is the same object and nothing needs resetting.
const INITIAL_STUDIES = new Map<DemoScript, DemoStudy>(DEMO_SCRIPTS.map((script) => [script, {
  protocol: script.protocol,
  savedProtocol: script.protocol,
  version: { number: 1, at: script.date },
  collecting: true,
  links: { added: 0, showingLatest: false },
  interviews: script.interviews,
}]));

const OVERVIEW = { place: 'overview', number: null, tracedTurn: null } as const;
const DEFAULT_LANGUAGE: DemoLanguage = 'en';
const INITIAL_WORKSPACE: WorkspaceView = {
  search: '',
  file: 'transcripts.md',
  protocolLanguage: DEFAULT_LANGUAGE,
  interviewStage: 'guide',
  analysisStage: 'focus',
  analysisMode: 'compare',
  askedQuestionId: null,
  memoDrafts: {},
};

export function useDemo(focusNext: (to: DemoFocus) => void) {
  // Until the visitor picks a study, the first one stands in; the chooser shows no study's places.
  const [script, setScript] = useState(DEMO_SCRIPTS[0]);
  const initial = INITIAL_STUDIES.get(script)!;
  const [study, setStudy] = useState(initial);
  const [side, setSide] = useState<DemoSide>('participant');
  const [participantView, setParticipantView] = useState<ParticipantView>('choose');
  const [run, setRun] = useState<DemoRun | null>(null);
  const [language, setLanguage] = useState<DemoLanguage>(DEFAULT_LANGUAGE);
  const [researcher, setResearcher] = useState<{ place: Place; number: number | null; tracedTurn: number | null }>(OVERVIEW);
  const [workspace, setWorkspace] = useState(INITIAL_WORKSPACE);
  const [theme, setTheme] = useState<'paper' | 'night'>('paper');

  const visitor = script.participant.number;
  // The interview the visitor's answers became, once the study keeps it.
  const kept = study.interviews.find((interview) => interview.number === visitor);
  const guide = study.protocol.topicGuide;
  // A reading runs under the saved version, never an unsaved draft.
  const readingModel = study.savedProtocol.models.reading;

  function changeWorkspace<K extends keyof WorkspaceView>(key: K, value: WorkspaceView[K]) {
    setWorkspace((current) => ({ ...current, [key]: value }));
  }

  function draftMemo(number: number, text: string) {
    setWorkspace((current) => ({ ...current, memoDrafts: { ...current.memoDrafts, [number]: text } }));
  }

  function showParticipant(view: ParticipantView, focus: DemoFocus = 'heading') {
    focusNext(focus);
    setParticipantView(view);
    setSide('participant');
  }

  function selectSide(next: DemoSide) {
    if (next === side) return;
    focusNext(next === 'participant' && participantView === 'interview' ? 'choices' : 'heading');
    setSide(next);
  }

  function selectPlace(place: Place) {
    focusNext('heading');
    setResearcher({ place, number: null, tracedTurn: null });
    setSide('researcher');
  }

  function openInterview(number: number, tracedTurn: number | null = null) {
    focusNext(tracedTurn === null ? 'heading' : 'evidence');
    setResearcher({ place: 'interviews', number, tracedTurn });
    setSide('researcher');
  }

  function takeInterview() {
    if (run) showParticipant('interview', 'choices');
    else showParticipant('consent');
  }

  function clearKept() {
    setStudy((current) => ({
      ...current,
      interviews: current.interviews.filter((interview) => interview.number !== visitor),
    }));
    if (workspace.memoDrafts[visitor]) draftMemo(visitor, '');
  }

  function startInterview() {
    if (kept) clearKept();
    // Consent starts a new interview in the language just chosen; an earlier one, kept or open, is replaced.
    setRun(startRun(script, language, guide));
    showParticipant('interview', 'choices');
  }

  function record(interview: DemoInterview) {
    setStudy((current) => ({
      ...current,
      interviews: [...current.interviews.filter((entry) => entry.number !== visitor), interview]
        .sort((a, b) => a.number - b.number),
    }));
    setRun(null);
  }

  function chooseAnswer(choice: DemoChoice) {
    if (!run) return;
    const next = answerRun(script, run, choice, guide);
    if (next.exchanges.length === QUESTION_COUNT) {
      record(keepRun(script, next, 'concluded', readingModel));
      showParticipant('complete', 'kept-reading');
    } else {
      focusNext('choices');
      setRun(next);
    }
  }

  function finishEarly() {
    if (!run) return;
    record(keepRun(script, run, 'finished', readingModel));
    showParticipant('thank-you');
  }

  function deleteAnswers() {
    setRun(null);
    clearKept();
    showParticipant('deleted');
  }

  function replay() {
    clearKept();
    setRun(startRun(script, language, guide));
    showParticipant('interview', 'choices');
  }

  function loadSample() {
    record(sampleRun(script, language, guide, readingModel));
    setParticipantView('complete');
    changeWorkspace('search', '');
    focusNext('participant-row');
  }

  function updateInterview(number: number, edit: (interview: DemoInterview) => DemoInterview) {
    setStudy((current) => ({
      ...current,
      interviews: current.interviews.map((interview) => interview.number === number ? edit(interview) : interview),
    }));
  }

  function toggleSuggestion(number: number, turn: number) {
    updateInterview(number, (interview) => ({
      ...interview,
      passages: interview.passages.map((passage) => passage.source === 'model' && passage.turn === turn
        ? { ...passage, kept: !passage.kept }
        : passage),
    }));
  }

  function importSampleTranscript() {
    const sample = script.sampleImport;
    setStudy((current) => {
      if (current.interviews.some((interview) => interview.number === sample.number)) return current;
      return {
        ...current,
        interviews: [...current.interviews, importedInterview(sample)].sort((a, b) => a.number - b.number),
      };
    });
  }

  function readImported(current: DemoStudy, predicate: (interview: DemoInterview) => boolean): DemoStudy {
    let changed = false;
    const readingMeta = readingMetaFromModel(current.savedProtocol.models.reading);
    const interviews = current.interviews.map((interview) => {
      if (
        !predicate(interview)
        || interview.source !== 'imported'
        || interview.number !== script.sampleImport.number
        || interview.reading
      ) {
        return interview;
      }
      changed = true;
      return {
        ...interview,
        reading: script.sampleImport.primaryReading,
        readingMeta,
        passages: [...interview.passages, script.sampleImport.suggestedPassage],
      };
    });
    return changed ? { ...current, interviews } : current;
  }

  function runInterviewReading(number: number) {
    setStudy((current) => readImported(current, (interview) => interview.number === number));
  }

  function runUnreadReadings() {
    setStudy((current) => readImported(current, () => true));
  }

  function runContrastingReading(number: number) {
    setStudy((current) => {
      const target = current.interviews.find((interview) => interview.number === number);
      if (!target || target.contrastingReading) return current;
      const contrasting = contrastingReadingFor(script, target);
      if (!contrasting) return current;
      return {
        ...current,
        interviews: current.interviews.map((interview) =>
          interview.number === number ? { ...interview, contrastingReading: contrasting } : interview,
        ),
      };
    });
  }

  function promoteCodeToCodebook(code: string) {
    const trimmed = code.trim();
    if (!trimmed) return;
    const at = Date.now();
    setStudy((current) => {
      if (current.protocol.codebook.some((entry) => entry.trim() === trimmed)) return current;
      const nextCodebook = [...current.protocol.codebook, trimmed];
      const nextSavedCodebook = current.savedProtocol.codebook.some((entry) => entry.trim() === trimmed)
        ? current.savedProtocol.codebook
        : [...current.savedProtocol.codebook, trimmed];
      return {
        ...current,
        protocol: { ...current.protocol, codebook: nextCodebook },
        savedProtocol: { ...current.savedProtocol, codebook: nextSavedCodebook },
        version: { number: current.version.number + 1, at },
      };
    });
  }

  function jumpToProtocolStage(stage: DemoInterviewStage) {
    changeWorkspace('interviewStage', stage);
    selectPlace('interview-protocol');
  }

  function jumpToAnalysisStage(stage: DemoAnalysisStage) {
    changeWorkspace('analysisStage', stage);
    selectPlace('analysis-protocol');
  }

  function addMemo(number: number, text: string) {
    const at = Date.now();
    updateInterview(number, (interview) => ({ ...interview, memos: [...interview.memos, { text, at }] }));
    draftMemo(number, '');
  }

  function changeProtocol(protocol: DemoProtocol) {
    setStudy((current) => ({ ...current, protocol }));
  }

  function saveVersion(place?: 'interview-protocol' | 'analysis-protocol') {
    const at = Date.now();
    setStudy((current) => ({
      ...current,
      savedProtocol: current.protocol,
      version: { number: current.version.number + 1, at },
    }));
    if (place === 'interview-protocol') {
      changeWorkspace('interviewStage', null);
    } else if (place === 'analysis-protocol') {
      changeWorkspace('analysisStage', null);
    }
  }

  function toggleCollection() {
    setStudy((current) => ({ ...current, collecting: !current.collecting }));
  }

  function createLink() {
    setStudy((current) => ({ ...current, links: { added: current.links.added + 1, showingLatest: true } }));
  }

  function dismissLink() {
    setStudy((current) => ({ ...current, links: { ...current.links, showingLatest: false } }));
  }

  /** Everything back to how the demo opens, on the study given; a different study starts from nothing. */
  function restart(next: DemoScript, view: ParticipantView, nextSide: DemoSide) {
    setScript(next);
    setStudy(INITIAL_STUDIES.get(next)!);
    setLanguage(DEFAULT_LANGUAGE);
    setRun(null);
    setResearcher(OVERVIEW);
    setWorkspace(INITIAL_WORKSPACE);
    setTheme('paper');
    focusNext('heading');
    setParticipantView(view);
    setSide(nextSide);
  }

  /** Files, open on the transcripts at the visitor's interview. */
  function openTranscripts() {
    focusNext('file-visitor');
    changeWorkspace('file', 'transcripts.md');
    setResearcher({ place: 'files', number: null, tracedTurn: null });
    setSide('researcher');
  }

  return {
    script,
    study,
    side,
    theme,
    kept,
    researcher,
    workspace,
    participant: { view: participantView, run, language },
    canReset: study !== initial || workspace !== INITIAL_WORKSPACE || side !== 'participant' || participantView !== 'choose'
      || researcher.place !== 'overview' || theme !== 'paper',
    selectSide,
    selectPlace,
    openInterview,
    takeInterview,
    openConsent: () => showParticipant('consent'),
    startInterview,
    chooseAnswer,
    answerInOwnWords: (text: string) => chooseAnswer(ownAnswer(text)),
    chooseStudy: (next: DemoScript) => restart(next, 'consent', 'participant'),
    openAsResearcher: () => restart(TEACHERS, 'consent', 'researcher'),
    openTranscripts,
    finishEarly,
    deleteAnswers,
    showThankYou: () => showParticipant('thank-you'),
    setLanguage,
    replay,
    loadSample,
    toggleSuggestion,
    importSampleTranscript,
    runInterviewReading,
    runUnreadReadings,
    runContrastingReading,
    promoteCodeToCodebook,
    jumpToProtocolStage,
    jumpToAnalysisStage,
    addMemo,
    draftMemo,
    changeWorkspace,
    changeProtocol,
    saveVersion,
    toggleCollection,
    createLink,
    dismissLink,
    setTheme,
    reset: () => restart(DEMO_SCRIPTS[0], 'choose', 'participant'),
  };
}

export type DemoSession = ReturnType<typeof useDemo>;
