import { useState } from 'react';
import type { Place } from '@/components/ui';
import { SEEDED_INTERVIEWS } from './interviews';
import { answerMaya, keepMaya, MAYA_NUMBER, QUESTION_COUNT, sampleMaya, startMaya, type DemoChoice, type MayaRun } from './maya';
import type { DemoFile } from './previewFiles';
import type { DemoInterview, DemoStudy } from './records';
import { DEMO_DATE, INITIAL_PROTOCOL, type DemoLanguage, type DemoProtocol } from './study';

export type DemoSide = 'participant' | 'researcher';
export type ParticipantView = 'intro' | 'consent' | 'interview' | 'complete' | 'thank-you' | 'deleted';
export type DemoFocus = 'heading' | 'choices' | 'complete' | 'maya-row' | 'evidence';
export type DemoBlockList = 'consent' | 'guide';

interface WorkspaceView {
  search: string;
  file: DemoFile;
  protocolLanguage: DemoLanguage;
  editor: { list: DemoBlockList; index: number } | null;
  codeDraft: string;
  memoDrafts: Record<number, string | undefined>;
}

const INITIAL_STUDY: DemoStudy = {
  protocol: INITIAL_PROTOCOL,
  version: { number: 1, at: DEMO_DATE },
  collecting: true,
  links: { added: 0, showingLatest: false },
  interviews: SEEDED_INTERVIEWS,
};

const OVERVIEW = { place: 'overview', number: null, tracedTurn: null } as const;
const DEFAULT_LANGUAGE = INITIAL_PROTOCOL.languages[0];
const INITIAL_WORKSPACE: WorkspaceView = {
  search: '',
  file: 'transcripts.md',
  protocolLanguage: DEFAULT_LANGUAGE,
  editor: null,
  codeDraft: '',
  memoDrafts: {},
};

export function useDemo(focusNext: (to: DemoFocus) => void) {
  const [study, setStudy] = useState(INITIAL_STUDY);
  const [side, setSide] = useState<DemoSide>('participant');
  const [participantView, setParticipantView] = useState<ParticipantView>('intro');
  const [run, setRun] = useState<MayaRun | null>(null);
  const [language, setLanguage] = useState<DemoLanguage>(DEFAULT_LANGUAGE);
  const [researcher, setResearcher] = useState<{ place: Place; number: number | null; tracedTurn: number | null }>(OVERVIEW);
  const [workspace, setWorkspace] = useState(INITIAL_WORKSPACE);
  const [theme, setTheme] = useState<'paper' | 'night'>('paper');

  const maya = study.interviews.find((interview) => interview.number === MAYA_NUMBER);
  const guide = study.protocol.topicGuide;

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

  function takeMaya() {
    if (run) showParticipant('interview', 'choices');
    else showParticipant('consent');
  }

  function clearMaya() {
    setStudy((current) => ({
      ...current,
      interviews: current.interviews.filter((interview) => interview.number !== MAYA_NUMBER),
    }));
    if (workspace.memoDrafts[MAYA_NUMBER]) draftMemo(MAYA_NUMBER, '');
  }

  function startInterview() {
    if (maya) clearMaya();
    setRun(run ? { ...run, language } : startMaya(language, guide));
    showParticipant('interview', 'choices');
  }

  function recordMaya(interview: DemoInterview) {
    setStudy((current) => ({
      ...current,
      interviews: [...current.interviews.filter((entry) => entry.number !== MAYA_NUMBER), interview],
    }));
    setRun(null);
  }

  function chooseAnswer(choice: DemoChoice) {
    if (!run) return;
    const next = answerMaya(run, choice, guide);
    if (next.exchanges.length === QUESTION_COUNT) {
      recordMaya(keepMaya(next, 'concluded'));
      showParticipant('complete', 'complete');
    } else {
      focusNext('choices');
      setRun(next);
    }
  }

  function finishEarly() {
    if (!run) return;
    recordMaya(keepMaya(run, 'finished'));
    showParticipant('thank-you');
  }

  function deleteAnswers() {
    setRun(null);
    clearMaya();
    showParticipant('deleted');
  }

  function replay() {
    clearMaya();
    setRun(startMaya(language, guide));
    showParticipant('interview', 'choices');
  }

  function loadSample() {
    recordMaya(sampleMaya(language, guide));
    setParticipantView('complete');
    changeWorkspace('search', '');
    focusNext('maya-row');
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

  function addMemo(number: number, text: string) {
    const at = Date.now();
    updateInterview(number, (interview) => ({ ...interview, memos: [...interview.memos, { text, at }] }));
    draftMemo(number, '');
  }

  function changeProtocol(protocol: DemoProtocol) {
    setStudy((current) => ({ ...current, protocol }));
  }

  function saveVersion() {
    const at = Date.now();
    setStudy((current) => ({ ...current, version: { number: current.version.number + 1, at } }));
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

  function reset() {
    setStudy(INITIAL_STUDY);
    setLanguage(DEFAULT_LANGUAGE);
    setRun(null);
    setResearcher(OVERVIEW);
    setWorkspace(INITIAL_WORKSPACE);
    setTheme('paper');
    showParticipant('intro');
  }

  return {
    study,
    side,
    theme,
    maya,
    researcher,
    workspace,
    participant: { view: participantView, run, language },
    canReset: study !== INITIAL_STUDY || workspace !== INITIAL_WORKSPACE || side !== 'participant' || participantView !== 'intro'
      || researcher.place !== 'overview' || theme !== 'paper',
    selectSide,
    selectPlace,
    openInterview,
    takeMaya,
    openConsent: () => showParticipant('consent'),
    startInterview,
    chooseAnswer,
    finishEarly,
    deleteAnswers,
    showThankYou: () => showParticipant('thank-you'),
    setLanguage,
    replay,
    loadSample,
    toggleSuggestion,
    addMemo,
    draftMemo,
    changeWorkspace,
    changeProtocol,
    saveVersion,
    toggleCollection,
    createLink,
    dismissLink,
    toggleTheme: () => setTheme((current) => current === 'paper' ? 'night' : 'paper'),
    reset,
  };
}

export type DemoSession = ReturnType<typeof useDemo>;
