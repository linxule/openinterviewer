// The 6.0 Worker-to-object methods: each one's input and its closed reply.
// Portable: routes, the storage client and the object read the same shapes.
// Every reply also has `held`, `unavailable` and `invalid` (malformed input); every researcher method also
// has `forbidden` (a member without the role) and `not-found` (no membership,
// or nothing there: the project's existence is not revealed). A shape only the
// object sees, such as a link's digested id, lives in cloudflare/workspace/rpcTypes.ts.

import type { Ground } from '@/lib/protocol/ground';
import type { AIProviderType, InterviewerVoiceMode, StoredAggregateSynthesis, StoredInterview, VoiceInputMode } from '@/types';
import type { ExplorationAnswer } from '@/lib/exploration/types';
import type { InterviewLanguage } from '@/lib/i18n/languages';
import type { Action } from '../people/actions';
import type { Actor, Membership, Person, ProjectRole } from '@/lib/people/types';
import type { Code, ModelChoice, Protocol, ProtocolStimulus, StudyRevision } from '@/lib/protocol/types';
import type { AnalysisProtocolSlice, InterviewProtocolSlice, StudyFraming } from '@/lib/protocol/slices';
import type { ConsentPageView } from '@/lib/protocol/consentPage';
import type { Execution, ImportedTurn, Interview, Session, SessionEnd, Turn } from '@/lib/conversation/types';
import type { StimulusMilestoneEvent } from '@/lib/stimulus/bridge';
import type { StimulusImage } from '@/lib/stimulus/image';
import type {
  ComparisonGroup,
  CrossCaseReading,
  DecisionTarget,
  Memo,
  MemoTarget,
  Passage,
  PassageChange,
  PassageCode,
  PatternChange,
  Reading,
  ResearcherDecision,
  Span,
} from '@/lib/reading/types';
import type { TranscriptTurn } from '@/lib/reading/locate';
import type { CrossCaseDraft, RunSource } from '@/lib/reading/crossCase';
import type { InterviewPassages, ReadingDraft } from '@/lib/reading/passages';
import type { OperationClass, ParticipantLink, ParticipantRateLimitCounter, WorkspaceHoldReason } from './types';

// ---------- Replies every method shares ----------

export type Held = { status: 'held'; reason: WorkspaceHoldReason };
export type Unavailable = { status: 'unavailable' };
export type Forbidden = { status: 'forbidden' };
export type NotFound = { status: 'not-found' };
/** The input is not what the method takes (an address that is not an email, a blank name). Nothing was done. */
export type Invalid = { status: 'invalid' };
/** A participant, consumer or operator method's reply. */
export type Reply<T extends { status: string }> = T | Held | Unavailable | Invalid;
/** A researcher method's reply: authorization may refuse before the method runs. */
export type ResearcherReply<T extends { status: string }> = T | Forbidden | NotFound | Held | Unavailable | Invalid;
/** A participant budget charged in the same transaction as the step it admits; the client digests each key. */
export type Budget = { counters: ParticipantRateLimitCounter[] };
type Limited = { status: 'limited'; retryAfterSeconds: number };

// ---------- People and membership ----------

export type WhoAmIInput = { actor: Actor };
export type WhoAmIReply = ResearcherReply<{ status: 'person'; person: Person; memberships: Membership[] } | { status: 'unknown' }>;

export type SetNameInput = { actor: Actor; name: string; now: number };
export type SetNameReply = ResearcherReply<{ status: 'saved' }>;

export type AddMemberInput = { actor: Actor; projectId: string; email: string; role: Exclude<ProjectRole, 'owner'>; now: number };
export type AddMemberReply = ResearcherReply<{ status: 'added'; person: Person } | { status: 'already-member' }>;

export type SetRoleInput = { actor: Actor; projectId: string; personId: string; role: Exclude<ProjectRole, 'owner'> };
export type SetRoleReply = ResearcherReply<{ status: 'saved' } | { status: 'not-member' } | { status: 'is-owner' }>;

export type RemoveMemberInput = { actor: Actor; projectId: string; personId: string };
export type RemoveMemberReply = ResearcherReply<{ status: 'removed' } | { status: 'is-owner' } | { status: 'not-member' }>;

/** To an existing member; the old owner becomes "Can edit". */
export type TransferOwnershipInput = { actor: Actor; projectId: string; personId: string };
export type TransferOwnershipReply = ResearcherReply<{ status: 'transferred' } | { status: 'not-member' }>;

export type LeaveProjectInput = { actor: Actor; projectId: string };
export type LeaveProjectReply = ResearcherReply<{ status: 'left' } | { status: 'is-owner' }>;

/** An installation owner names a successor by email when the owner has gone; they do not join the project. */
export type AssignOwnerInput = { actor: Actor; projectId: string; email: string; now: number };
export type AssignOwnerReply = ResearcherReply<{ status: 'assigned'; person: Person }>;

export type SetInstallationOwnerInput = { actor: Actor; email: string; value: boolean; now: number };
export type SetInstallationOwnerReply = ResearcherReply<{ status: 'saved' } | { status: 'last-owner' }>;

export type ListInstallationOwnersInput = { actor: Actor };
export type ListInstallationOwnersReply = ResearcherReply<{ status: 'owners'; owners: Person[] }>;

export type ReadSampleStatusInput = { actor: Actor };
export type ReadSampleStatusReply = ResearcherReply<
  | { status: 'sample'; loaded: false }
  | { status: 'sample'; loaded: true; projectId: string; studyId: string; studyName: string }
>;

export type SeedSampleStudyInput = { actor: Actor; now: number };
export type SeedSampleStudyReply = ResearcherReply<
  | { status: 'seeded'; projectId: string; studyId: string }
  | { status: 'already-seeded' }
>;

export type ClearSampleStudyInput = { actor: Actor; now: number };
export type ClearSampleStudyReply = ResearcherReply<
  | { status: 'cleared' }
  | { status: 'has-participant-data' }
>;

/** Operator only, and only while no installation owner exists. */
export type BootstrapOwnerInput = { email: string; now: number };
export type BootstrapOwnerReply = Reply<{ status: 'created'; person: Person } | { status: 'already-bootstrapped' }>;

// ---------- Projects ----------

export type ProjectView = {
  id: string;
  name: string;
  /** Null only on an upgraded installation before its first owner is bootstrapped: an owner cannot leave. */
  owner: Person | null;
  /** The actor's role; null for an installation owner who is not a member (they see the name and owner only). */
  role: ProjectRole | null;
  createdAt: number;
  updatedAt: number;
};

export type ListProjectsInput = { actor: Actor };
export type ListProjectsReply = ResearcherReply<{ status: 'projects'; projects: ProjectView[] }>;

/** An installation owner creates a project and becomes its owner. */
export type CreateProjectInput = { actor: Actor; name: string; now: number };
export type CreateProjectReply = ResearcherReply<{ status: 'created'; project: ProjectView }>;

