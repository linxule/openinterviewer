// Synthetic provider payloads shared by the Cloudflare artifact server, the
// restart runner and browser specs.
export const ANSWER = 'I keep a short project note so I remember why I saved the document.';
export const GREETING = 'Tell me how you return to a saved research document.';
export const FOLLOWUP = 'Is there anything else you want to add about how you use those notes?';
export const CLOSING = 'Thank you. That completes our conversation.';
export const INSIGHT = 'Project notes preserve the reason for saving.';
export const UNSAID = 'I never write anything down about a document.';
export const EXPLORATION_TEXT = 'A provisional context-keeper archetype is supported, but these interviews do not establish three distinct archetypes.';

export const OPENING_TURN = {
  next: 'continue',
  text: GREETING,
  asks: null,
  covered: [],
  revisit: [],
  profile: [],
};

export const CONTINUE_TURN = {
  next: 'continue',
  text: FOLLOWUP,
  asks: null,
  covered: [],
  revisit: [],
  profile: [],
};

export const CLOSING_TURN = {
  next: 'end',
  text: CLOSING,
  asks: null,
  covered: [],
  revisit: [],
  profile: [],
};

export const READING = {
  summary: INSIGHT,
  passages: [{
    turn: 2,
    quote: ANSWER,
    codeId: null,
    proposedCode: 'Remembering context',
    reason: 'Describes why the note is kept.',
  }],
};

export const COMPARISON = {
  patterns: [{
    heading: 'Remembering context',
    centralIdea: 'Context notes help participants resume work.',
    supporting: ['1.1', '2.1'],
    challenging: [],
  }],
  divergences: [],
  limitations: ['Two short synthetic interviews only.'],
};

export const EXPLORATION = {
  answer: EXPLORATION_TEXT,
  findings: [{
    heading: 'Keeping the reason for saving',
    interpretation: 'The participant describes retaining context. This is an interpretation of a recorded behavior, not population prevalence.',
    supporting: [{ interviewIndex: 1, turnIndex: 2, quote: ANSWER }],
    challenging: [{ interviewIndex: 1, turnIndex: 2, quote: UNSAID }],
    uncertain: [{ interviewIndex: 1, turnIndex: 1, quote: GREETING }],
  }],
  limitations: ['The selected transcripts cannot support claims about participants whose profile values are unknown.'],
};

export const FOLLOWUP_STUDY = {
  name: 'Follow-up on context notes',
  researchQuestion: 'When do researchers write context notes during active projects?',
  guide: ['Walk me through the last note you wrote when saving a source.'],
  rationale: 'Follows up on how notes preserve saving context.',
};
