import { REQUIRED_ROLE, type Action } from '@/lib/people/actions';
import { METHODS, RESEARCHER_RPC_METHODS, type ResearcherRpcMethod } from '@/lib/storage/methods';
import type { OperationClass } from '@/lib/storage/types';
import type { Composed, OperationContracts } from './contracts';
import schemas from './schemas.generated.json';

type Entry = readonly [alias: `${string}.${string}`, description: string];
const rpc = {
  whoAmI: ['people.me', 'Your person record and project memberships.'],
  setName: ['people.setName', 'Set your display name.'],
  addMember: ['projects.addMember', 'Invite a person by email with read or write access.'],
  setRole: ['projects.setRole', 'Change a project member’s role.'],
  removeMember: ['projects.removeMember', 'Remove a member from a project.'],
  transferOwnership: ['projects.transferOwnership', 'Transfer ownership to a member; the old owner can edit.'],
  leaveProject: ['projects.leave', 'Leave your project membership; transfer ownership first if you own it.'],
  assignOwner: ['projects.assignOwner', 'Assign a successor project owner by email.'],
  setInstallationOwner: ['people.setInstallationOwner', 'Grant or remove installation ownership.'],
  listInstallationOwners: ['people.listInstallationOwners', 'List installation owners.'],
  readSampleStatus: ['samples.status', 'Find the installation’s sample project and study.'],
  seedSampleStudy: ['samples.seed', 'Load the sample study.'],
  clearSampleStudy: ['samples.clear', 'Remove the sample study if it has no participant data.'],
  listProjects: ['projects.list', 'List projects visible to you with your role.'],
  createProject: ['projects.create', 'Create a project that you own.'],
  renameProject: ['projects.rename', 'Rename a project.'],
  deleteProject: ['projects.delete', 'Delete an empty project.'],
  moveStudy: ['studies.move', 'Move a study: owner here, write in the destination project.'],
  listMembers: ['projects.listMembers', 'List a project’s people and roles.'],
  listStudies: ['studies.list', 'List studies and collection counts in a project.'],
  readStudy: ['studies.read', 'Read a study and its current protocol.'],
  readRevision: ['studies.readRevision', 'Read the exact protocol for a saved revision.'],
  listRevisions: ['studies.listRevisions', 'List versions with author, date, interview counts, and interviewChanged/consentChanged flags.'],
  createStudy: ['studies.create', 'Create a study at revision 1 (collecting defaults to paused) with starting protocol defaults; replay-safe by idempotencyKey.'],
  saveStudyFraming: ['studies.saveFraming', 'Save study framing (name, colour, research question, description, topic areas, parent study) against its observed base slice.'],
  saveInterviewProtocol: ['studies.saveInterviewProtocol', 'Save the interview protocol slice (guide, stimulus, interviewer, languages, consent, voice, retention) against its observed base slice without conflicting with analysis edits.'],
  saveAnalysisProtocol: ['studies.saveAnalysisProtocol', 'Save the analysis protocol slice (reading focus, language, codebook, analysis models) against its observed base slice without conflicting with interview edits.'],
  saveRevision: ['studies.saveRevision', 'Save the full protocol against expectedRevision; for a new study use 0 and projectId.'],
  deleteStudy: ['studies.delete', 'Delete a study and its research records.'],
  setCollecting: ['studies.setCollecting', 'Open or pause participant collection without creating a protocol revision.'],
  countInProgress: ['studies.countInProgress', 'Count open sessions by revision.'],
  endInProgress: ['studies.endInProgress', 'End open sessions under their revision’s unfinished-interview setting.'],
  createLink: ['links.create', 'Create a participant link; returns the full address once.'],
  listLinks: ['links.list', 'List link metadata and counts; pass nextCursor as cursor.'],
  revokeLink: ['links.revoke', 'Revoke a participant link and end its open sessions.'],
  listInterviews: ['interviews.list', 'Page through kept interviews; pass nextCursor as cursor.'],
  readInterview: ['interviews.read', 'Read the full transcript using the study ID and interview number.'],
  importInterview: ['interviews.import', 'Import a human-conducted or field interview transcript; replay-safe by idempotencyKey.'],
  searchInterviews: ['interviews.search', 'Find a phrase in interview transcripts; pass next as afterNumber.'],
  deleteInterview: ['interviews.delete', 'Delete the interview and its derived records.'],
  listReadings: ['readings.list', 'Read an interview’s reading generations, passages and decisions.'],
  listCrossCaseReadings: ['comparisons.list', 'Read cross-case comparisons, decisions and pending runs.'],
  requestReading: ['readings.request', 'Queue a new reading of one interview at the observed generation.'],
  requestCrossCase: ['comparisons.request', 'Queue a comparison of selected interviews and their corrected passages.'],
  addCode: ['codes.add', 'Add a code to the codebook in a new revision.'],
  addPassage: ['passages.add', 'Mark a participant span: turn is 1-based; start and end are UTF-16 offsets.'],
  setDecision: ['decisions.set', 'Correct a passage or comparison pattern at expectedVersion; null withdraws the decision.'],
  listMemos: ['memos.list', 'Read memos on a study, interview, passage, code or pattern.'],
  addMemo: ['memos.add', 'Add a researcher memo to a target.'],
  editMemo: ['memos.edit', 'Edit your own memo at its observed edit time.'],
  deleteMemo: ['memos.delete', 'Remove your own memo.'],
} satisfies Record<ResearcherRpcMethod, Entry>;