export type RenameProjectInput = { actor: Actor; projectId: string; name: string; now: number };
export type RenameProjectReply = ResearcherReply<{ status: 'renamed'; project: ProjectView }>;

/** Only an empty project: the owner deletes or moves its studies first. */
export type DeleteProjectInput = { actor: Actor; projectId: string; now: number };
export type DeleteProjectReply = ResearcherReply<{ status: 'deleted' } | { status: 'not-empty'; studies: number }>;

/** The owner here, with write in the destination. */
export type MoveStudyInput = { actor: Actor; studyId: string; projectId: string; now: number };
export type MoveStudyReply = ResearcherReply<{ status: 'moved' }>;

export type ListMembersInput = { actor: Actor; projectId: string };
export type ListMembersReply = ResearcherReply<{ status: 'members'; members: { person: Person; role: ProjectRole }[] }>;

// ---------- Studies and versions ----------

export type Collecting = 'open' | 'paused';

export type StudyView = {
  id: string;
  projectId: string;
  /** The current revision. */
  revision: number;
  collecting: Collecting;
  createdAt: number;
  updatedAt: number;
};

export type StudySummary = StudyView & {
  name: string;
  /** The study's colour, from `studyGround`. */
  ground: Ground;
  /** Kept interviews. */
  interviews: number;
  /** Sessions open now, at any revision. */
  inProgress: number;
};

/**
 * A reply that carries a person's id (an author, a creator, whoever changed
 * something) carries `people`: exactly the people those ids name, from
 * `peopleByIds`. A screen never makes a second read to show a name.
 */
export type ListStudiesInput = { actor: Actor; projectId: string; now: number };
export type ListStudiesReply = ResearcherReply<{ status: 'studies'; studies: StudySummary[] }>;

export type ReadStudyInput = { actor: Actor; studyId: string };
export type ReadStudyReply = ResearcherReply<{ status: 'found'; study: StudyView; current: StudyRevision; people: Person[] }>;

/** A version's protocol as it was saved. */
export type ReadRevisionInput = { actor: Actor; studyId: string; revision: number };
export type ReadRevisionReply = ResearcherReply<{ status: 'found'; revision: StudyRevision; people: Person[] }>;

export type RevisionSummary = {
  revision: number;
  createdAt: number;
  createdBy: StudyRevision['createdBy'];
  /** Kept interviews that ran under it. */
  interviews: number;
  /** Sessions open now under it. */
  inProgress: number;
  /** Whether this version changed the interview protocol slice relative to its predecessor (`true` on the first version). */
  interviewChanged?: boolean;
  /** Whether this version changed any rendered consent page relative to its predecessor (`true` on the first version). */
  consentChanged?: boolean;
};
export type ListRevisionsInput = { actor: Actor; studyId: string; now: number };
export type ListRevisionsReply = ResearcherReply<{ status: 'revisions'; revisions: RevisionSummary[]; people: Person[] }>;

/**
 * Creates a study at `revision = 1` with `startingProtocol` defaults and
 * `collecting` defaulting to `'paused'`.
 * Deploy skew:
 * - New Worker -> Old DO: Old DO lacks `createStudy`, so `durableObject.ts`
 *   maps the missing method deterministically to `unavailable` without half-writing.
 * - Old Worker -> New DO: Old Worker does not call `createStudy`.
 */
export type CreateStudyInput = {
  actor: Actor;
  projectId: string;
  studyId: string;
  name: string;
  ground?: Ground;
  researchQuestion?: string;
  description?: string;
  collecting?: Collecting;
  idempotencyKey: string;
  now: number;
};
export type CreateStudyReply = ResearcherReply<
  | { status: 'created'; studyId: string; revision: 1 }
  | { status: 'stale'; current: StudyRevision; people: Person[] }
  | { status: 'key-reused' }
>;

export type SliceSaveReply = ResearcherReply<
  | { status: 'saved'; revision: number; current: StudyRevision; people: Person[] }
  | { status: 'stale'; current: StudyRevision; people: Person[] }
  | { status: 'key-reused' }
>;

/**
 * Scoped slice-CAS saves (`saveStudyFraming`, `saveInterviewProtocol`,
 * `saveAnalysisProtocol`). Each compares only its own slice against `base`,
 * merges onto `current.protocol`, validates, and appends the next revision.
 * Deploy skew:
 * - New Worker -> New/Old DO: `saveInterviewProtocol` and `saveAnalysisProtocol` try `*V9` first; on
 *   missing-method from an older DO, legacy-effort slices (`interview` in `'low' | 'medium'`, `analysis`
 *   models all `'medium'`) fall back to unversioned `saveInterviewProtocol` / `saveAnalysisProtocol`
 *   while non-legacy efforts fail closed with `unavailable`.
 * - Old Worker -> New DO: Unversioned `saveInterviewProtocol` and `saveAnalysisProtocol` strip unknown
 *   model `effort` fields and fail closed with `unavailable` if the current revision's target slice holds
 *   non-legacy V9 efforts.
 */
export type SaveStudyFramingInput = {
  actor: Actor;
  studyId: string;
  base: StudyFraming;
  framing: StudyFraming;
  idempotencyKey: string;
  now: number;
};
export type SaveStudyFramingReply = SliceSaveReply;

export type SaveInterviewProtocolInput = {
  actor: Actor;
  studyId: string;
  base: InterviewProtocolSlice;
  interview: InterviewProtocolSlice;
  idempotencyKey: string;
  now: number;
};
export type SaveInterviewProtocolReply = SliceSaveReply;

export type SaveAnalysisProtocolInput = {
  actor: Actor;
  studyId: string;
  base: AnalysisProtocolSlice;
  analysis: AnalysisProtocolSlice;
  idempotencyKey: string;
  now: number;
};
export type SaveAnalysisProtocolReply = SliceSaveReply;

/**
 * Creating a study is saving its first version (`expectedRevision: 0`) in a project.
 * Deploy skew:
 * - New Worker -> New/Old DO: `saveRevision` tries `saveRevisionV9` first so a New DO can set, update, and
 *   clear non-legacy thinking efforts (`conversationReasoning` outside `'low' | 'medium'`, non-`medium`
 *   analysis `models.*.effort`). On missing-method, saves carrying non-legacy V9 efforts fail closed with
 *   `unavailable`; legacy-effort saves fall back to `saveRevisionV8` (failing closed on Old 6.4/6.5 DO if
 *   6.6 fields are present), then `saveRevisionV7` for stimulus studies, then `saveRevision`.
 * - Old Worker -> New DO: `saveRevision` and `saveRevisionV7` fail closed with `unavailable` when the current
 *   revision holds 6.6 or V9 fields; `saveRevisionV8` fails closed with `unavailable` when the current
 *   revision holds V9 fields.
 */
