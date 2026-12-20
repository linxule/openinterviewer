import { describe, expect, it } from 'vitest';
import {
  applyAnalysisProtocol,
  applyInterviewProtocol,
  applyStudyFraming,
  canonicalValue,
  extractAnalysisProtocol,
  extractInterviewProtocol,
  extractStudyFraming,
  isLiveInterviewConfigured,
  sameAnalysisProtocol,
  sameInterviewProtocol,
  sameRenderedConsentPages,
  sameStudyFraming,
} from '@/lib/protocol/slices';
import { startingProtocol } from '@/lib/protocol/startingTexts';
import { validateProtocol } from '@/lib/protocol/validate';
import { makeProtocol } from '../../fixtures/protocol';

function makeStartingStudy(researchQuestion = '') {
  return startingProtocol({
    name: 'Handover field study',
    researchQuestion,
    languages: ['en'],
    model: { provider: 'gemini', model: 'gemini-4-neon' },
    readingLanguage: 'en',
  });
}

describe('protocol slices', () => {
  it('partitions Protocol cleanly across StudyFraming, InterviewProtocolSlice, and AnalysisProtocolSlice', () => {
    const source = makeProtocol({
      ground: 'cobalt',
      parentStudyId: 'parent-study-1',
      researcherContact: 'pi@example.edu',
      interviewerVoice: 'provider',
      stimulus: {
        title: 'Shift handover board',
        task: 'Assign two tasks',
        source: { kind: 'html', stimulusId: 'stim-1', sha256: 'a'.repeat(64), observeInteractions: true },
      },
      reading: {
        focus: 'Trace unspoken coordination rules.',
        language: 'fr',
        codebook: [{ id: 'code-1', label: 'Quiet workaround', definition: 'Unlogged fix', addedBy: 'person-1' }],
      },
      models: {
        interview: { provider: 'gemini', model: 'gemini-4-carbon' },
        reading: { provider: 'claude', model: 'claude-sonnet-5' },
        crossCase: { provider: 'openai', model: 'gpt-6' },
        explore: { provider: 'openrouter', model: 'anthropic/claude-sonnet-5' },
      },
    });

    const framing = extractStudyFraming(source);
    const interview = extractInterviewProtocol(source);
    const analysis = extractAnalysisProtocol(source);

    // Mutating extracted slices does not mutate source protocol.
    framing.topicAreas.push('Mutated');
    interview.guide[0] = { id: 'mutated', kind: 'opening', text: 'Mutated', probes: [] };
    analysis.reading.codebook.push({ id: 'code-2', label: 'Mutated', addedBy: 'person-2' });
    expect(source.topicAreas).toHaveLength(2);
    expect(source.guide[0].id).toBe('opening');
    expect(source.reading.codebook).toHaveLength(1);

    // Reapplying clean extracts onto an unrelated protocol reproduces source byte-for-byte.
    const blank = makeStartingStudy();
    const rebuilt = applyAnalysisProtocol(
      applyInterviewProtocol(
        applyStudyFraming(blank, extractStudyFraming(source)),
        extractInterviewProtocol(source),
      ),
      extractAnalysisProtocol(source),
    );
    const validatedSource = validateProtocol(source);
    const validatedRebuilt = validateProtocol(rebuilt);
    expect(validatedSource.ok && validatedRebuilt.ok).toBe(true);
    if (!validatedSource.ok || !validatedRebuilt.ok) throw new Error('expected valid protocols');
    expect(canonicalValue(validatedRebuilt.protocol)).toEqual(canonicalValue(validatedSource.protocol));
  });

  it('normalizes optional UI states when checking slice equality and refuses malformed inputs safely', () => {
    const base = makeStartingStudy('How do clinicians hand over urgent cases?');
    const extractedInterview = extractInterviewProtocol(base);

    expect(
      sameInterviewProtocol(extractedInterview, {
        ...extractedInterview,
        stimulus: null,
        interviewerVoice: 'off',
        researcherContact: '   ',
        thankYou: { ...extractedInterview.thankYou, fr: 'Dropped unoffered language' },
      }),
    ).toBe(true);

    expect(
      sameStudyFraming(extractStudyFraming(base), {
        ...extractStudyFraming(base),
        ground: undefined,
      }),
    ).toBe(true);

    expect(
      sameAnalysisProtocol(extractAnalysisProtocol(base), {
        ...extractAnalysisProtocol(base),
      }),
    ).toBe(true);

    // Clearing optional properties via apply* removes them from the merged protocol.
    const withOptionals = {
      ...base,
      ground: 'teal' as const,
      parentStudyId: 'study-0',
      researcherContact: 'team@example.edu',
      interviewerVoice: 'device' as const,
      stimulus: {
        title: 'Proto',
        task: 'Use it',
        source: { kind: 'url' as const, url: 'https://proto.example.edu/app' },
      },
    };
    const cleared = applyInterviewProtocol(
      applyStudyFraming(withOptionals, {
        name: 'Renamed',
        researchQuestion: '',
        description: '',
        topicAreas: [],
      }),
      {
        ...extractedInterview,
        stimulus: null,
        interviewerVoice: 'off',
        researcherContact: '',
      },
    );
    expect(cleared.ground).toBeUndefined();
    expect(cleared.parentStudyId).toBeUndefined();
    expect(cleared.stimulus).toBeUndefined();
    expect(cleared.researcherContact).toBe('');
    const validatedCleared = validateProtocol(cleared);
    expect(validatedCleared.ok && validatedCleared.protocol.researcherContact).toBeUndefined();

    // Malformed inputs never throw.
    expect(sameStudyFraming(null as never, extractStudyFraming(base))).toBe(false);
    expect(sameInterviewProtocol({} as never, extractedInterview)).toBe(false);
    expect(sameAnalysisProtocol({ reading: null } as never, extractAnalysisProtocol(base))).toBe(false);
  });

  it('detects rendered consent page changes independently of guide and codebook edits', () => {
    const v1 = makeProtocol();
    const codebookEdited = applyAnalysisProtocol(v1, {
      ...extractAnalysisProtocol(v1),
      reading: {
        ...v1.reading,
        codebook: [{ id: 'c1', label: 'Escalation', addedBy: 'person-1' }],
      },
    });
    const guideEdited = applyInterviewProtocol(v1, {
      ...extractInterviewProtocol(v1),
      guide: [{ id: 'q1', kind: 'question', text: 'New question?', probes: [] }],
      thankYou: { en: 'Updated thank you.', fr: 'Merci beaucoup.' },
    });
    expect(sameRenderedConsentPages(v1, codebookEdited)).toBe(true);
    expect(sameRenderedConsentPages(v1, guideEdited)).toBe(true);

    const renamed = applyStudyFraming(v1, { ...extractStudyFraming(v1), name: 'New consent heading' });
    expect(sameRenderedConsentPages(v1, renamed)).toBe(false);

    const blockEdited = applyInterviewProtocol(v1, {
      ...extractInterviewProtocol(v1),
      consent: {
        ...v1.consent,
        blocks: [{ text: { en: 'Updated clause.', fr: 'Clause mise à jour.' } }],
      },
    });
    expect(sameRenderedConsentPages(v1, blockEdited)).toBe(false);
  });

  it('distinguishes documented-only transcript studies from live AI interview configurations', () => {
    const documented = makeStartingStudy('');
    expect(isLiveInterviewConfigured(documented)).toBe(false);
    expect(isLiveInterviewConfigured(documented, true)).toBe(true);

    // Editing framing (including adding/changing researchQuestion later on Overview), guide, stimulus, and codebook keeps live false.
    const framedAndGuided = applyAnalysisProtocol(
      applyInterviewProtocol(
        applyStudyFraming(documented, {
          name: 'Hospital ward transcripts',
          ground: 'forest',
          researchQuestion: 'How do charge nurses negotiate bed handovers?',
          description: 'Offline audio transcripts imported from ward interviews.',
          topicAreas: ['Bed capacity', 'Escalation'],
        }),
        {
          ...extractInterviewProtocol(documented),
          guide: [
            { id: 'q1', kind: 'question', text: 'Walk me through the 7am handover.', probes: ['Who spoke first?'] },
          ],
          stimulus: {
            title: 'Ward sheet',
            task: 'Review bed map',
            source: { kind: 'url', url: 'https://ward.example.edu/sheet' },
          },
        },
      ),
      {
        reading: {
          focus: 'Code bed-allocation negotiations.',
          language: 'en',
          codebook: [{ id: 'c1', label: 'Bed hold', addedBy: 'person-1' }],
        },
        models: {
          reading: { provider: 'claude', model: 'claude-sonnet-5' },
          crossCase: { provider: 'claude', model: 'claude-sonnet-5' },
          explore: { provider: 'claude', model: 'claude-sonnet-5' },
        },
      },
    );
    expect(isLiveInterviewConfigured(framedAndGuided)).toBe(false);

    // Also stays false when created with an initial RQ and later reframed to a refined RQ.
    const createdWithRq = makeStartingStudy('Initial question?');
    const reframedRq = applyStudyFraming(createdWithRq, {
      ...extractStudyFraming(createdWithRq),
      researchQuestion: 'Refined question after pilot?',
    });
    expect(isLiveInterviewConfigured(reframedRq)).toBe(false);

    // Customizing any live AI interviewer / participant setting turns it true.
    expect(
      isLiveInterviewConfigured({
        ...documented,
        models: {
          ...documented.models,
          interview: { provider: 'gemini', model: 'gemini-4-hydrogen' },
        },
      }),
    ).toBe(true);
    expect(
      isLiveInterviewConfigured({
        ...documented,
        models: {
          ...documented.models,
          interview: { provider: 'claude', model: 'claude-opus-5' },
        },
      }),
    ).toBe(true);
    expect(isLiveInterviewConfigured({ ...documented, voice: 'provider' })).toBe(true);
    expect(isLiveInterviewConfigured({ ...documented, interviewerVoice: 'device' })).toBe(true);
    expect(isLiveInterviewConfigured({ ...documented, unfinished: 'keep' })).toBe(true);
    expect(isLiveInterviewConfigured({ ...documented, researcherContact: 'pi@example.edu' })).toBe(true);
    expect(isLiveInterviewConfigured({ ...documented, conversationReasoning: 'medium' })).toBe(true);
    expect(
      isLiveInterviewConfigured({
        ...documented,
        models: {
          ...documented.models,
          interview: { ...documented.models.interview, effort: 'high' },
        },
      }),
    ).toBe(true);
    expect(
      isLiveInterviewConfigured({
        ...documented,
        instructions: [{ title: 'Manner', text: 'Ask for concrete incidents only.' }],
      }),
    ).toBe(true);
    expect(isLiveInterviewConfigured(makeProtocol())).toBe(true);
  });

  it('tracks ModelChoice.effort across interview and analysis slice comparison and application', () => {
    const base = makeStartingStudy('How do engineers debug?');
    const ivLow = extractInterviewProtocol(base);
    const ivHigh = { ...ivLow, model: { ...ivLow.model, effort: 'high' as const } };
    expect(sameInterviewProtocol(ivLow, ivHigh)).toBe(false);

    const appliedIv = applyInterviewProtocol(base, ivHigh);
    expect(appliedIv.models.interview.effort).toBe('high');
    expect(appliedIv.conversationReasoning).toBe('high');

    const anBase = extractAnalysisProtocol(base);
    const anImplicitMedium = {
      ...anBase,
      models: {
        ...anBase.models,
        reading: { provider: anBase.models.reading.provider, model: anBase.models.reading.model },
      },
    };
    expect(sameAnalysisProtocol(anBase, anImplicitMedium)).toBe(true);

    const anXhigh = {
      ...anBase,
      models: {
        ...anBase.models,
        reading: { ...anBase.models.reading, effort: 'xhigh' as const },
      },
    };
    expect(sameAnalysisProtocol(anBase, anXhigh)).toBe(false);
    expect(applyAnalysisProtocol(base, anXhigh).models.reading.effort).toBe('xhigh');
  });
});