const composed = {
  askStudy: ['explorations.ask', 'Ask a question of whole selected transcripts; persist the answer under its request key.', 'analyze', 'researcher-mutation', true],
  saveAskReceipt: ['explorations.saveReceipt', 'Save an unsaved answer with its saveReceipt from askStudy, without another model call.', 'annotate', 'researcher-mutation', false],
  listExplorations: ['explorations.list', 'Read the study’s saved transcript questions and answers.', 'see', 'read', false],
  getExploration: ['explorations.get', 'Read one saved transcript question and answer.', 'see', 'read', false],
  draftFollowupStudy: ['studies.draftFollowup', 'Draft a protocol from a comparison finding; reuse the request key to retrieve the same draft.', 'analyze', 'researcher-ai', true],
  readStudyExport: ['exports.readStudy', 'Read an Export v2 artifact. For readings or interview Markdown, pass nextCursor as cursor and snapshot as expectedSnapshot. Continue the same interview with offset=nextOffset before changing cursor. For stimulus, pass stimulusId referenced by a saved revision and slice with offset.', 'download', 'read', false],
  putStudyStimulus: ['stimuli.put', 'Store an HTML prototype (up to 1 MiB UTF-8) on a study; identical HTML is deduplicated. Returns the stored stimulusId and sha256 for protocol.stimulus.source.', 'collect', 'researcher-mutation', false],
  readStudyStimulus: ['stimuli.read', 'Read a stored HTML prototype in UTF-16 slices bounded by result bytes; pass nextOffset back as offset until nextOffset is null.', 'see', 'read', false],
  tryStudy: ['studies.try', 'Run one unpersisted practice interviewer turn on a draft protocol, charged to your AI budget and stored nowhere. Omit studyId for an unsaved study; turns: [] tries the opening.', 'collect', 'researcher-ai', true],
  importInterviews: ['interviews.importBatch', 'Import a batch of human or field interview transcripts (structured turns, raw VTT, SRT, Markdown/text, JSON, JSONL, or base64-encoded .docx via docxBase64 with speaker roles); validates every item before writing and commits replay-safely by idempotencyKey.', 'collect', 'researcher-mutation', false],
} as const satisfies Record<keyof Composed, readonly [...Entry, Action, OperationClass, boolean]>;

export type Operation = keyof OperationContracts;
function entry(name: Operation, [alias, description]: Entry, action: Action, writes: boolean, paid: boolean) {
  const [category, method] = alias.split('.');
  return { name, category, method, alias: `oi.${alias}`, description, requiredRole: REQUIRED_ROLE[action], writes, paid };
}
export const operations = [
  ...(Object.keys(RESEARCHER_RPC_METHODS) as ResearcherRpcMethod[]).map(name => {
    const m = METHODS[name];
    return entry(name, rpc[name], m.action, m.writes, m.inject === 'budget');
  }),
  ...(Object.keys(composed) as (keyof Composed)[]).map(name => {
    const [alias, description, action, maintenance, paid] = composed[name];
    return entry(name, [alias, description], action, maintenance !== 'read', paid);
  }),
];
const byName = new Map(operations.map(op => [op.name, op]));
export const operationByName = (name: unknown) => typeof name === 'string' ? byName.get(name as Operation) : undefined;
export const maintenanceClass = (name: keyof Composed) => composed[name][3];

type Schema = { type?: string; properties?: Record<string, Schema>; $ref?: string; required?: string[]; anyOf?: Schema[]; [key: string]: unknown };
const definitions: Record<string, Schema> = schemas.$defs;
export function searchOperations({ query = '', category, writes }: { query?: string; category?: string; writes?: boolean }) {
  const words = query.toLowerCase().trim().split(/\s+/);
  const defs: Record<string, Schema> = {};
  function collect(v: unknown) {
    if (!v || typeof v !== 'object') return;
    if ('$ref' in v && typeof v.$ref === 'string') {
      const key = v.$ref.slice('#/$defs/'.length);
      if (!Object.hasOwn(defs, key)) { defs[key] = definitions[key]; collect(defs[key]); }
    } else for (const child of Object.values(v)) collect(child);
  }
  const matches = operations.filter(op =>
    (!category || op.category.toLowerCase() === category.toLowerCase()) && (writes === undefined || op.writes === writes)
      && words.every(w => `${op.name} ${op.alias} ${op.description}`.toLowerCase().includes(w)),
  ).map(op => {
    const { inputSchema, replySchema } = schemas.operations[op.name];
    collect(inputSchema); collect(replySchema);
    let input: Schema = inputSchema;
    if (input.anyOf) input = input.anyOf[0];
    if (input.$ref) input = definitions[input.$ref.slice('#/$defs/'.length)];
    const fields = (input.required ?? []).map(k => `${k}: args.${k}`);
    const example = `await oi.call("${op.name}", ${fields.length ? '{ ' + fields.join(', ') + ' }' : '{}'})`;
    const params = Object.keys(input.properties ?? {}).map(k => input.required?.includes(k) ? k : k + '?');
    const signature = `${op.alias}(${params.length ? '{ ' + params.join(', ') + ' }' : ''})`;
    return { ...op, inputSchema, replySchema, signature, example };
  });
  return { operations: matches, $defs: defs };
}