export type SaveRevisionInput = { actor: Actor; studyId: string; protocol: Protocol; idempotencyKey: string; now: number } & (
  | { expectedRevision: 0; projectId: string }
  | { expectedRevision: number }
);
export type SaveRevisionReply = ResearcherReply<
  | { status: 'saved'; revision: number }
  /** Someone else saved first; `current` carries its author for the "someone else saved" screen. */
  | { status: 'stale'; current: StudyRevision; people: Person[] }
  | { status: 'key-reused' }
>;

export type PutStudyStimulusInput = {
  actor: Actor;
  studyId: string;
  html: string;
  now: number;
};
export type PutStudyStimulusReply = ResearcherReply<
  | { status: 'stored'; stimulusId: string; sha256: string; byteLength: number }
  | { status: 'too-large' }
>;

export type ReadStudyStimulusInput = {
  actor: Actor;
  studyId: string;
  stimulusId: string;
};
export type ReadStudyStimulusReply = ResearcherReply<{
  status: 'found';
  stimulusId: string;
  html: string;
  sha256: string;
  byteLength: number;
  createdAt: number;
  createdBy: string;
}>;

/** Owner only; removes everyone's work at once. */
export type DeleteStudyInput = { actor: Actor; studyId: string; now: number };
export type DeleteStudyReply = ResearcherReply<{ status: 'deleted' }>;

export type SetCollectingInput = { actor: Actor; studyId: string; collecting: Collecting; now: number };
export type SetCollectingReply = ResearcherReply<{ status: 'set' }>;

/**
 * Counts only: there is no register of live sessions. `byRevision` holds the
 * versions with an interview in progress, newest first, each with its own
 * setting: an interview ended now is kept or deleted by its version's.
 */
export type CountInProgressInput = { actor: Actor; studyId: string; now: number };
export type CountInProgressReply = ResearcherReply<{
  status: 'counted';
  open: number;
  byRevision: { revision: number; open: number; unfinished: Protocol['unfinished'] }[];
}>;

/** Acts on the sessions open when it runs, whatever count the page showed. */
export type EndInProgressInput = { actor: Actor; studyId: string; now: number };
export type EndInProgressReply = ResearcherReply<{ status: 'ended'; ended: number; kept: number; deleted: number }>;

// ---------- Links ----------

/**
 * The client mints the code; the object stores only its digest. The route
 * builds the address from `code` and the installation's public origin, and
 * the browser receives that address in place of the code. A link can be made
 * while the study is paused: it opens when the study does.
 */
export type CreateLinkInput = { actor: Actor; studyId: string; label: string; expiresAt: number | null; now: number };
export type CreateLinkReply = ResearcherReply<
  | { status: 'created'; link: ParticipantLink; code: string }
  | { status: 'quota-exceeded' }
>;

export type LinkListItem = ParticipantLink & {
  /** Kept interviews that came through the link. */
  interviews: number;
};

export type ListLinksInput = { actor: Actor; studyId: string; now: number; cursor?: string };
export type ListLinksReply = ResearcherReply<{
  status: 'links';
  links: LinkListItem[];
  /** More links remain: ask again with this as `cursor`. */
  nextCursor?: string;
}>;

/** Ends the link's open sessions as `link-revoked`. */
export type RevokeLinkInput = { actor: Actor; linkId: string; now: number };
export type RevokeLinkReply = ResearcherReply<{ status: 'revoked'; ended: number; kept: number }>;

// ---------- Interviews ----------

export type InterviewReadingStatus = 'ready' | 'running' | 'failed' | 'none';

export type InterviewListItem = Interview & {
  /** When it ended (6.0) or was saved (5.x). */
  completedAt: number;
  revision?: number | null;
  link?: { id: string; label: string } | null;
  readingStatus?: InterviewReadingStatus;
};

export type ListInterviewsInput = { actor: Actor; studyId: string; cursor?: string };
export type ListInterviewsReply = ResearcherReply<{
  status: 'interviews';
  interviews: InterviewListItem[];
  /** More interviews remain: ask again with this as `cursor`. */
  nextCursor?: string;
}>;

/**
 * A 6.0 interview's words are its session's turns; a 5.x interview keeps the
 * record it was saved with. `unreadable` is a 5.x record whose stored text is
 * not a record at all: the page says so, search skips it, nothing fails.
 */
export type Transcript =
  | { kind: 'turns'; revision: number; language: InterviewLanguage; turns: Turn[] }
  | {
      kind: 'imported';
      language: InterviewLanguage;
      turns: ImportedTurn[];
      importedAt: number;
      importedBy: string;
      conductedAt: number | null;
      sourceLabel: string | null;
    }
  | { kind: 'v5'; record: StoredInterview }
  | { kind: 'unreadable' };

export type ImportInterviewTurnInput = {
  role: 'interviewer' | 'participant';
  text: string;
  speaker?: string | null;
  offsetMs?: number | null;
};

export type ImportInterviewInput = {
  actor: Actor;
  studyId: string;
  idempotencyKey: string;
  language: InterviewLanguage;
  turns: ImportInterviewTurnInput[];
  conductedAt?: number | null;
  sourceLabel?: string | null;
  now: number;
};

export type ImportInterviewReply = ResearcherReply<
  | { status: 'imported'; interview: InterviewListItem; replayed: boolean }
  | { status: 'key-reused' }
>;

/**
 * Words in a study's transcripts, a page of interviews at a time in number
 * order. A number or a reference is matched from `listInterviews`, not here.
 * The words are one phrase of at most `MAX_SEARCH_CHARS`, matched whatever
 * its case and spacing. Every match is returned and nothing picks one;
 * matches in one position do not overlap ("very very" is found once in
 * "very very very").
 */
export type SearchInterviewsInput = { actor: Actor; studyId: string; words: string; afterNumber?: number };
/**
 * One place the words were said. `start` and `end` are offsets into the
 * stored turn. The object cuts the excerpt: the found words as stored, the
 * turn's words on each side of them, and whether the turn goes on beyond
 * either side, so a screen shows it without knowing how it was cut.
 */
export type SearchMatch = {
  number: number;
  turn: number;
  role: Turn['role'];
  start: number;
  end: number;
  excerpt: { before: string; found: string; after: string; cutBefore: boolean; cutAfter: boolean };
};
export type SearchInterviewsReply = ResearcherReply<{
  status: 'matches';
  matches: SearchMatch[];
  /** More interviews remain: ask again with this as `afterNumber`. */
  next?: number;
}>;

export type ReadInterviewInput = { actor: Actor; studyId: string; number: number };
/**
 * Deploy skew:
 * - New Worker -> Old DO: Old DO replies `{ status: 'found', interview, transcript }` without `people`;
 *   `durableObject.ts` normalizes missing `people` to `[]` (an Old DO holds no imported interviews).
 * - Old Worker -> New DO: Old Worker accepts `{ status: 'found' }` and ignores the extra `people` property.
 */
export type ReadInterviewReply = ResearcherReply<{
  status: 'found';
  interview: InterviewListItem;
  transcript: Transcript;
  people: Person[];
}>;

