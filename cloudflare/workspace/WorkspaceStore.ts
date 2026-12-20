// The workspace's single transactional authority. One SQLite-backed object
// per installation, selected by the server-owned WORKSPACE_ID. HTTP input never selects an
// object, table or SQL. No provider call (except the object-owned 6.0
// interviewer turn), credential or public SQL surface lives here.

import { DurableObject } from 'cloudflare:workers';
import type * as Port from '../../src/lib/storage/types';
import { isValidRecoveryEpoch, isValidWorkspaceId } from '../../src/lib/storage/analysisProtocol';
import { isInterviewLanguage, type InterviewLanguage } from '../../src/lib/i18n/languages';
import type { ModelChoice } from '../../src/lib/protocol/types';
import { upgradeProtocol, type V5Transport } from '../../src/lib/protocol/upgrade';
import { isProviderType, validBoundedText } from '../../src/lib/providerRegistry';
import { applyMigrations, tableExists } from './migrate';
import { MIGRATIONS, migrationChecksum, POST_CONVERSION_MIGRATIONS } from './schema';
import {
  CONVERSION_VERSION,
  ConversionRefused,
  conversionInputsFromEnv,
  conversionMigration,
  requireFrozen,
  retireLegacyAnalysis,
  type ConversionInputs,
} from './conversion';
import { gate, HELD_ALARM_RETRY_MS, readMeta, type WorkspaceContext, type WorkspaceEnv } from './context';
import * as projectSteps from './projects';
import * as participants from './participants';
import * as budget from './budget';
import * as sample from './sample';
import * as analysis from './analysis';
import * as scheduler from './scheduler';
import * as exporter from './exports';
import * as operator from './operator';
import * as exploration from './exploration';
import type * as E from '../../src/lib/exploration/types';
import type * as Rpc from './rpcTypes';
import type * as M from '../../src/lib/storage/methods';
import { METHOD_ACTIONS, researcherOperation, type ResearcherMethod } from '../../src/lib/storage/methods';
import { authorize, type AccessTarget, type Grant, type Granted, type ObjectReply } from './access';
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
  | { status: 'conversion-pending' }
  | { status: 'schema-unsupported' }
  | { status: 'unconfigured' }
  | { status: 'identity-mismatch' }
  | { status: 'uninitialized' };

const CONVERSION_INPUTS_KV_KEY = 'conversion.inputs';
const LEGACY_ANALYSIS_RETIRED = 'conversion.legacy-analysis-retired';

type StoredConversionParams = {
  defaultModel: ModelChoice;
  transport: V5Transport;
  readingLanguage: InterviewLanguage;
};

