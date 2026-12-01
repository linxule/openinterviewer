// The workspace's single transactional authority. One SQLite-backed object
// per installation, selected by the server-owned WORKSPACE_ID. HTTP input never selects an
// object, table or SQL. No provider call, credential or public SQL surface
// lives here.

import { DurableObject } from 'cloudflare:workers';
import type * as Port from '../../src/lib/storage/types';
import type * as Protocol from '../../src/lib/storage/analysisProtocol';
import { isValidRecoveryEpoch, isValidWorkspaceId } from '../../src/lib/storage/analysisProtocol';
import { applyMigrations } from './migrate';
import { gate, HELD_ALARM_RETRY_MS, readMeta, type OperationClass, type WorkspaceContext, type WorkspaceEnv } from './context';
import { createProjectsStore } from './projects';
import * as projectSteps from './projects';
import type { ProjectsStorePort } from '../../src/lib/projects/types';
import * as studies from './studies';
import * as participants from './participants';
import * as budget from './budget';
import * as completion from './completion';
import * as reads from './reads';
import * as sample from './sample';
import * as analysis from './analysis';
import * as scheduler from './scheduler';
import * as exporter from './exports';
import * as operator from './operator';
import * as login from './login';
import * as exploration from './exploration';
import type * as E from '../../src/lib/exploration/types';
import type * as Rpc from './rpcTypes';
import type { StudyListItem } from '../../src/types';
import type * as M from '../../src/lib/storage/methods';
import { METHOD_WRITES } from '../../src/lib/storage/methods';
import { authorize, METHOD_ACTIONS, type AccessTarget, type Grant, type Granted, type ObjectReply, type ResearcherMethod } from './access';
import * as people from './people';
import * as revisions from './revisions';
import * as conversation from './conversation';
import * as passages from './passages';
import * as memos from './memos';
import * as transcript from './transcript';
import type { Actor } from '../../src/lib/people/types';

type Held = { status: 'held'; reason: Port.WorkspaceHoldReason };
/** Where authorization finds each method's project, read after the hold. */
const project = ({ projectId }: { projectId: string }): AccessTarget => ({ kind: 'project', projectId });
const study = ({ studyId }: { studyId: string }): AccessTarget => ({ kind: 'study', studyId });
const interview = ({ interviewId }: { interviewId: string }): AccessTarget => ({ kind: 'interview', interviewId });
const link = ({ linkId }: { linkId: string }): AccessTarget => ({ kind: 'link', linkId });
const memo = ({ memoId }: { memoId: string }): AccessTarget => ({ kind: 'memo', memoId });
const installation = (): AccessTarget => ({ kind: 'installation' });
/** A first version creates the study, so it is authorized in the project it names. */
const saveTarget = (input: M.SaveRevisionInput): AccessTarget =>
  'projectId' in input && input.expectedRevision === 0 ? project(input) : study(input);
const moveTarget = ({ studyId, projectId }: M.MoveStudyInput): AccessTarget => ({ kind: 'move', studyId, projectId });
const decisionTarget = ({ target }: M.SetDecisionInput): AccessTarget =>
  target.kind === 'passage' ? { kind: 'passage', passageId: target.passageId } : { kind: 'cross-case', crossCaseId: target.crossCaseId };

type InitState =
  | { status: 'ready' }
  | { status: 'schema-unsupported' }
  | { status: 'unconfigured' }
  | { status: 'identity-mismatch' }
  | { status: 'uninitialized' };

/** The longest id a target may name; ids here are UUIDs, digests and short keys. */
const MAX_TARGET_ID_CHARS = 200;

/**
 * The target an input names, or null when it names none: a missing or
 * malformed input cannot be authorized against anything.
 */
function namedTarget<I>(target: (input: I) => AccessTarget, input: I): AccessTarget | null {
  if (typeof input !== 'object' || input === null) return null;
  let named: AccessTarget;
  try {
    named = target(input);
  } catch {
    return null;
  }
  const ids = Object.values(named);
  return ids.every((id) => typeof id === 'string' && id.length > 0 && id.length <= MAX_TARGET_ID_CHARS) ? named : null;
}

