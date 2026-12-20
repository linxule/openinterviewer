import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DEMO_FILES, previewFile } from '@/components/demo/previewFiles';
import { DEFAULT_READING_META, importedInterview, type DemoContrastingReading, type DemoInterview } from '@/components/demo/records';
import { answerRun, contrastingReadingFor, inOwnWords, keepRun, ownAnswer, runChoices, startRun } from '@/components/demo/run';
import { DEMO_SCRIPTS } from '@/components/demo/scripts';
import { READING_LISTS } from '@/components/demo/scripts/readingLists';
import { TEACHERS } from '@/components/demo/scripts/teachers';
import { DEMO_MODELS } from '@/components/demo/study';
import { useDemo, type DemoFocus } from '@/components/demo/useDemo';

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] === '"') {
      let value = '';
      i += 1;
      while (i < line.length) {
        if (line[i] === '"' && line[i + 1] === '"') {
          value += '"';
          i += 2;
        } else if (line[i] === '"') {
          i += 1;
          break;
        } else {
          value += line[i];
          i += 1;
        }
      }
      cells.push(value);
      if (line[i] === ',') i += 1;
    } else {
      const next = line.indexOf(',', i);
      if (next === -1) {
        cells.push(line.slice(i));
        break;
      }
      cells.push(line.slice(i, next));
      i = next + 1;
    }
  }
  return cells;
}

function parseCsv(csv: string): string[][] {
  return csv.trimEnd().split('\r\n').map(parseCsvLine);
}

function expectParticipantTurn(interview: DemoInterview, turn: number, context: string) {
  const entry = interview.turns[turn - 1];
  expect(entry, `${context}: turn ${turn} exists`).toBeDefined();
  expect(entry.speaker, `${context}: turn ${turn} is participant`).toBe('participant');
}

function expectHonestContrast(contrast: DemoContrastingReading, context: string) {
  expect(contrast.provider, context).toBe('claude');
  expect(contrast.model, context).toBe('claude-sonnet-5-5');
  expect(contrast.effort, context).toBe('high');
  const prose = [contrast.theme, contrast.summary, contrast.interpretation, contrast.markedReason].join(' ');
  expect(prose, `${context}: Law-11 neutral wording`).not.toMatch(
    /\b(better|noticed more|more accurate|superior|outperform|deeper than|missed)\b/i,
  );
}