/** Writes a fence; cancels its runs; deletes its turns, passages, memos and run sources. Its number is not reused. */
export type DeleteInterviewInput = { actor: Actor; interviewId: string; now: number };
export type DeleteInterviewReply = ResearcherReply<{ status: 'deleted' }>;

/** An interview's readings (every generation), its passages (each person's once, and each reading's) and the decisions on them. */
export type ListReadingsInput = { actor: Actor; interviewId: string };
export type ListReadingsReply = ResearcherReply<{
  status: 'readings';
  /** `execution` and `completedAt` are null until the run completes: "Reading by <model>, 2 Dec". */
  readings: Array<Reading & {
    generation: number;
    specRevision: number;
    state: RunState;
    model?: ModelChoice;
    execution: Execution | null;
    completedAt: number | null;
  }>;
  passages: Passage[];
  decisions: ResearcherDecision[];
  people: Person[];
}>;

export type CrossCaseSourcePassage = {
  id: string;
  interviewId: string;
  text: string;
  code: PassageCode | null;
  located?: boolean;
};

export type CrossCaseRunStatus = {
  runId: string;
  specRevision: number;
  state: Exclude<RunState, 'complete'>;
  allocatedAt: number;
  model?: ModelChoice;
  readingModel?: ModelChoice;
  groups?: Array<{ id: string; label: string; originalCount: number }>;
};

export type CrossCaseView = {
  reading: CrossCaseReading;
  sources: RunSource[];
  /** The passages the comparison read, with their words and codes as they stood when it ran. */
  passages?: CrossCaseSourcePassage[];
  specRevision: number;
  model?: ModelChoice;
  readingModel?: ModelChoice;
  groups?: Array<{ id: string; label: string; interviewIds: string[]; originalCount: number }>;
  execution?: Execution | null;
  completedAt?: number | null;
  /** Interviews the comparison read that have since been deleted. */
  deletedInterviews?: number;
};
export type ListCrossCaseReadingsInput = { actor: Actor; studyId: string };
export type ListCrossCaseReadingsReply = ResearcherReply<{
  status: 'cross-case-readings';
  readings: CrossCaseView[];
  /** Non-complete comparison runs on this study, oldest first. */
  runs?: CrossCaseRunStatus[];
  decisions: ResearcherDecision[];
  people: Person[];
}>;

// ---------- Paid analysis ----------

export type RunState = 'pending' | 'claimed' | 'started' | 'complete' | 'failed' | 'recovery-required' | 'cancelled';

export type RequestReadingInput = {
  actor: Actor;
  interviewId: string;
  /** The generation the page showed; another one means someone else asked first. */
  expectedGeneration: number;
  idempotencyKey: string;
  model?: ModelChoice;
  budget: Budget;
  now: number;
};
export type RequestReadingReply = ResearcherReply<
  | { status: 'accepted'; runId: string; generation: number }
  | { status: 'existing'; runId: string; generation: number }
  | { status: 'state-changed' }
  | Limited
>;

/** Each interview's model passages of its latest reading after corrections, plus every person's passage once. */
export type RequestCrossCaseInput = {
  actor: Actor;
  studyId: string;
  interviewIds: string[];
  groups?: ComparisonGroup[];
  readingModel?: ModelChoice;
  model?: ModelChoice;
  idempotencyKey: string;
  budget: Budget;
  now: number;
};
/**
 * Deploy skew for `busy`: an old object never replies `busy` (accepted by the new Worker);
 * an old Worker maps an unrecognized `busy` reply to `ambiguous` while the new object left
 * the caller's idempotency key unconsumed so a retry after completion starts cleanly.
 */
export type RequestCrossCaseReply = ResearcherReply<
  | { status: 'accepted'; runId: string }
  | { status: 'existing'; runId: string }
  | { status: 'busy' }
  | { status: 'empty' }
  | { status: 'unread-by-model'; interviewIds: string[] }
  | Limited
>;

/** The queue consumer's fence on one run, as today's analysis jobs. */
export type RunFence = { runId: string; recoveryEpoch: string; claimNonce: string; now: number };

/** What a run reads: its spec revision's protocol and what it was given. */
export type RunInput =
  | { kind: 'reading'; protocol: Protocol; interviewId: string; number: number; generation: number; transcript: TranscriptTurn[] }
  | {
      kind: 'crossCase';
      protocol: Protocol;
      studyId: string;
      interviews: InterviewPassages[];
      groups?: Array<{ id: string; label: string; interviewNumbers: number[] }>;
      readingModel?: ModelChoice;
    };

export type ClaimRunInput = RunFence & { supportsGroups?: true; supportsEffort?: true };
export type ClaimRunReply = Reply<
  | { status: 'claimed'; input: RunInput; leaseExpiresAt: number; replayed: boolean }
  | { status: 'busy' }
  | { status: 'stale' }
  | { status: 'terminal' }
  | { status: 'cancelled' }
  | NotFound
  | { status: 'corrupt' }
>;

export type StartRunInput = RunFence & { requiredRemainingMs: number };
export type StartRunReply = Reply<
  | { status: 'started'; replayed: boolean; leaseExpiresAt: number }
  | { status: 'lease-expired' }
  | { status: 'stale' }
  | { status: 'corrupt' }
>;

export type RunOutcome =
  | { kind: 'reading'; reading: ReadingDraft; execution: Execution }
  | { kind: 'crossCase'; reading: CrossCaseDraft; execution: Execution }
  | { kind: 'failed'; failureKind: 'provider' | 'invalid-response' | 'too-large' }
  | { kind: 'uncertain' };
export type SettleRunInput = RunFence & { outcome: RunOutcome };
export type SettleRunReply = Reply<
  | { status: 'written'; replayed: boolean }
  | { status: 'too-large' }
  | { status: 'lease-expired' }
  | { status: 'stale' }
  | { status: 'corrupt' }
>;

// ---------- Codes, passages, decisions, memos ----------

/** From the reader: the object writes the next version from the current one plus this code. */
export type AddCodeInput = { actor: Actor; studyId: string; label: string; definition?: string; now: number };
export type AddCodeReply = ResearcherReply<{ status: 'added'; code: Code; revision: number; people: Person[] } | { status: 'exists'; code: Code; people: Person[] }>;

/** Any kept interview, read or not; the span lies in a participant turn. */
export type AddPassageInput = { actor: Actor; interviewId: string; span: Span; code: { codeId: string } | null; now: number };
export type AddPassageReply = ResearcherReply<{ status: 'added'; passage: Passage } | { status: 'bad-span' }>;

/** A null change withdraws the decision. */
export type SetDecisionInput = { actor: Actor; expectedVersion: number; now: number } & (
  | { target: Extract<DecisionTarget, { kind: 'passage' }>; change: PassageChange | null }
  | { target: Extract<DecisionTarget, { kind: 'pattern' }>; change: PatternChange | null }
);
/** `conflict` carries the current decision with its author: "Ben changed this passage a moment ago". */
export type SetDecisionReply = ResearcherReply<{ status: 'saved'; version: number } | { status: 'conflict'; current: ResearcherDecision; people: Person[] }>;