/** A paid request may still be asked while the workspace drains; every other write needs it open. */
const PAID_REQUESTS: ReadonlySet<ResearcherMethod> = new Set(['requestReading', 'requestCrossCase']);

function researcherOperation(method: ResearcherMethod): OperationClass {
  if (PAID_REQUESTS.has(method)) return 'researcher-ai';
  return METHOD_WRITES[method] ? 'researcher-mutation' : 'read';
}

export class WorkspaceStore extends DurableObject<WorkspaceEnv> {
  private initState: InitState = { status: 'unconfigured' };

  constructor(ctx: DurableObjectState, env: WorkspaceEnv) {
    super(ctx, env);
    // Bounded storage-only work: migrations and first-time metadata.
    ctx.blockConcurrencyWhile(async () => {
      this.initState = this.initialize();
    });
  }

  private get ws(): WorkspaceContext {
    return {
      sql: this.ctx.storage.sql,
      storage: this.ctx.storage,
      env: this.env,
      objectName: this.ctx.id.name,
    };
  }

  private initialize(): InitState {
    const sql = this.ctx.storage.sql;
    // Each migration and its ledger row commit together; a throw here resets
    // the object and the next start retries (migrate.ts).
    if (applyMigrations(this.ctx.storage).status !== 'ready') return { status: 'schema-unsupported' };
    if (!readMeta(sql)) {
      const workspaceId = this.env.WORKSPACE_ID;
      const epoch = this.env.ANALYSIS_RECOVERY_EPOCH;
      const bootstrap = this.env.WORKSPACE_BOOTSTRAP;
      // A fresh object initializes only under an explicit installer-set
      // bootstrap state. Without it, an empty object reached through identity,
      // jurisdiction or Worker-name drift stays uninitialized and refuses all
      // writes instead of silently becoming an empty writable workspace. An
      // object selected under another name never initializes as this one.
      //
      // A missing or malformed WORKSPACE_ID or epoch is reported apart from a
      // name mismatch: it is what a version running before the installer's
      // secret upload looks like, and it clears once the configuration
      // arrives, where a mismatch needs operator repair.
      if (!isValidWorkspaceId(workspaceId) || !isValidRecoveryEpoch(epoch)) return { status: 'unconfigured' };
      if (this.ctx.id.name !== undefined && this.ctx.id.name !== workspaceId) return { status: 'identity-mismatch' };
      if (bootstrap !== 'open' && bootstrap !== 'recovery') return { status: 'uninitialized' };
      const now = Date.now();
      sql.exec(
        `INSERT INTO workspace_meta (singleton, workspace_id, activated_epoch, maintenance_state,
           maintenance_version, mutation_seq, created_at, updated_at)
         VALUES (1, ?, ?, ?, 0, 0, ?, ?)`,
        workspaceId,
        epoch,
        bootstrap,
        now,
        now,
      );
    }
    return { status: 'ready' };
  }

  private requireInitialized(): Port.WorkspaceHoldReason | null {
    if (this.initState.status === 'ready') return null;
    if (this.initState.status === 'schema-unsupported') return 'schema-unsupported';
    // Configuration may have been supplied after the first attempt.
    this.initState = this.initialize();
    if (this.initState.status === 'ready') return null;
    if (this.initState.status === 'schema-unsupported') return 'schema-unsupported';
    if (this.initState.status === 'uninitialized') return 'workspace-uninitialized';
    if (this.initState.status === 'unconfigured') return 'workspace-unconfigured';
    return 'workspace-identity-mismatch';
  }

  // ---------- Readiness ----------