describe('demo v6.10 in-memory state', () => {
  it('initializes per-job analysis models and renders each independently in analysis-protocol.md', () => {
    expect(DEMO_MODELS).toEqual({
      interview: { provider: 'gemini', name: 'gemini-4-hydrogen', reasoning: 'low' },
      reading: { provider: 'gemini', name: 'gemini-4-hydrogen', reasoning: 'medium' },
      crossCase: { provider: 'gemini', name: 'gemini-4-hydrogen', reasoning: 'medium' },
      explore: { provider: 'gemini', name: 'gemini-4-hydrogen', reasoning: 'medium' },
    });

    const { result } = renderHook(() => useDemo(vi.fn()));
    act(() => {
      result.current.openAsResearcher();
    });
    act(() => {
      result.current.changeProtocol({
        ...result.current.study.protocol,
        models: {
          ...result.current.study.protocol.models,
          reading: { provider: 'gemini', name: 'gemini-4-neon', reasoning: 'high' },
          crossCase: { provider: 'claude', name: 'claude-sonnet-5-5', reasoning: 'xhigh' },
          explore: { provider: 'openai', name: 'gpt-6.2-sol', reasoning: 'low' },
        },
      });
    });

    const doc = previewFile('analysis-protocol.md', result.current.script, result.current.study);
    expect(doc).toContain('- Reading model: gemini:gemini-4-neon (high reasoning)');
    expect(doc).toContain('- Comparison model: claude:claude-sonnet-5-5 (xhigh reasoning)');
    expect(doc).toContain('- Explore model: openai:gpt-6.2-sol (low reasoning)');
  });

  it('aligns every seeded, visitor, imported, contrasting, and corpus-question citation to a participant turn across both scripts', () => {
    for (const script of DEMO_SCRIPTS) {
      // Seeded interviews 1..3
      expect(script.interviews.map((item) => item.number)).toEqual([1, 2, 3]);
      for (const interview of script.interviews) {
        expect(interview.source).toBe('live');
        expect(interview.readingMeta).toEqual(DEFAULT_READING_META);
        expect(interview.reading).toBeDefined();
        expectParticipantTurn(interview, interview.reading!.evidenceTurn, `${script.id} #${interview.number} primary`);
        for (const passage of interview.passages) {
          expectParticipantTurn(interview, passage.turn, `${script.id} #${interview.number} passage`);
        }

        const contrast = script.seededContrastingReadings[interview.number];
        expect(contrast, `${script.id} #${interview.number} contrasting`).toBeDefined();
        expectHonestContrast(contrast, `${script.id} #${interview.number}`);
        expectParticipantTurn(interview, contrast.evidenceTurn, `${script.id} #${interview.number} contrast evidence`);
        expectParticipantTurn(interview, contrast.markedTurn, `${script.id} #${interview.number} contrast marked`);
      }

      // Every visitor #4 branch and every choice combination
      for (const first of script.firstChoices) {
        const afterFirst = answerRun(script, startRun(script, 'en', script.protocol.topicGuide), first, script.protocol.topicGuide);
        for (const second of runChoices(script, afterFirst)) {
          const afterSecond = answerRun(script, afterFirst, second, script.protocol.topicGuide);
          for (const third of runChoices(script, afterSecond)) {
            const afterThird = answerRun(script, afterSecond, third, script.protocol.topicGuide);
            const kept = keepRun(script, afterThird, 'concluded', script.protocol.models.reading);
            const label = `${script.id} ${first.id}/${second.id}/${third.id}`;
            expect(kept.source, label).toBe('live');
            expect(kept.readingMeta, label).toEqual(DEFAULT_READING_META);
            expect(inOwnWords(script, kept), label).toBe(false);
            expectParticipantTurn(kept, kept.reading!.evidenceTurn, `${label} primary`);
            for (const passage of kept.passages) {
              expectParticipantTurn(kept, passage.turn, `${label} passage`);
            }

            const contrast = contrastingReadingFor(script, kept);
            expect(contrast, `${label} contrasting`).toBeDefined();
            expectHonestContrast(contrast!, label);
            expectParticipantTurn(kept, contrast!.evidenceTurn, `${label} contrast evidence`);
            expectParticipantTurn(kept, contrast!.markedTurn, `${label} contrast marked`);

            for (const finding of script.findings) {
              const turn = finding.participantTurn(kept);
              if (turn !== undefined) expectParticipantTurn(kept, turn, `${label} finding ${finding.id}`);
            }
            for (const q of script.transcriptQuestions) {
              const citation = q.visitorCitation?.(kept);
              if (citation) expectParticipantTurn(kept, citation.turn, `${label} question ${q.id}`);
            }
          }

          // Own-words turn 6 must disable contrasting reading and never cite turn 6 in corpus Q&A.
          const ownRun = answerRun(script, afterSecond, ownAnswer('Custom participant words.'), script.protocol.topicGuide);
          const ownKept = keepRun(script, ownRun, 'concluded', script.protocol.models.reading);
          expect(inOwnWords(script, ownKept)).toBe(true);
          expect(contrastingReadingFor(script, ownKept)).toBeUndefined();
          for (const q of script.transcriptQuestions) {
            const citation = q.visitorCitation?.(ownKept);
            if (citation) {
              expect(citation.turn).not.toBe(6);
              expectParticipantTurn(ownKept, citation.turn, `${script.id} own-words question ${q.id}`);
            }
          }

          // Early finish after 2 answers has no turn 6 and must disable contrasting reading.
          const earlyKept = keepRun(script, afterSecond, 'finished', script.protocol.models.reading);
          expect(contrastingReadingFor(script, earlyKept)).toBeUndefined();
          for (const q of script.transcriptQuestions) {
            const citation = q.visitorCitation?.(earlyKept);
            if (citation) {
              expect(citation.turn).not.toBe(6);
              expectParticipantTurn(earlyKept, citation.turn, `${script.id} early-finish question ${q.id}`);
            }
          }
        }
      }

      // Sample imported Interview #5
      const { sampleImport } = script;
      expect(sampleImport.number).toBe(5);
      expect(sampleImport.exchanges).toHaveLength(3);
      expect(script.protocol.codebook).not.toContain(sampleImport.suggestedPassage.code);
      expect(sampleImport.suggestedPassage.source).toBe('model');
      expect(sampleImport.suggestedPassage.kept).toBe(false);
      const imported = importedInterview(sampleImport);
      expect(imported.source).toBe('imported');
      expect(imported.sourceFile).toBe(sampleImport.sourceFile);
      expect(imported.reading).toBeUndefined();
      expect(imported.readingMeta).toBeUndefined();
      expect(imported.contrastingReading).toBeUndefined();
      expect('primaryReading' in imported).toBe(false);
      expect('suggestedPassage' in imported).toBe(false);
      expect(imported.passages).toEqual([]);
      expectParticipantTurn(imported, sampleImport.suggestedPassage.turn, `${script.id} #5 suggested`);
      expectParticipantTurn(imported, sampleImport.primaryReading.evidenceTurn, `${script.id} #5 primary`);
      expectHonestContrast(sampleImport.contrastingReading, `${script.id} #5`);
      expectParticipantTurn(imported, sampleImport.contrastingReading.evidenceTurn, `${script.id} #5 contrast evidence`);
      expectParticipantTurn(imported, sampleImport.contrastingReading.markedTurn, `${script.id} #5 contrast marked`);

      // Two fixed pre-written corpus questions with valid participant-turn citations
      expect(script.transcriptQuestions).toHaveLength(2);
      for (const question of script.transcriptQuestions) {
        expect(question.seedCitations.length).toBeGreaterThan(0);
        for (const citation of question.seedCitations) {
          const seeded = script.interviews.find((entry) => entry.number === citation.number);
          expect(seeded, `${script.id} ${question.id} seed #${citation.number}`).toBeDefined();
          expectParticipantTurn(seeded!, citation.turn, `${script.id} ${question.id} seed #${citation.number}`);
        }
        if (question.importedCitation) {
          expectParticipantTurn(imported, question.importedCitation.turn, `${script.id} ${question.id} #5`);
        }
      }
    }

    // Study-specific sampleImport contracts from the brief
    expect(TEACHERS.sampleImport).toMatchObject({
      number: 5,
      participant: 'English department chair',
      sourceFile: 'dept-chair-interview.docx',
      reference: 'b47c1e93',
      suggestedPassage: { source: 'model', turn: 6, code: 'Department norm', kept: false },
    });
    expect(READING_LISTS.sampleImport).toMatchObject({
      number: 5,
      participant: 'Newsletter editor',
      sourceFile: 'newsletter-editor.docx',
      reference: '8d2f4a19',
      suggestedPassage: { source: 'model', turn: 6, code: 'Intent at save time', kept: false },
    });
  });

  it('imports sample #5 idempotently, preserves interview ordering with #4, and runs readings with current model metadata', () => {
    const { result } = renderHook(() => useDemo(vi.fn()));
    act(() => {
      result.current.openAsResearcher();
    });

    // Import #5 before #4 exists
    act(() => {
      result.current.importSampleTranscript();
    });
    expect(result.current.study.interviews.map((item) => item.number)).toEqual([1, 2, 3, 5]);
    const importedBefore = result.current.study.interviews.find((item) => item.number === 5)!;
    expect(importedBefore).toMatchObject({
      number: 5,
      participant: 'English department chair',
      source: 'imported',
      sourceFile: 'dept-chair-interview.docx',
      reference: 'b47c1e93',
      passages: [],
      memos: [],
    });
    expect(importedBefore.reading).toBeUndefined();
    expect(importedBefore.readingMeta).toBeUndefined();
    expect(importedBefore.contrastingReading).toBeUndefined();
    expect(importedBefore.turns).toHaveLength(6);

    // Calling import again is a strict no-op (same study reference)
    const studyAfterFirstImport = result.current.study;
    act(() => {
      result.current.importSampleTranscript();
    });
    expect(result.current.study).toBe(studyAfterFirstImport);

    // Contrasting reading is unavailable on #5 before primary reading is attached
    act(() => {
      result.current.runContrastingReading(5);
    });
    expect(result.current.study).toBe(studyAfterFirstImport);

    // Completing visitor #4 inserts #4 in numeric order ahead of #5
    act(() => {
      result.current.loadSample();
    });
    expect(result.current.study.interviews.map((item) => item.number)).toEqual([1, 2, 3, 4, 5]);

    // Saving a new reading model before running #5's reading captures the saved model & effort
    act(() => {
      result.current.changeProtocol({
        ...result.current.study.protocol,
        models: {
          ...result.current.study.protocol.models,
          reading: { provider: 'claude', name: 'claude-opus-5-5', reasoning: 'high' },
        },
      });
    });
    act(() => {
      result.current.saveVersion('analysis-protocol');
    });
    act(() => {
      result.current.runInterviewReading(5);
    });

    const readImported = result.current.study.interviews.find((item) => item.number === 5)!;
    expect(readImported.reading).toEqual(TEACHERS.sampleImport.primaryReading);
    expect(readImported.readingMeta).toEqual({
      provider: 'claude',
      model: 'claude-opus-5-5',
      effort: 'high',
    });
    expect(readImported.passages).toEqual([TEACHERS.sampleImport.suggestedPassage]);

    // Running reading again is idempotent (no duplicate suggestedPassage)
    const studyAfterReading = result.current.study;
    act(() => {
      result.current.runInterviewReading(5);
      result.current.runUnreadReadings();
    });
    expect(result.current.study).toBe(studyAfterReading);

    // Later protocol changes do not alter already-recorded readingMeta
    act(() => {
      result.current.changeProtocol({
        ...result.current.study.protocol,
        models: {
          ...result.current.study.protocol.models,
          reading: { provider: 'gemini', name: 'gemini-4-hydrogen', reasoning: 'low' },
        },
      });
    });
    expect(result.current.study.interviews.find((item) => item.number === 5)!.readingMeta).toEqual({
      provider: 'claude',
      model: 'claude-opus-5-5',
      effort: 'high',
    });
  });

  it('records a reading under the saved version’s reading model, never an unsaved draft', () => {
    const { result } = renderHook(() => useDemo(vi.fn()));
    act(() => {
      result.current.openAsResearcher();
    });
    act(() => {
      result.current.changeProtocol({
        ...result.current.study.protocol,
        models: {
          ...result.current.study.protocol.models,
          reading: { provider: 'claude', name: 'claude-opus-5-5', reasoning: 'high' },
        },
      });
    });
    act(() => {
      result.current.importSampleTranscript();
      result.current.loadSample();
    });
    act(() => {
      result.current.runUnreadReadings();
    });
    const byNumber = (number: number) => result.current.study.interviews.find((item) => item.number === number)!;
    expect(byNumber(4).readingMeta).toEqual(DEFAULT_READING_META);
    expect(byNumber(5).readingMeta).toEqual(DEFAULT_READING_META);
  });

  it('reads unread imported transcripts via runUnreadReadings without touching early-finished live #4', () => {
    const { result } = renderHook(() => useDemo(vi.fn()));
    act(() => {
      result.current.chooseStudy(READING_LISTS);
    });
    act(() => {
      result.current.startInterview();
    });
    act(() => {
      result.current.chooseAnswer(READING_LISTS.firstChoices[0]);
    });
    act(() => {
      result.current.finishEarly();
    });
    act(() => {
      result.current.importSampleTranscript();
    });

    expect(result.current.study.interviews.find((item) => item.number === 4)!.reading).toBeUndefined();
    expect(result.current.study.interviews.find((item) => item.number === 5)!.reading).toBeUndefined();

    act(() => {
      result.current.runUnreadReadings();
    });

    // #4 stays unread (ended early after 1 answer); #5 gets primaryReading + suggestedPassage
    expect(result.current.study.interviews.find((item) => item.number === 4)!.reading).toBeUndefined();
    const fifth = result.current.study.interviews.find((item) => item.number === 5)!;
    expect(fifth.reading).toEqual(READING_LISTS.sampleImport.primaryReading);
    expect(fifth.readingMeta).toEqual(DEFAULT_READING_META);
    expect(fifth.passages).toEqual([READING_LISTS.sampleImport.suggestedPassage]);
  });

  it('attaches contrasting readings on scripted interviews and refuses them on own-words #4', () => {
    const { result } = renderHook(() => useDemo(vi.fn()));
    act(() => {
      result.current.openAsResearcher();
    });

    // Seeded #1 and #3
    act(() => {
      result.current.runContrastingReading(1);
    });
    expect(result.current.study.interviews.find((item) => item.number === 1)!.contrastingReading)
      .toEqual(TEACHERS.seededContrastingReadings[1]);

    // Imported #5 after reading
    act(() => {
      result.current.importSampleTranscript();
      result.current.runInterviewReading(5);
      result.current.runContrastingReading(5);
    });
    expect(result.current.study.interviews.find((item) => item.number === 5)!.contrastingReading)
      .toEqual(TEACHERS.sampleImport.contrastingReading);

    // Visitor #4 concluded with scripted choices gets branch contrasting reading
    act(() => {
      result.current.loadSample();
    });
    act(() => {
      result.current.runContrastingReading(4);
    });
    expect(result.current.study.interviews.find((item) => item.number === 4)!.contrastingReading)
      .toEqual(TEACHERS.branches.planning.contrastingReading);

    // Replaying #4 with own words on turn 6 disables contrasting reading
    act(() => {
      result.current.replay();
    });
    act(() => {
      result.current.chooseAnswer(TEACHERS.firstChoices[0]);
    });
    act(() => {
      result.current.chooseAnswer(TEACHERS.branches.planning.secondChoices[0]);
    });
    act(() => {
      result.current.answerInOwnWords('My own classroom boundary.');
    });
    const studyWithOwnWords = result.current.study;
    act(() => {
      result.current.runContrastingReading(4);
    });
    expect(result.current.study).toBe(studyWithOwnWords);
    expect(result.current.study.interviews.find((item) => item.number === 4)!.contrastingReading).toBeUndefined();
  });

  it('keeps promoteCodeToCodebook explicit and completely separate from toggleSuggestion', () => {
    const { result } = renderHook(() => useDemo(vi.fn()));
    act(() => {
      result.current.chooseStudy(READING_LISTS);
    });
    act(() => {
      result.current.loadSample();
    });

    expect(result.current.study.version.number).toBe(1);
    expect(result.current.study.protocol.codebook).not.toContain('Intent at save time');

    // Keep / Undo keep must not alter codebook or version
    act(() => {
      result.current.toggleSuggestion(4, 6);
    });
    expect(result.current.study.version.number).toBe(1);
    expect(result.current.study.protocol.codebook).not.toContain('Intent at save time');
    expect(result.current.study.savedProtocol.codebook).not.toContain('Intent at save time');

    // Blank / whitespace code is ignored
    const beforePromote = result.current.study;
    act(() => {
      result.current.promoteCodeToCodebook('   ');
    });
    expect(result.current.study).toBe(beforePromote);

    // Explicit promotion trims, appends to protocol & savedProtocol, and bumps version
    act(() => {
      result.current.promoteCodeToCodebook('  Intent at save time  ');
    });
    expect(result.current.study.version.number).toBe(2);
    expect(result.current.study.protocol.codebook).toContain('Intent at save time');
    expect(result.current.study.savedProtocol.codebook).toContain('Intent at save time');
    expect(previewFile('analysis-protocol.md', result.current.script, result.current.study))
      .toContain('**Intent at save time**');

    // Promoting an already-present code is a no-op (no duplicate, no version bump)
    const afterPromote = result.current.study;
    act(() => {
      result.current.promoteCodeToCodebook('Intent at save time');
    });
    expect(result.current.study).toBe(afterPromote);
    expect(result.current.study.version.number).toBe(2);
  });

  it('supports openAsResearcher, protocol/analysis stage jumps, corpus Q&A workspace, and clean reset', () => {
    const focusNext = vi.fn<(to: DemoFocus) => void>();
    const { result } = renderHook(() => useDemo(focusNext));

    // Initial state is untouched and cannot reset
    expect(result.current.canReset).toBe(false);
    expect(result.current.workspace.analysisMode).toBe('compare');
    expect(result.current.workspace.askedQuestionId).toBeNull();

    // openAsResearcher opens TEACHERS at Overview on researcher side, with consent ready on participant side
    act(() => {
      result.current.chooseStudy(READING_LISTS);
    });
    focusNext.mockClear();
    act(() => {
      result.current.openAsResearcher();
    });
    expect(result.current.script).toBe(TEACHERS);
    expect(result.current.side).toBe('researcher');
    expect(result.current.participant.view).toBe('consent');
    expect(result.current.researcher).toEqual({ place: 'overview', number: null, tracedTurn: null });
    expect(result.current.canReset).toBe(true);
    expect(focusNext).toHaveBeenLastCalledWith('heading');

    // Stage jump helpers switch side, place, stage, and focus heading
    focusNext.mockClear();
    act(() => {
      result.current.selectSide('participant');
    });
    focusNext.mockClear();
    act(() => {
      result.current.jumpToProtocolStage('consent');
    });
    expect(result.current.side).toBe('researcher');
    expect(result.current.researcher).toEqual({ place: 'interview-protocol', number: null, tracedTurn: null });
    expect(result.current.workspace.interviewStage).toBe('consent');
    expect(focusNext).toHaveBeenLastCalledWith('heading');

    focusNext.mockClear();
    act(() => {
      result.current.jumpToAnalysisStage('models');
    });
    expect(result.current.side).toBe('researcher');
    expect(result.current.researcher).toEqual({ place: 'analysis-protocol', number: null, tracedTurn: null });
    expect(result.current.workspace.analysisStage).toBe('models');
    expect(focusNext).toHaveBeenLastCalledWith('heading');

    // Corpus Q&A workspace controls
    act(() => {
      result.current.changeWorkspace('analysisMode', 'ask');
      result.current.changeWorkspace('askedQuestionId', TEACHERS.transcriptQuestions[0].id);
    });
    expect(result.current.workspace.analysisMode).toBe('ask');
    expect(result.current.workspace.askedQuestionId).toBe(TEACHERS.transcriptQuestions[0].id);

    // Reset restores initial chooser and workspace cleanly
    act(() => {
      result.current.reset();
    });
    expect(result.current.canReset).toBe(false);
    expect(result.current.side).toBe('participant');
    expect(result.current.participant.view).toBe('choose');
    expect(result.current.workspace.analysisMode).toBe('compare');
    expect(result.current.workspace.askedQuestionId).toBeNull();
    expect(result.current.study.interviews).toHaveLength(3);
    expect(result.current.study.version.number).toBe(1);
  });

  it('exports readings.csv right after interviews.csv with primary and contrasting reading rows', () => {
    expect(DEMO_FILES).toEqual([
      'transcripts.md',
      'interview-protocol.md',
      'analysis-protocol.md',
      'interviews.csv',
      'readings.csv',
      'passages.csv',
      'study.json',
      'consent-en.md',
    ]);

    const { result } = renderHook(() => useDemo(vi.fn()));
    act(() => {
      result.current.openAsResearcher();
    });
    act(() => {
      result.current.importSampleTranscript();
    });

    // Unread imported #5 has no row in readings.csv yet (only seeded 1..3)
    const initialRows = parseCsv(previewFile('readings.csv', result.current.script, result.current.study));
    expect(initialRows[0]).toEqual([
      'interview',
      'reference',
      'source',
      'requested_provider',
      'requested_model',
      'requested_effort',
      'theme',
      'evidence_turn',
    ]);
    expect(initialRows.slice(1)).toHaveLength(3);
    expect(initialRows[1]).toEqual([
      '1',
      'a51f0c37',
      'live',
      'gemini',
      'gemini-4-hydrogen',
      'medium',
      'Fast to write, slow to trust',
      '4',
    ]);

    // Save reading effort as xhigh, run reading on #5, then attach contrasting reading on #1 and #5
    act(() => {
      result.current.changeProtocol({
        ...result.current.study.protocol,
        models: {
          ...result.current.study.protocol.models,
          reading: { provider: 'gemini', name: 'gemini-4-hydrogen', reasoning: 'xhigh' },
        },
      });
    });
    act(() => {
      result.current.saveVersion('analysis-protocol');
    });
    act(() => {
      result.current.runInterviewReading(5);
      result.current.runContrastingReading(1);
      result.current.runContrastingReading(5);
    });

    const rows = parseCsv(previewFile('readings.csv', result.current.script, result.current.study)).slice(1);
    expect(rows).toEqual([
      ['1', 'a51f0c37', 'live', 'gemini', 'gemini-4-hydrogen', 'medium', 'Fast to write, slow to trust', '4'],
      ['1', 'a51f0c37', 'live', 'claude', 'claude-sonnet-5-5', 'high', 'Drafting speed paired with personal sign-off', '6'],
      ['2', 'e8240b6d', 'live', 'gemini', 'gemini-4-hydrogen', 'medium', 'An invented source changed the assessment', '4'],
      ['3', '1d9a6e42', 'live', 'gemini', 'gemini-4-hydrogen', 'medium', 'Suggested sources need a catalog', '4'],
      ['5', 'b47c1e93', 'imported', 'gemini', 'gemini-4-hydrogen', 'xhigh', 'One hallway needed shared habits, not one rule', '4'],
      ['5', 'b47c1e93', 'imported', 'claude', 'claude-sonnet-5-5', 'high', 'Assignment-level expectations replace blanket policy', '6'],
    ]);
  });
});