/** With `withPassages`, an interview's memos come with the memos on its passages: one read for the interview page. */
export type ListMemosInput = { actor: Actor; studyId: string; target: MemoTarget; withPassages?: boolean };
export type ListMemosReply = ResearcherReply<{ status: 'memos'; memos: Memo[]; people: Person[] }>;

export type AddMemoInput = { actor: Actor; studyId: string; target: MemoTarget; text: string; now: number };
export type AddMemoReply = ResearcherReply<{ status: 'added'; memo: Memo } | { status: 'too-long' }>;

/** Only the author edits or deletes a memo; `expectedAt` is the edit time the page showed. */
export type EditMemoInput = { actor: Actor; memoId: string; text: string; expectedAt: number; now: number };
export type EditMemoReply = ResearcherReply<{ status: 'saved'; memo: Memo } | { status: 'conflict'; current: Memo } | { status: 'not-yours' } | { status: 'too-long' }>;

export type DeleteMemoInput = { actor: Actor; memoId: string; now: number };
export type DeleteMemoReply = ResearcherReply<{ status: 'deleted' } | { status: 'not-yours' }>;

// ---------- Export ----------

/** A reading with the run metadata recorded when it settled. */
export type ExportReading = Reading & {
  generation?: number;
  specRevision?: number;
  model?: ModelChoice;
  execution?: Execution | null;
  completedAt?: number | null;
};

/** A cross-case comparison with the run metadata recorded when it settled. */
export type ExportCrossCaseView = CrossCaseView & {
  model?: ModelChoice;
  execution?: Execution | null;
  completedAt?: number | null;
};

export type ExportStimulus = {
  id: string;
  sha256: string;
  byteLength: number;
  createdAt: number;
  createdBy: string;
  html: string;
};

export type ExportSessionStimulusEvent = StimulusMilestoneEvent & {
  forSeq: number;
  ord: number;
};

/** One kept interview with everything the export writes about it. */
export type ExportItem = {
  interview: InterviewListItem;
  /** When the participant accepted consent, if recorded. */
  acceptedAt?: number | null;
  transcript: Transcript;
  /** Stimulus milestone events recorded during a 6.0 session, ordered by `(forSeq, ord)`. */
  stimulusEvents?: ExportSessionStimulusEvent[];
  readings: ExportReading[];
  passages: Passage[];
  decisions: ResearcherDecision[];
  memos: Memo[];
};
export type ReadExportStudySectionCursor = {
  revisionAfter: number;
  crossCaseOffset: number;
  decisionOffset: number;
  memoOffset: number;
  explorationOffset: number;
  stimulusOffset?: number;
};

export type ExportItemPartCursor = {
  interviewNumber: number;
  turnOffset: number;
  readingOffset: number;
  passageOffset: number;
  decisionOffset: number;
  memoOffset: number;
};

/**
 * The study-level part: every version, the comparisons, study/code/pattern memos, and all author names.
 * Deploy skew:
 * - New Worker -> Old DO: Old DO ignores `paged`, `v7`, `verifyOnly`, and `onlyRevisions`, returning the full `found`
 *   reply (`nextCursor` undefined) or `changed` (or failing RPC -> `unavailable` -> HTTP 503 if >32 MiB).
 * - Old Worker -> New DO: Old Worker omits `paged` and `v7`, so New DO returns `unavailable` (HTTP 503) if the study
 *   exceeds 8 MiB or holds Schema 7 imported interviews / HTML stimuli an older exporter would omit or misclassify,
 *   and returns the full `found` reply otherwise.
 */
export type ReadExportStudyInput = {
  actor: Actor;
  studyId: string;
  /** When set, verifies the study's exported state still matches this snapshot and replies `changed` if not. */
  expectedSnapshot?: string;
  /** When true alongside `expectedSnapshot`, verifies the digest without resending revisions or artifacts. */
  verifyOnly?: boolean;
  /** Restricts loaded revisions to the named version numbers plus the study's current version (e.g. single consent download). */
  onlyRevisions?: number[];
  /** Signals that the caller follows `nextCursor` across bounded <=8 MiB RPC frames. */
  paged?: boolean;
  /** Signals that the caller understands Schema 7 `imported` transcripts and HTML `stimuli`. */
  v7?: boolean;
  /** Signals that the caller understands Schema 8 fields (recording offsets, reading models, comparison groups). */
  v8?: boolean;
  cursor?: ReadExportStudySectionCursor;
};
export type ReadExportStudyReply = ResearcherReply<
  | {
      status: 'found';
      /** Opaque snapshot token of this study's exported state. */
      snapshot: string;
      /** Kept interviews in this snapshot. */
      interviewCount: number;
      study: StudyView;
      revisions: StudyRevision[];
      crossCase: ExportCrossCaseView[];
      /** Decisions on cross-case patterns (`target.kind === 'pattern'`). */
      decisions: ResearcherDecision[];
      /** Study, code, and pattern memos (`target.kind` in `'study' | 'code' | 'pattern'`). */
      memos: Memo[];
      /** Pre-6.0 aggregate synthesis on an upgraded study, when present. */
      aggregate: StoredAggregateSynthesis | null;
      /** Saved Explore answers on this study, when present. */
      explorations: ExplorationAnswer[];
      /** Referenced HTML prototype stimuli attached to any saved study version. */
      stimuli?: ExportStimulus[];
      /** Names of everyone the export names as an author. */
      people: Person[];
      /** Present when `paged: true` and further study-level slices remain under the same snapshot. */
      nextCursor?: ReadExportStudySectionCursor;
    }
  | { status: 'changed' }
>;
/**
 * Interviews in number order, a bounded page at a time.
 * Deploy skew: when a single interview's descendants exceed 8 MiB, `paged: true` callers receive bounded slices
 * linked by `nextPartCursor`; an older caller without `paged: true` (or without `v7: true` on a study holding
 * imported interviews or HTML stimuli) receives `unavailable` rather than truncation or an unreadable projection.
 */
export type ReadExportInterviewsInput = {
  actor: Actor;
  studyId: string;
  cursor: number | null;
  maximum: number;
  /** When set, checks that the study's exported state still matches this snapshot before reading the page. */
  expectedSnapshot?: string;
  /** Signals that the caller reassembles oversized interviews across `nextPartCursor` slices. */
  paged?: boolean;
  /** Signals that the caller understands Schema 7 `imported` transcripts and HTML `stimuli`. */
  v7?: boolean;
  /** Signals that the caller understands Schema 8 fields (recording offsets, reading models, comparison groups). */
  v8?: boolean;
  partCursor?: ExportItemPartCursor;
};
export type ReadExportInterviewsReply = ResearcherReply<
  | {
      status: 'page';
      items: ExportItem[];
      nextCursor: number | null;
      nextPartCursor?: ExportItemPartCursor;
    }
  | { status: 'changed' }