function parseStoredConversionParams(raw: unknown): StoredConversionParams | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Record<string, unknown>;
  const model = candidate.defaultModel as Record<string, unknown> | null | undefined;
  if (!model || typeof model !== 'object') return null;
  if (!isProviderType(model.provider) || !validBoundedText(model.model)) return null;
  if (candidate.transport !== 'cloudflare-gateway' && candidate.transport !== 'direct') return null;
  if (!isInterviewLanguage(candidate.readingLanguage)) return null;
  return {
    defaultModel: { provider: model.provider, model: model.model },
    transport: candidate.transport,
    readingLanguage: candidate.readingLanguage,
  };
}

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
    const { storage } = this.ctx;
    const { sql } = storage;
    const appliedConversion = tableExists(sql, 'schema_migrations') && sql
      .exec('SELECT 1 FROM schema_migrations WHERE version = ?', CONVERSION_VERSION).toArray().length > 0;
    const progress = tableExists(sql, 'schema_migration_progress')
      ? sql.exec<{ checksum: string }>('SELECT checksum FROM schema_migration_progress WHERE version = ?', CONVERSION_VERSION).toArray()[0]
      : undefined;
    if (!appliedConversion && !progress) {
      // The additive schema can serve the operator while a 5.x workspace waits to be frozen.
      if (applyMigrations(storage, MIGRATIONS).status !== 'ready') return { status: 'schema-unsupported' };
    }
    const saved = parseStoredConversionParams(storage.kv.get(CONVERSION_INPUTS_KV_KEY));
    const inputs = saved ? { upgradeProtocol, ...saved } : conversionInputsFromEnv(this.env);
    const conversion = conversionMigration(inputs);
    try {
      if (!appliedConversion && !saved) {
        requireFrozen(sql);
        // An older interrupted conversion may have a checksum but no saved inputs.
        if (progress && progress.checksum !== migrationChecksum(conversion)) return { status: 'schema-unsupported' };
        storage.kv.put(CONVERSION_INPUTS_KV_KEY, {
          defaultModel: inputs.defaultModel, transport: inputs.transport, readingLanguage: inputs.readingLanguage,
        } satisfies StoredConversionParams);
      }
      if (applyMigrations(storage, [...MIGRATIONS, conversion, ...POST_CONVERSION_MIGRATIONS]).status !== 'ready') return { status: 'schema-unsupported' };
      // Catch up already-converted installations without rescanning their whole analysis history at every boot.
      // A recovery import keeps its original rows until epoch activation.
      if (!storage.kv.get(LEGACY_ANALYSIS_RETIRED) && readMeta(sql)?.maintenanceState !== 'recovery') {
        storage.transactionSync(() => {
          retireLegacyAnalysis(sql, Date.now());
          storage.kv.put(LEGACY_ANALYSIS_RETIRED, true);
        });
      }
    } catch (error) {
      if (error instanceof ConversionRefused) return { status: 'conversion-pending' };
      throw error;
    }

    if (!readMeta(sql)) {
      const workspaceId = this.env.WORKSPACE_ID;
      const epoch = this.env.ANALYSIS_RECOVERY_EPOCH;
      const bootstrap = this.env.WORKSPACE_BOOTSTRAP;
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

  private requireInitialized(options: { allowConversionPending?: boolean } = {}): Port.WorkspaceHoldReason | null {
    if (this.initState.status === 'ready') return null;
    if (this.initState.status === 'schema-unsupported') return 'schema-unsupported';
    // Configuration may have arrived, or the workspace may have been frozen.
    this.initState = this.initialize();
    if (this.initState.status === 'ready') return null;
    if (this.initState.status === 'conversion-pending') {
      return options.allowConversionPending ? null : 'maintenance';
    }
    if (this.initState.status === 'schema-unsupported') return 'schema-unsupported';
    if (this.initState.status === 'uninitialized') return 'workspace-uninitialized';
    if (this.initState.status === 'unconfigured') return 'workspace-unconfigured';
    return 'workspace-identity-mismatch';
  }

  // ---------- Readiness & researcher AI budget ----------

  async readiness(): Promise<Port.StoreReadiness> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return operator.readiness(this.ws);
  }

  async admitResearcherAiRequest(input: Port.ResearcherAiAdmissionInput): Promise<Port.AdmissionOutcome> {
    const held = this.requireInitialized();
    if (held) return { status: 'held', reason: held };
    return budget.admitResearcherAiRequest(this.ws, input);
  }

  // ---------- 6.0 methods ----------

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
  async createStudy(input: M.CreateStudyInput): Promise<ObjectReply<'createStudy'>> {
    return this.researcher('createStudy', input, project, revisions.createStudy);
  }
  async saveStudyFraming(input: M.SaveStudyFramingInput): Promise<ObjectReply<'saveStudyFraming'>> {
    return this.researcher('saveStudyFraming', input, study, revisions.saveStudyFraming);
  }
  async saveInterviewProtocol(input: M.SaveInterviewProtocolInput): Promise<ObjectReply<'saveInterviewProtocol'>> {
    return this.researcher('saveInterviewProtocol', input, study, revisions.saveInterviewProtocol);
  }
  async saveInterviewProtocolV9(input: Rpc.SaveInterviewProtocolV9RpcInput): Promise<ObjectReply<'saveInterviewProtocol'>> {
    return this.researcher('saveInterviewProtocol', input, study, revisions.saveInterviewProtocolV9);
  }
  async saveAnalysisProtocol(input: M.SaveAnalysisProtocolInput): Promise<ObjectReply<'saveAnalysisProtocol'>> {
    return this.researcher('saveAnalysisProtocol', input, study, revisions.saveAnalysisProtocol);
  }
  async saveAnalysisProtocolV9(input: Rpc.SaveAnalysisProtocolV9RpcInput): Promise<ObjectReply<'saveAnalysisProtocol'>> {
    return this.researcher('saveAnalysisProtocol', input, study, revisions.saveAnalysisProtocolV9);
  }
  async saveRevision(input: M.SaveRevisionInput): Promise<ObjectReply<'saveRevision'>> {
    return this.researcher('saveRevision', input, saveTarget, revisions.saveRevision);
  }
  async saveRevisionV7(input: M.SaveRevisionInput): Promise<ObjectReply<'saveRevision'>> {
    return this.researcher('saveRevision', input, saveTarget, revisions.saveRevision);
  }
  async saveRevisionV8(input: M.SaveRevisionInput): Promise<ObjectReply<'saveRevision'>> {
    return this.researcher('saveRevision', input, saveTarget, revisions.saveRevisionV8);
  }
  async saveRevisionV9(input: Rpc.SaveRevisionV9RpcInput): Promise<ObjectReply<'saveRevision'>> {
    return this.researcher('saveRevision', input, saveTarget, revisions.saveRevisionV9);
  }
  async putStudyStimulus(input: M.PutStudyStimulusInput): Promise<ObjectReply<'putStudyStimulus'>> {
    return this.researcher('putStudyStimulus', input, study, revisions.putStudyStimulus);
  }
  async readStudyStimulus(input: M.ReadStudyStimulusInput): Promise<ObjectReply<'readStudyStimulus'>> {
    return this.researcher('readStudyStimulus', input, study, revisions.readStudyStimulus);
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
  async importInterview(input: M.ImportInterviewInput): Promise<ObjectReply<'importInterview'>> {
    return this.importInterviewV8(input);
  }
  async importInterviewV8(input: M.ImportInterviewInput): Promise<ObjectReply<'importInterview'>> {
    return this.researcher('importInterview', input, study, conversation.importInterview);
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
    return this.requestReadingV8(input);
  }
  async requestReadingV8(input: M.RequestReadingInput): Promise<ObjectReply<'requestReading'>> {
    return this.researcher('requestReading', input, interview, analysis.requestReading);
  }
  async requestReadingV9(input: Rpc.RequestReadingV9RpcInput): Promise<ObjectReply<'requestReading'>> {
    return this.researcher('requestReading', input, interview, analysis.requestReadingV9);
  }
  async requestCrossCase(input: M.RequestCrossCaseInput): Promise<ObjectReply<'requestCrossCase'>> {
    return this.requestCrossCaseV8(input);
  }
  async requestCrossCaseV8(input: M.RequestCrossCaseInput): Promise<ObjectReply<'requestCrossCase'>> {
    return this.researcher('requestCrossCase', input, study, analysis.requestCrossCase);
  }
  async requestCrossCaseV9(input: Rpc.RequestCrossCaseV9RpcInput): Promise<ObjectReply<'requestCrossCase'>> {
    return this.researcher('requestCrossCase', input, study, analysis.requestCrossCaseV9);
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
  async readParticipantStimulus(input: M.ReadParticipantStimulusInput): Promise<ObjectReply<'readParticipantStimulus'>> {
    return this.open(input, conversation.readParticipantStimulus);
  }
  async admitTranscription(input: M.AdmitTranscriptionInput): Promise<ObjectReply<'admitTranscription'>> {
    return this.open(input, conversation.admitTranscription);
  }
  async admitSpeech(input: M.AdmitSpeechInput): Promise<ObjectReply<'admitSpeech'>> {
    return this.open(input, conversation.admitSpeech);
  }

  // Exploration notebook

  async reserveExploration(call: E.StudyCall<E.ExplorationReservation>): Promise<E.ExplorationReserveOutcome> {
    return this.reserveExplorationV8(call);
  }

  async reserveExplorationV8(call: E.StudyCall<E.ExplorationReservation>): Promise<E.ExplorationReserveOutcome> {
    if (this.requireInitialized()) return { status: 'held' };
    return exploration.reserve(this.ws, call.actor, call.input);
  }

  async lookupExploration(call: E.StudyCall<{ studyId: string; keyDigest: string; requestFingerprint: string }>): Promise<E.ExplorationLookupOutcome> {
    if (this.requireInitialized()) return { status: 'unavailable' };
    return exploration.lookup(this.ws, call.actor, call.input);
  }

  async getExploration(call: E.StudyCall<{ studyId: string; answerId: string }>): Promise<E.ExplorationReadOutcome> {
    if (this.requireInitialized()) return { status: 'unavailable' };
    return exploration.get(this.ws, call.actor, call.input);
  }

  async listExplorations(call: E.StudyCall<{ studyId: string; maximum: number; pageSize?: number; cursor?: string | null }>): Promise<E.ExplorationListOutcome> {
    if (this.requireInitialized()) return { status: 'unavailable' };
    return exploration.list(this.ws, call.actor, call.input);
  }

  async completeExploration(call: E.StudyCall<E.CompleteExplorationInput>): Promise<E.ExplorationWriteOutcome> {
    if (this.requireInitialized()) return { status: 'held' };
    return exploration.complete(this.ws, call.actor, call.input);
  }

  async failExploration(call: E.StudyCall<E.FailExplorationInput>): Promise<E.ExplorationWriteOutcome> {
    if (this.requireInitialized()) return { status: 'held' };
    return exploration.fail(this.ws, call.actor, call.input);
  }

  async reserveFollowupDraft(call: E.StudyCall<E.ReserveFollowupDraftInput>): Promise<E.ReserveFollowupDraftOutcome> {
    if (this.requireInitialized()) return { status: 'held' };
    return exploration.reserveFollowupDraft(this.ws, call.actor, call.input);
  }

  async settleFollowupDraft(call: E.StudyCall<E.SettleFollowupDraftInput>): Promise<E.SettleFollowupDraftOutcome> {
    if (this.requireInitialized()) return { status: 'held' };
    return exploration.settleFollowupDraft(this.ws, call.actor, call.input);
  }

  // ---------- Operator surface (OPS) ----------

  async operatorStatus(): Promise<Rpc.OperatorStatusOutcome> {
    const held = this.requireInitialized({ allowConversionPending: true });
    if (held) return { status: 'held', reason: held };
    return operator.operatorStatus(this.ws);
  }

  async transitionMaintenance(input: Rpc.MaintenanceTransitionInput): Promise<Rpc.MaintenanceTransitionOutcome> {
    const held = this.requireInitialized({ allowConversionPending: true });
    if (held) return { status: 'held', reason: held };
    const outcome = await operator.transitionMaintenance(this.ws, input);
    if ((outcome.status === 'transitioned' || outcome.status === 'already') && outcome.state === 'frozen') {
      this.initState = this.initialize();
    }
    return outcome;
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