  async readiness(): Promise<Port.StoreReadiness> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return operator.readiness(this.ws);
  }

  async v5ListProjects(): ReturnType<ProjectsStorePort['list']> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return createProjectsStore(this.ws).list();
  }

  async readProject(input: Parameters<ProjectsStorePort['read']>[0]): ReturnType<ProjectsStorePort['read']> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return createProjectsStore(this.ws).read(input);
  }

  async v5CreateProject(input: Parameters<ProjectsStorePort['create']>[0]): ReturnType<ProjectsStorePort['create']> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return createProjectsStore(this.ws).create(input);
  }

  async v5RenameProject(input: Parameters<ProjectsStorePort['rename']>[0]): ReturnType<ProjectsStorePort['rename']> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return createProjectsStore(this.ws).rename(input);
  }

  async v5DeleteProject(input: Parameters<ProjectsStorePort['delete']>[0]): ReturnType<ProjectsStorePort['delete']> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return createProjectsStore(this.ws).delete(input);
  }

  async assignStudyProject(input: Parameters<ProjectsStorePort['assignStudy']>[0]): ReturnType<ProjectsStorePort['assignStudy']> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return createProjectsStore(this.ws).assignStudy(input);
  }

  // ---------- 6.0 methods ----------
  // The 5.x methods named v5… are the ones the switch-over deletes.

  /**
   * The hold, then one transaction that checks the workspace's maintenance
   * state for this kind of work, authorizes, and runs the owning module's
   * step. No step repeats either check. An input that names no target is
   * `invalid` before any of it.
   */
  private async researcher<I extends { actor: Actor }, R>(
    method: ResearcherMethod,
    input: I,
    target: (input: I) => AccessTarget,
    step: (ws: WorkspaceContext, grant: Granted, input: I) => R | Promise<R>,
  ): Promise<R | Held | M.Invalid | Exclude<Grant, Granted>> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    const named = namedTarget(target, input);
    if (!named) return { status: 'invalid' };
    return this.ctx.storage.transaction(async () => {
      const open = gate(this.ws, researcherOperation(method));
      if (!open.ok) return { status: 'held', reason: open.reason };
      const grant = authorize(this.ws, input.actor, METHOD_ACTIONS[method], named);
      return grant.status === 'granted' ? step(this.ws, grant, input) : grant;
    });
  }

  /** A method with no actor: the hold, then the owning module, which keeps its own transactions. */
  private async open<I, R>(input: I, step: (ws: WorkspaceContext, input: I) => Promise<R>): Promise<R | Held> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return step(this.ws, input);
  }

  // People and membership

  async whoAmI(input: M.WhoAmIInput): Promise<ObjectReply<'whoAmI'>> {
    return this.researcher('whoAmI', input, installation, people.whoAmI);
  }
  async setName(input: M.SetNameInput): Promise<ObjectReply<'setName'>> {
    return this.researcher('setName', input, installation, people.setName);
  }
  async addMember(input: M.AddMemberInput): Promise<ObjectReply<'addMember'>> {
    return this.researcher('addMember', input, project, people.addMember);
  }
  async setRole(input: M.SetRoleInput): Promise<ObjectReply<'setRole'>> {
    return this.researcher('setRole', input, project, people.setRole);
  }
  async removeMember(input: M.RemoveMemberInput): Promise<ObjectReply<'removeMember'>> {
    return this.researcher('removeMember', input, project, people.removeMember);
  }
  async transferOwnership(input: M.TransferOwnershipInput): Promise<ObjectReply<'transferOwnership'>> {
    return this.researcher('transferOwnership', input, project, people.transferOwnership);
  }
  async leaveProject(input: M.LeaveProjectInput): Promise<ObjectReply<'leaveProject'>> {
    return this.researcher('leaveProject', input, project, people.leaveProject);
  }
  async assignOwner(input: M.AssignOwnerInput): Promise<ObjectReply<'assignOwner'>> {
    return this.researcher('assignOwner', input, project, people.assignOwner);
  }
  async setInstallationOwner(input: M.SetInstallationOwnerInput): Promise<ObjectReply<'setInstallationOwner'>> {
    return this.researcher('setInstallationOwner', input, installation, people.setInstallationOwner);
  }
  async listInstallationOwners(input: M.ListInstallationOwnersInput): Promise<ObjectReply<'listInstallationOwners'>> {
    return this.researcher('listInstallationOwners', input, installation, people.listInstallationOwners);
  }
  async readSampleStatus(input: M.ReadSampleStatusInput): Promise<ObjectReply<'readSampleStatus'>> {
    return this.researcher('readSampleStatus', input, installation, sample.readSampleStatus);
  }
  async seedSampleStudy(input: M.SeedSampleStudyInput): Promise<ObjectReply<'seedSampleStudy'>> {
    return this.researcher('seedSampleStudy', input, installation, sample.seedSampleStudy);
  }
  async clearSampleStudy(input: M.ClearSampleStudyInput): Promise<ObjectReply<'clearSampleStudy'>> {
    return this.researcher('clearSampleStudy', input, installation, sample.clearSampleStudy);
  }
  async bootstrapOwner(input: M.BootstrapOwnerInput): Promise<ObjectReply<'bootstrapOwner'>> {
    return this.open(input, people.bootstrapOwner);
  }
  async listMembers(input: M.ListMembersInput): Promise<ObjectReply<'listMembers'>> {
    return this.researcher('listMembers', input, project, people.listMembers);
  }

  // Projects

  async listProjects(input: M.ListProjectsInput): Promise<ObjectReply<'listProjects'>> {
    return this.researcher('listProjects', input, installation, projectSteps.listProjects);
  }
  async createProject(input: M.CreateProjectInput): Promise<ObjectReply<'createProject'>> {
    return this.researcher('createProject', input, installation, projectSteps.createProject);
  }
  async renameProject(input: M.RenameProjectInput): Promise<ObjectReply<'renameProject'>> {
    return this.researcher('renameProject', input, project, projectSteps.renameProject);
  }
  async deleteProject(input: M.DeleteProjectInput): Promise<ObjectReply<'deleteProject'>> {
    return this.researcher('deleteProject', input, project, projectSteps.deleteProject);
  }
  async moveStudy(input: M.MoveStudyInput): Promise<ObjectReply<'moveStudy'>> {
    return this.researcher('moveStudy', input, moveTarget, projectSteps.moveStudy);
  }

  // Studies and versions

  async listStudies(input: M.ListStudiesInput): Promise<ObjectReply<'listStudies'>> {
    return this.researcher('listStudies', input, project, revisions.listStudies);
  }
  async readStudy(input: M.ReadStudyInput): Promise<ObjectReply<'readStudy'>> {
    return this.researcher('readStudy', input, study, revisions.readStudy);
  }
  async readRevision(input: M.ReadRevisionInput): Promise<ObjectReply<'readRevision'>> {
    return this.researcher('readRevision', input, study, revisions.readRevision);
  }
  async listRevisions(input: M.ListRevisionsInput): Promise<ObjectReply<'listRevisions'>> {
    return this.researcher('listRevisions', input, study, revisions.listRevisions);
  }
  async saveRevision(input: M.SaveRevisionInput): Promise<ObjectReply<'saveRevision'>> {
    return this.researcher('saveRevision', input, saveTarget, revisions.saveRevision);
  }
  async deleteStudy(input: M.DeleteStudyInput): Promise<ObjectReply<'deleteStudy'>> {
    return this.researcher('deleteStudy', input, study, revisions.deleteStudy);
  }
  async setCollecting(input: M.SetCollectingInput): Promise<ObjectReply<'setCollecting'>> {
    return this.researcher('setCollecting', input, study, revisions.setCollecting);
  }
  async countInProgress(input: M.CountInProgressInput): Promise<ObjectReply<'countInProgress'>> {
    return this.researcher('countInProgress', input, study, revisions.countInProgress);
  }
  async endInProgress(input: M.EndInProgressInput): Promise<ObjectReply<'endInProgress'>> {
    return this.researcher('endInProgress', input, study, revisions.endInProgress);
  }
  async addCode(input: M.AddCodeInput): Promise<ObjectReply<'addCode'>> {
    return this.researcher('addCode', input, study, revisions.addCode);
  }

  // Links

  async createLink(input: Rpc.CreateLinkRpcInput): Promise<Rpc.CreateLinkRpcReply> {
    return this.researcher('createLink', input, study, participants.createLink);
  }
  async listLinks(input: M.ListLinksInput): Promise<ObjectReply<'listLinks'>> {
    return this.researcher('listLinks', input, study, participants.listLinks);
  }
  async revokeLink(input: M.RevokeLinkInput): Promise<ObjectReply<'revokeLink'>> {
    return this.researcher('revokeLink', input, link, participants.revokeLink);
  }

  // Interviews, readings and comparisons

  async listInterviews(input: M.ListInterviewsInput): Promise<ObjectReply<'listInterviews'>> {
    return this.researcher('listInterviews', input, study, conversation.listInterviews);
  }
  async readInterview(input: M.ReadInterviewInput): Promise<ObjectReply<'readInterview'>> {
    return this.researcher('readInterview', input, study, conversation.readInterview);
  }
  async searchInterviews(input: M.SearchInterviewsInput): Promise<ObjectReply<'searchInterviews'>> {
    return this.researcher('searchInterviews', input, study, transcript.searchInterviews);
  }
  async deleteInterview(input: M.DeleteInterviewInput): Promise<ObjectReply<'deleteInterview'>> {
    return this.researcher('deleteInterview', input, interview, conversation.deleteInterview);
  }
  async listReadings(input: M.ListReadingsInput): Promise<ObjectReply<'listReadings'>> {
    return this.researcher('listReadings', input, interview, analysis.listReadings);
  }
  async listCrossCaseReadings(input: M.ListCrossCaseReadingsInput): Promise<ObjectReply<'listCrossCaseReadings'>> {
    return this.researcher('listCrossCaseReadings', input, study, analysis.listCrossCaseReadings);
  }

  // Paid analysis: requests by actor; the consumer's fenced steps

  async requestReading(input: M.RequestReadingInput): Promise<ObjectReply<'requestReading'>> {
    return this.researcher('requestReading', input, interview, analysis.requestReading);
  }
  async requestCrossCase(input: M.RequestCrossCaseInput): Promise<ObjectReply<'requestCrossCase'>> {
    return this.researcher('requestCrossCase', input, study, analysis.requestCrossCase);
  }
  async claimRun(input: M.ClaimRunInput): Promise<ObjectReply<'claimRun'>> {
    return this.open(input, analysis.claimRun);
  }
  async startRun(input: M.StartRunInput): Promise<ObjectReply<'startRun'>> {
    return this.open(input, analysis.startRun);
  }
  async settleRun(input: M.SettleRunInput): Promise<ObjectReply<'settleRun'>> {
    return this.open(input, analysis.settleRun);
  }

  // Codes, passages, decisions, memos

  async addPassage(input: M.AddPassageInput): Promise<ObjectReply<'addPassage'>> {
    return this.researcher('addPassage', input, interview, passages.addPassage);
  }
  async setDecision(input: M.SetDecisionInput): Promise<ObjectReply<'setDecision'>> {
    return this.researcher('setDecision', input, decisionTarget, passages.setDecision);
  }
  async listMemos(input: M.ListMemosInput): Promise<ObjectReply<'listMemos'>> {
    return this.researcher('listMemos', input, study, memos.listMemos);
  }
  async addMemo(input: M.AddMemoInput): Promise<ObjectReply<'addMemo'>> {
    return this.researcher('addMemo', input, study, memos.addMemo);
  }
  async editMemo(input: M.EditMemoInput): Promise<ObjectReply<'editMemo'>> {
    return this.researcher('editMemo', input, memo, memos.editMemo);
  }
  async deleteMemo(input: M.DeleteMemoInput): Promise<ObjectReply<'deleteMemo'>> {
    return this.researcher('deleteMemo', input, memo, memos.deleteMemo);
  }

  // Export

  async readExportStudy(input: M.ReadExportStudyInput): Promise<ObjectReply<'readExportStudy'>> {
    return this.researcher('readExportStudy', input, study, exporter.readExportStudy);
  }
  async readExportInterviews(input: M.ReadExportInterviewsInput): Promise<ObjectReply<'readExportInterviews'>> {
    return this.researcher('readExportInterviews', input, study, exporter.readExportInterviews);
  }

  // The participant's path

  async enterLink(input: Rpc.EnterLinkRpcInput): Promise<ObjectReply<'enterLink'>> {
    return this.open(input, participants.enterLink);
  }
  async startSession(input: M.StartSessionInput): Promise<ObjectReply<'startSession'>> {
    return this.open(input, conversation.startSession);
  }
  async beginTurn(input: M.BeginTurnInput): Promise<ObjectReply<'beginTurn'>> {
    return this.open(input, (ws, turn) => conversation.beginTurn(ws, turn, (promise) => this.ctx.waitUntil(promise)));
  }
  async finishSession(input: M.FinishSessionInput): Promise<ObjectReply<'finishSession'>> {
    return this.open(input, conversation.finishSession);
  }
  async leaveSession(input: M.LeaveSessionInput): Promise<ObjectReply<'leaveSession'>> {
    return this.open(input, conversation.leaveSession);
  }
  async sessionState(input: M.SessionStateInput): Promise<ObjectReply<'sessionState'>> {
    return this.open(input, conversation.sessionState);
  }
  async admitTranscription(input: M.AdmitTranscriptionInput): Promise<ObjectReply<'admitTranscription'>> {
    return this.open(input, conversation.admitTranscription);
  }

  // ---------- Studies ----------

  async getStudy(input: Rpc.StudyIdInput): Promise<Port.StudyLoadResult> {
    if (this.requireInitialized()) return { status: 'unavailable' };
    return studies.getStudy(this.ws, input);
  }

  async v5ListStudies(
    input: studies.ListStudiesRequest,
  ): Promise<Port.CollectionLoadResult<Rpc.StoredStudy | StudyListItem> | studies.ListStudiesPage> {
    if (this.requireInitialized()) return { status: 'unavailable' };
    return studies.listStudies(this.ws, input);
  }

  async createStudy(input: Port.CreateStudyInput): Promise<Port.CreateStudyOutcome> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return studies.createStudy(this.ws, input);
  }

  async replaceStudyConfig(input: Rpc.ReplaceStudyConfigInput): Promise<Port.StudyMutationOutcome> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return studies.replaceStudyConfig(this.ws, input);
  }

  async setStudyLinksEnabled(input: Rpc.SetLinksEnabledInput): Promise<Port.StudyMutationOutcome> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return studies.setStudyLinksEnabled(this.ws, input);
  }

  async v5DeleteStudy(input: Rpc.DeleteStudyInput): Promise<Port.DeleteStudyOutcome> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held, success: false };
    return studies.deleteStudy(this.ws, input);
  }

  // ---------- Participant links, consent, admission ----------

  async createParticipantLink(input: Rpc.CreateLinkRecordInput): Promise<Rpc.CreateLinkRecordOutcome> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return participants.createParticipantLink(this.ws, input);
  }

  async getParticipantLink(input: Rpc.GetLinkInput): Promise<Port.LinkLoadOutcome> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return participants.getParticipantLink(this.ws, input);
  }

  async listParticipantLinks(input: Rpc.ListLinksInput): Promise<Port.LinkListOutcome> {
    if (this.requireInitialized()) return { status: 'unavailable' };
    return participants.listParticipantLinks(this.ws, input);
  }

  async revokeParticipantLink(input: Rpc.RevokeLinkInput): Promise<Port.LinkRevokeOutcome> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return participants.revokeParticipantLink(this.ws, input);
  }

  async recordConsent(input: Rpc.ConsentInput): Promise<Port.RecordConsentOutcome> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return participants.recordConsent(this.ws, input);
  }

  async verifyConsent(input: Rpc.ConsentInput): Promise<Port.VerifyConsentOutcome> {
    if (this.requireInitialized()) return { status: 'unavailable' };
    return participants.verifyConsent(this.ws, input);
  }

  async admitParticipantRequest(input: Port.AdmissionInput): Promise<Port.AdmissionOutcome> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return participants.admitParticipantRequest(this.ws, input);
  }

  async admitResearcherAiRequest(input: Port.ResearcherAiAdmissionInput): Promise<Port.AdmissionOutcome> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return budget.admitResearcherAiRequest(this.ws, input);
  }

  // ---------- Completion ----------

  async persistCompletedInterview(input: Rpc.PersistInput): Promise<Port.PersistCompletedInterviewOutcome> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return completion.persistCompletedInterview(this.ws, input);
  }

  // ---------- Reads ----------

  async getInterview(input: Rpc.InterviewIdInput): Promise<Port.InterviewLoadResult> {
    if (this.requireInitialized()) return { status: 'unavailable' };
    return reads.getInterview(this.ws, input);
  }

  async v5ListInterviews(input: Port.ListInterviewsInput): Promise<Port.CollectionLoadResult<Rpc.StoredInterview>> {
    if (this.requireInitialized()) return { status: 'unavailable' };
    return reads.listInterviews(this.ws, input);
  }

  async getAggregate(input: Rpc.StudyIdInput): Promise<Port.AggregateLoadResult> {
    if (this.requireInitialized()) return { status: 'unavailable' };
    return reads.getAggregate(this.ws, input);
  }

  async saveAggregate(input: Rpc.SaveAggregateInput): Promise<Port.SaveAggregateOutcome> {
    if (this.requireInitialized()) return 'held';
    return reads.saveAggregate(this.ws, input);
  }

  async readAggregateInputs(input: Rpc.AggregateInputsInput): Promise<Rpc.AggregateInputsOutcome> {
    if (this.requireInitialized()) return { status: 'unavailable' };
    return reads.readAggregateInputs(this.ws, input);
  }

  // ---------- Sample workspace ----------

  async seedSampleWorkspace(input: Port.SeedSampleInput): Promise<Port.SeedSampleOutcome> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return sample.seedSampleWorkspace(this.ws, input);
  }

  async clearSampleWorkspace(input: Port.ClearSampleInput & { now: number }): Promise<Port.ClearSampleOutcome> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return sample.clearSampleWorkspace(this.ws, input);
  }

  // ---------- Durable analysis (researcher API) ----------

  async acceptAnalysisRetry(input: Protocol.AcceptAnalysisRetryInput): Promise<Protocol.AcceptAnalysisRetryOutcome> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return analysis.acceptAnalysisRetry(this.ws, input);
  }

  async readAnalysisStatus(input: Rpc.AnalysisStatusInput): Promise<Protocol.ReadAnalysisStatusOutcome> {
    if (this.requireInitialized()) return { status: 'unavailable' };
    return analysis.readAnalysisStatus(this.ws, input);
  }

  // ---------- Durable analysis (Queue consumer only) ----------

  async claimAnalysisJob(input: Protocol.ClaimAnalysisJobInput): Promise<Protocol.ClaimAnalysisJobOutcome> {
    if (this.requireInitialized()) return { status: 'held' };
    return analysis.claimAnalysisJob(this.ws, input);
  }

  async markAnalysisStarted(input: Protocol.MarkStartedInput): Promise<Protocol.MarkStartedOutcome> {
    if (this.requireInitialized()) return { status: 'held' };
    return analysis.markAnalysisStarted(this.ws, input);
  }

  async finishAnalysisJob(input: Protocol.FinishAnalysisJobInput): Promise<Protocol.FinishAnalysisJobOutcome> {
    if (this.requireInitialized()) return { status: 'held' };
    return analysis.finishAnalysisJob(this.ws, input);
  }

  // ---------- Researcher export (snapshot-fenced paging) ----------

  async beginExport(input: Rpc.BeginExportInput): Promise<Rpc.BeginExportOutcome> {
    if (this.requireInitialized()) return { status: 'unavailable' };
    return exporter.beginExport(this.ws, input);
  }

  async readExportPage(input: Rpc.ExportPageInput): Promise<Rpc.ExportPageOutcome> {
    if (this.requireInitialized()) return { status: 'unavailable' };
    return exporter.readExportPage(this.ws, input);
  }

  async verifyExportSequence(input: Rpc.ExportSequenceInput): Promise<Rpc.ExportSequenceOutcome> {
    if (this.requireInitialized()) return { status: 'unavailable' };
    return exporter.verifyExportSequence(this.ws, input);
  }

  // ---------- Operator surface (OPS) ----------

  async reserveExploration(input: E.ExplorationReservation): Promise<E.ExplorationReserveOutcome> {
    if (this.requireInitialized()) return { status: 'held' };
    return exploration.reserve(this.ws, input);
  }

  async lookupExploration(input: { studyId: string; keyDigest: string; requestFingerprint: string }): Promise<E.ExplorationLookupOutcome> {
    if (this.requireInitialized()) return { status: 'unavailable' };
    return exploration.lookup(this.ws, input);
  }

  async getExploration(input: { studyId: string; answerId: string }): Promise<E.ExplorationReadOutcome> {
    if (this.requireInitialized()) return { status: 'unavailable' };
    return exploration.get(this.ws, input);
  }

  async listExplorations(input: { studyId: string; maximum: number; pageSize?: number; cursor?: string | null }): Promise<E.ExplorationListOutcome> {
    if (this.requireInitialized()) return { status: 'unavailable' };
    return exploration.list(this.ws, input);
  }

  async completeExploration(input: E.CompleteExplorationInput): Promise<E.ExplorationWriteOutcome> {
    if (this.requireInitialized()) return { status: 'held' };
    return exploration.complete(this.ws, input);
  }

  async failExploration(input: E.FailExplorationInput): Promise<E.ExplorationWriteOutcome> {
    if (this.requireInitialized()) return { status: 'held' };
    return exploration.fail(this.ws, input);
  }

  async reserveFollowupDraft(input: E.ReserveFollowupDraftInput): Promise<E.ReserveFollowupDraftOutcome> {
    if (this.requireInitialized()) return { status: 'held' };
    return exploration.reserveFollowupDraft(this.ws, input);
  }

  async settleFollowupDraft(input: E.SettleFollowupDraftInput): Promise<E.SettleFollowupDraftOutcome> {
    if (this.requireInitialized()) return { status: 'held' };
    return exploration.settleFollowupDraft(this.ws, input);
  }

  async operatorStatus(): Promise<Rpc.OperatorStatusOutcome> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return operator.operatorStatus(this.ws);
  }

  async transitionMaintenance(input: Rpc.MaintenanceTransitionInput): Promise<Rpc.MaintenanceTransitionOutcome> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return operator.transitionMaintenance(this.ws, input);
  }

  async exportBackupPage(input: Rpc.BackupPageInput): Promise<Rpc.BackupPageOutcome> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return operator.exportBackupPage(this.ws, input);
  }

  async importBackupChunk(input: Rpc.BackupImportInput): Promise<Rpc.BackupImportOutcome> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return operator.importBackupChunk(this.ws, input);
  }

  async activateRecoveryEpoch(input: Rpc.ActivateEpochInput): Promise<Rpc.ActivateEpochOutcome> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return operator.activateRecoveryEpoch(this.ws, input);
  }

  async restoreToBookmark(input: Rpc.RestoreBookmarkInput): Promise<Rpc.RestoreBookmarkOutcome> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    const outcome = await operator.restoreToBookmark(this.ws, input, this.ctx.storage);
    if (outcome.status === 'scheduled') this.restartAfterReply();
    return outcome;
  }

  /**
   * A scheduled point-in-time restore applies when the next session opens.
   * This call's reply goes out first; the object then takes no other event
   * and resets, so nothing is served from the storage the restore replaces.
   */
  private restartAfterReply(): void {
    this.ctx
      .blockConcurrencyWhile(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        this.ctx.abort('point-in-time restore scheduled');
      })
      .catch(() => undefined);
  }

  // ---------- Researcher sign-in budget ----------
  // Every maintenance state and every epoch/identity hold allows these, so an
  // operator can sign in to a frozen, recovering or held workspace. Only a
  // schema this build cannot read refuses: the table may not exist there.
  // Admission counts the attempt atomically before the password is compared.

  async admitLoginAttempt(input: Rpc.LoginAttemptInput): Promise<Rpc.LoginAdmitOutcome> {
    if (this.requireInitialized() === 'schema-unsupported') return { status: 'held', reason: 'schema-unsupported' };
    return login.admitLoginAttempt(this.ws, input);
  }

  async refundLoginAttempt(input: Rpc.LoginAttemptInput): Promise<Rpc.LoginRefundOutcome> {
    if (this.requireInitialized() === 'schema-unsupported') return { status: 'held', reason: 'schema-unsupported' };
    return login.refundLoginAttempt(this.ws, input);
  }

  // ---------- The single alarm ----------

  async alarm(alarmInfo?: AlarmInvocationInfo): Promise<void> {
    if (this.requireInitialized()) {
      // A held object keeps one hourly wake-up so a compatible redeploy or a
      // completed bootstrap resumes dispatch without waiting for a request.
      await this.ctx.storage.setAlarm(Date.now() + HELD_ALARM_RETRY_MS);
      return;
    }
    await scheduler.runAlarm(this.ws, alarmInfo);
  }
}