>;

// ---------- Participant path ----------

export type EnterLinkInput = {
  code: string;
  now: number;
  /** Digests of the participant cookies the browser sent. */
  presentedSessions: string[];
};
export type EnterLinkReply = Reply<
  | {
    status: 'offered';
    linkId: string;
    studyId: string;
    revision: number;
    /** The study's colour, from `studyGround`: the participant's pages stand on it. */
    ground: Ground;
    languages: InterviewLanguage[];
    page: ConsentPageView[];
    /** The one of `presentedSessions` that is open on this link, for "Continue". */
    resumable?: { sessionDigest: string; startedAt: number };
    /**
     * The link takes no new interview, and the offer exists only because of
     * `resumable`: an interview in progress continues through a pause or an
     * expiry. The page offers "Continue" and says why nothing new can start.
     */
    closed?: 'paused' | 'expired';
  }
  | NotFound
  | { status: 'expired' }
  | { status: 'revoked' }
  | { status: 'paused' }
>;

/** `linkId`, `studyId` and `revision` come from the signed offer. */
export type StartSessionInput = {
  sessionDigest: string;
  linkId: string;
  studyId: string;
  revision: number;
  language: InterviewLanguage;
  budget: Budget;
  now: number;
};
export type StartSessionReply = Reply<
  | { status: 'started'; session: Session }
  | { status: 'already-started'; session: Session }
  | { status: 'paused' }
  | { status: 'link-inactive' }
  | Limited
>;

export type TurnRequest =
  | { kind: 'opening' }
  | { kind: 'answer'; messageId: string; text: string; stimulusEvents?: StimulusMilestoneEvent[]; stimulusImage?: StimulusImage }
  | { kind: 'ask-again'; forSeq: number; requestId: string };

/**
 * Stores the answer and the claim, then makes the paid interviewer call
 * inside the object and records its outcome; the reply waits for that record.
 */
export type BeginTurnInput = { sessionDigest: string; request: TurnRequest; budget: Budget; now: number };
export type BeginTurnReply = Reply<
  /** The turns this call wrote: the answer (when there was one) and the interviewer's reply. */
  | { status: 'recorded'; turns: Turn[]; ended?: { how: 'concluded' } }
  /** The provider refused or the reply could not be read; the answer is kept. */
  | { status: 'failed'; forSeq: number }
  /** The call may have run; the answer is kept and nothing is called again. */
  | { status: 'uncertain'; forSeq: number }
  /** This message or request already has a reply. */
  | { status: 'replay'; turns: Turn[] }
  /** A call for this session is already running, for example from another tab. */
  | { status: 'pending'; since: number }
  /** The answer is stored; only Finish is offered. */
  | { status: 'input-full' }
  /** Same message id, different text. */
  | { status: 'conflict' }
  | { status: 'too-long' }
  | { status: 'ended'; how: SessionEnd; kept: boolean }
  | NotFound
  | Limited
>;

type AlreadyEnded = { status: 'already-ended'; how: SessionEnd; kept: boolean };

export type FinishSessionInput = { sessionDigest: string; now: number };
export type FinishSessionReply = Reply<{ status: 'finished' } | AlreadyEnded | NotFound>;

/** "Leave and delete": no interview, turns deleted. */
export type LeaveSessionInput = { sessionDigest: string; now: number };
export type LeaveSessionReply = Reply<{ status: 'deleted' } | AlreadyEnded | NotFound>;

/**
 * What the participant's pages show beyond the conversation, from the
 * session's version in the session's language: the page reads it here and
 * nowhere else, open or ended.
 */
export type SessionPage = {
  /** The study's name, the page heading. */
  name: string;
  /** The study's colour, from `studyGround`: the page stands on it. */
  ground: Ground;
  language: InterviewLanguage;
  voice: VoiceInputMode;
  /** Spoken interviewer questions; absent or 'off' means silent text only. */
  interviewerVoice?: InterviewerVoiceMode;
  /** Null when the version has no thank-you text in this language. */
  thankYou: string | null;
  researcherContact?: string;
  /** Lightweight stimulus metadata for the session's pinned version; HTML content is never embedded here. */
  stimulus?: ProtocolStimulus | null;
};

export type ReadParticipantStimulusInput = {
  sessionDigest: string;
  stimulusId: string;
  now: number;
};
export type ReadParticipantStimulusReply = Reply<
  | { status: 'found'; html: string; sha256: string }
  | NotFound
>;

export type SessionStateInput = { sessionDigest: string; now: number };
export type SessionStateReply = Reply<
  | { status: 'open'; page: SessionPage; turns: Turn[]; pending?: { since: number }; uncertain?: { forSeq: number }; endsBy: number }
  /**
   * `interviewId` is the kept interview, whose short form is the participant's reference; null when nothing was kept.
   * `closing` is the interviewer's last words when the interview ended on them.
   */
  | { status: 'ended'; page: SessionPage; how: SessionEnd; interviewId: string | null; closing?: string }
  | NotFound
>;

/**
 * Today's transcription budgets and checks, keyed by session.
 * Deploy skew: `v8: true` marks a 6.6+ Worker that knows how to route `'provider'`
 * transcription over AI Gateway; an older 6.5 Worker omits `v8`, so the DO fails
 * closed with `unavailable` for `'provider'` sessions rather than misrouting audio
 * to Workers AI, while still admitting `'installation'` sessions.
 */
export type AdmitTranscriptionInput = { sessionDigest: string; budget: Budget; now: number; v8?: boolean };
export type AdmitTranscriptionReply = Reply<
  /** The language the session runs in, for the speech model. */
  | { status: 'admitted'; language: InterviewLanguage; mode?: 'installation' | 'provider'; interviewProvider?: AIProviderType }
  /** The session's version does not take voice through the installation or provider. */
  | { status: 'not-offered' }
  | Limited
  | { status: 'ended' }
  | NotFound
>;

/**
 * Spoken interviewer turn synthesis: admits an open session whose version offers
 * remote speech synthesis and charges the participant's speak budget.
 * Deploy skew: an older DO lacks `admitSpeech`, so a New Worker maps the missing
 * RPC to `ambiguous` / unavailable before calling any provider; an Old Worker never
 * calls `admitSpeech`.
 */
export type AdmitSpeechInput = { sessionDigest: string; turnSeq: number; budget: Budget; now: number };
export type AdmitSpeechReply = Reply<
  | { status: 'admitted'; text: string; language: InterviewLanguage; interviewProvider: AIProviderType }
  | { status: 'not-offered' }
  | { status: 'ended' }
  | NotFound
  | Limited
>;

// ---------- The port ----------

/** Every method's input and reply, by the name the Worker calls. */
export type MethodTypes = {
  whoAmI: { input: WhoAmIInput; reply: WhoAmIReply };
  setName: { input: SetNameInput; reply: SetNameReply };
  addMember: { input: AddMemberInput; reply: AddMemberReply };
  setRole: { input: SetRoleInput; reply: SetRoleReply };
  removeMember: { input: RemoveMemberInput; reply: RemoveMemberReply };
  transferOwnership: { input: TransferOwnershipInput; reply: TransferOwnershipReply };
  leaveProject: { input: LeaveProjectInput; reply: LeaveProjectReply };
  assignOwner: { input: AssignOwnerInput; reply: AssignOwnerReply };
  setInstallationOwner: { input: SetInstallationOwnerInput; reply: SetInstallationOwnerReply };
  listInstallationOwners: { input: ListInstallationOwnersInput; reply: ListInstallationOwnersReply };
  readSampleStatus: { input: ReadSampleStatusInput; reply: ReadSampleStatusReply };
  seedSampleStudy: { input: SeedSampleStudyInput; reply: SeedSampleStudyReply };
  clearSampleStudy: { input: ClearSampleStudyInput; reply: ClearSampleStudyReply };
  bootstrapOwner: { input: BootstrapOwnerInput; reply: BootstrapOwnerReply };
  listProjects: { input: ListProjectsInput; reply: ListProjectsReply };
  createProject: { input: CreateProjectInput; reply: CreateProjectReply };
  renameProject: { input: RenameProjectInput; reply: RenameProjectReply };
  deleteProject: { input: DeleteProjectInput; reply: DeleteProjectReply };
  moveStudy: { input: MoveStudyInput; reply: MoveStudyReply };
  listMembers: { input: ListMembersInput; reply: ListMembersReply };
  listStudies: { input: ListStudiesInput; reply: ListStudiesReply };
  readStudy: { input: ReadStudyInput; reply: ReadStudyReply };
  readRevision: { input: ReadRevisionInput; reply: ReadRevisionReply };
  listRevisions: { input: ListRevisionsInput; reply: ListRevisionsReply };
  createStudy: { input: CreateStudyInput; reply: CreateStudyReply };
  saveStudyFraming: { input: SaveStudyFramingInput; reply: SaveStudyFramingReply };
  saveInterviewProtocol: { input: SaveInterviewProtocolInput; reply: SaveInterviewProtocolReply };
  saveAnalysisProtocol: { input: SaveAnalysisProtocolInput; reply: SaveAnalysisProtocolReply };
  saveRevision: { input: SaveRevisionInput; reply: SaveRevisionReply };
  putStudyStimulus: { input: PutStudyStimulusInput; reply: PutStudyStimulusReply };
  readStudyStimulus: { input: ReadStudyStimulusInput; reply: ReadStudyStimulusReply };
  deleteStudy: { input: DeleteStudyInput; reply: DeleteStudyReply };
  setCollecting: { input: SetCollectingInput; reply: SetCollectingReply };
  countInProgress: { input: CountInProgressInput; reply: CountInProgressReply };
  endInProgress: { input: EndInProgressInput; reply: EndInProgressReply };
  createLink: { input: CreateLinkInput; reply: CreateLinkReply };
  listLinks: { input: ListLinksInput; reply: ListLinksReply };
  revokeLink: { input: RevokeLinkInput; reply: RevokeLinkReply };
  listInterviews: { input: ListInterviewsInput; reply: ListInterviewsReply };
  readInterview: { input: ReadInterviewInput; reply: ReadInterviewReply };
  importInterview: { input: ImportInterviewInput; reply: ImportInterviewReply };
  searchInterviews: { input: SearchInterviewsInput; reply: SearchInterviewsReply };
  deleteInterview: { input: DeleteInterviewInput; reply: DeleteInterviewReply };
  listReadings: { input: ListReadingsInput; reply: ListReadingsReply };
  listCrossCaseReadings: { input: ListCrossCaseReadingsInput; reply: ListCrossCaseReadingsReply };
  requestReading: { input: RequestReadingInput; reply: RequestReadingReply };
  requestCrossCase: { input: RequestCrossCaseInput; reply: RequestCrossCaseReply };
  claimRun: { input: ClaimRunInput; reply: ClaimRunReply };
  startRun: { input: StartRunInput; reply: StartRunReply };
  settleRun: { input: SettleRunInput; reply: SettleRunReply };
  addCode: { input: AddCodeInput; reply: AddCodeReply };
  addPassage: { input: AddPassageInput; reply: AddPassageReply };
  setDecision: { input: SetDecisionInput; reply: SetDecisionReply };
  listMemos: { input: ListMemosInput; reply: ListMemosReply };
  addMemo: { input: AddMemoInput; reply: AddMemoReply };
  editMemo: { input: EditMemoInput; reply: EditMemoReply };
  deleteMemo: { input: DeleteMemoInput; reply: DeleteMemoReply };
  readExportStudy: { input: ReadExportStudyInput; reply: ReadExportStudyReply };
  readExportInterviews: { input: ReadExportInterviewsInput; reply: ReadExportInterviewsReply };
  enterLink: { input: EnterLinkInput; reply: EnterLinkReply };
  startSession: { input: StartSessionInput; reply: StartSessionReply };
  beginTurn: { input: BeginTurnInput; reply: BeginTurnReply };
  finishSession: { input: FinishSessionInput; reply: FinishSessionReply };
  leaveSession: { input: LeaveSessionInput; reply: LeaveSessionReply };
  sessionState: { input: SessionStateInput; reply: SessionStateReply };
  readParticipantStimulus: { input: ReadParticipantStimulusInput; reply: ReadParticipantStimulusReply };
  admitTranscription: { input: AdmitTranscriptionInput; reply: AdmitTranscriptionReply };
  admitSpeech: { input: AdmitSpeechInput; reply: AdmitSpeechReply };
};
export type MethodName = keyof MethodTypes;
export type MethodInput<M extends MethodName> = MethodTypes[M]['input'];

type ExpectedServerFields<M extends MethodName> =
  'budget' extends keyof MethodInput<M> ? 'budget' : 'now' extends keyof MethodInput<M> ? 'now' : 'actor';

type MethodDefinition<M extends MethodName> = { writes: boolean; operationClass: OperationClass } & (
  MethodInput<M> extends { actor: Actor }
    ? { audience: 'researcher'; action: Action; rpcExposed: boolean; inject: ExpectedServerFields<M> }
      & (ExpectedServerFields<M> extends 'budget' ? { budgetOp: 'analysis' | 'aggregate' } : { budgetOp?: never })
    : { audience: 'participant' | 'consumer' | 'operator' }
);

const read = { audience: 'researcher', writes: false, operationClass: 'read', rpcExposed: true } as const;
const write = { audience: 'researcher', writes: true, operationClass: 'researcher-mutation', rpcExposed: true } as const;
const paid = { ...write, operationClass: 'researcher-ai', action: 'analyze', inject: 'budget' } as const;
const consumer = { audience: 'consumer', writes: true, operationClass: 'job-settlement' } as const;

/** Authority, maintenance gate, lost-reply policy and server-owned fields for every method on the port. */
export const METHODS = {
  whoAmI: { ...read, action: 'self', inject: 'actor' },
  setName: { ...write, action: 'self', inject: 'now' },
  addMember: { ...write, action: 'manage-project', inject: 'now' },
  setRole: { ...write, action: 'manage-project', inject: 'actor' },
  removeMember: { ...write, action: 'manage-project', inject: 'actor' },
  transferOwnership: { ...write, action: 'manage-project', inject: 'actor' },
  leaveProject: { ...write, action: 'leave', inject: 'actor' },
  assignOwner: { ...write, action: 'assign-owner', inject: 'now' },
  setInstallationOwner: { ...write, action: 'installation', inject: 'now' },
  listInstallationOwners: { ...read, action: 'installation', inject: 'actor' },
  readSampleStatus: { ...read, action: 'installation', inject: 'actor' },
  seedSampleStudy: { ...write, action: 'installation', inject: 'now' },
  clearSampleStudy: { ...write, action: 'installation', inject: 'now' },
  bootstrapOwner: { audience: 'operator', writes: true, operationClass: 'first-owner' },
  listProjects: { ...read, action: 'self', inject: 'actor' },
  createProject: { ...write, action: 'create-project', inject: 'now' },
  renameProject: { ...write, action: 'manage-project', inject: 'now' },
  deleteProject: { ...write, action: 'manage-project', inject: 'now' },
  moveStudy: { ...write, action: 'move-study', inject: 'now' },
  listMembers: { ...read, action: 'see', inject: 'actor' },
  listStudies: { ...read, action: 'see', inject: 'now' },
  readStudy: { ...read, action: 'see', inject: 'actor' },
  readRevision: { ...read, action: 'see', inject: 'actor' },
  listRevisions: { ...read, action: 'see', inject: 'now' },
  createStudy: { ...write, action: 'collect', inject: 'now' },
  saveStudyFraming: { ...write, action: 'collect', inject: 'now' },
  saveInterviewProtocol: { ...write, action: 'collect', inject: 'now' },
  saveAnalysisProtocol: { ...write, action: 'collect', inject: 'now' },
  saveRevision: { ...write, action: 'collect', inject: 'now' },
  putStudyStimulus: { ...write, action: 'collect', inject: 'now', rpcExposed: false },
  readStudyStimulus: { ...read, action: 'see', inject: 'actor', rpcExposed: false },
  deleteStudy: { ...write, action: 'delete-study', inject: 'now' },
  setCollecting: { ...write, action: 'collect', inject: 'now' },
  countInProgress: { ...read, action: 'see', inject: 'now' },
  endInProgress: { ...write, action: 'collect', inject: 'now' },
  createLink: { ...write, action: 'collect', inject: 'now' },
  listLinks: { ...read, action: 'see', inject: 'now' },
  revokeLink: { ...write, action: 'collect', inject: 'now' },
  listInterviews: { ...read, action: 'see', inject: 'actor' },
  readInterview: { ...read, action: 'see', inject: 'actor' },
  importInterview: { ...write, action: 'collect', inject: 'now' },
  searchInterviews: { ...read, action: 'see', inject: 'actor' },
  deleteInterview: { ...write, action: 'delete-interview', inject: 'now' },
  listReadings: { ...read, action: 'see', inject: 'actor' },
  listCrossCaseReadings: { ...read, action: 'see', inject: 'actor' },
  requestReading: { ...paid, budgetOp: 'analysis' },
  requestCrossCase: { ...paid, budgetOp: 'aggregate' },
  claimRun: consumer,
  startRun: consumer,
  settleRun: consumer,
  addCode: { ...write, action: 'annotate', inject: 'now' },
  addPassage: { ...write, action: 'annotate', inject: 'now' },
  setDecision: { ...write, action: 'annotate', inject: 'now' },
  listMemos: { ...read, action: 'see', inject: 'actor' },
  addMemo: { ...write, action: 'annotate', inject: 'now' },
  editMemo: { ...write, action: 'edit-own-memo', inject: 'now' },
  deleteMemo: { ...write, action: 'edit-own-memo', inject: 'now' },
  readExportStudy: { ...read, action: 'download', inject: 'actor', rpcExposed: false },
  readExportInterviews: { ...read, action: 'download', inject: 'actor', rpcExposed: false },
  enterLink: { audience: 'participant', writes: false, operationClass: 'participant-entry' },
  startSession: { audience: 'participant', writes: true, operationClass: 'participant-entry' },
  beginTurn: { audience: 'participant', writes: true, operationClass: 'participant-session' },
  finishSession: { audience: 'participant', writes: true, operationClass: 'participant-session' },
  leaveSession: { audience: 'participant', writes: true, operationClass: 'participant-session' },
  sessionState: { audience: 'participant', writes: false, operationClass: 'read' },
  readParticipantStimulus: { audience: 'participant', writes: false, operationClass: 'read' },
  admitTranscription: { audience: 'participant', writes: true, operationClass: 'participant-session' },
  admitSpeech: { audience: 'participant', writes: true, operationClass: 'participant-session' },
} as const satisfies { [M in MethodName]: MethodDefinition<M> };

type Registry = typeof METHODS;
type MethodsMatching<Shape> = { [M in MethodName]: Registry[M] extends Shape ? M : never }[MethodName];
export type ResearcherMethod = MethodsMatching<{ audience: 'researcher' }>;
export type ResearcherRpcMethod = MethodsMatching<{ rpcExposed: true }>;

export function researcherOperation(method: ResearcherMethod): Registry[ResearcherMethod]['operationClass'] {
  return METHODS[method].operationClass;
}

const entries = Object.entries(METHODS);

/** A lost write is ambiguous; a lost read is unavailable. */
export const METHOD_WRITES = Object.fromEntries(entries.map(([name, m]) => [name, m.writes])) as {
  readonly [M in MethodName]: Registry[M]['writes'];
};
export const METHOD_ACTIONS = Object.fromEntries(entries.flatMap(([name, m]) =>
  m.audience === 'researcher' ? [[name, m.action]] : [])) as {
  readonly [M in ResearcherMethod]: Registry[M]['action'];
};
export const RESEARCHER_RPC_METHODS = Object.fromEntries(entries.flatMap(([name, m]) =>
  m.audience === 'researcher' && m.rpcExposed ? [[name, m.inject]] : [])) as {
  readonly [M in ResearcherRpcMethod]: Registry[M]['inject'];
};

export type Ambiguous = { status: 'ambiguous' };
export type MethodReply<M extends MethodName> = MethodTypes[M]['reply'] | (Registry[M]['writes'] extends true ? Ambiguous : never);

/** The 6.0 storage port: one call per method. */
export type WorkspaceMethods = { readonly [M in MethodName]: (input: MethodInput<M>) => Promise<MethodReply<M>> };
