// Open-format builders for Export v2: Markdown transcripts, consent pages,
// interviewer instruction appendices, CSV tables, JSON/JSONL records, and
// integrity manifests. Pure functions over ReadExportStudyReply and ExportItem:
// plain facts as stored, never reconstructed from live settings.

import { ENDING_WORDS } from '@/components/ui/words';
import { analysisStatus } from '@/lib/analysisState';
import type { Ending, Execution, ProfileUpdate, Turn } from '@/lib/conversation/types';
import { formatRecordingOffset } from '@/lib/import/timestamps';
import {
  LANGUAGE_ENGLISH_NAMES,
  LANGUAGE_NATIVE_NAMES,
  LANGUAGE_TAGS,
  type InterviewLanguage,
} from '@/lib/i18n/languages';
import { shortInterviewId } from '@/lib/interviewId';
import type { Person } from '@/lib/people/types';
import { renderConsentPage } from '@/lib/protocol/consentPage';
import { isLiveInterviewConfigured } from '@/lib/protocol/slices';
import type { Code, GuideItem, ModelChoice, StudyRevision } from '@/lib/protocol/types';
import { ANALYSIS_EFFORT } from '@/lib/providers/effort';
import {
  effectivePassages,
  selectPinnedReading,
  type EffectivePassage,
  type ModelPassage,
  type PersonPassage,
} from '@/lib/reading/passages';
import { positionsOf } from '@/lib/reading/positions';
import { targetKey, type Memo, type Passage, type PassageCode, type ResearcherDecision } from '@/lib/reading/types';
import type { StimulusMilestoneEvent } from '@/lib/stimulus/bridge';
import type { ExportItem, ExportReading, ReadExportStudyReply } from '@/lib/storage/methods';
import type { ProfileFieldStatus } from '@/types';
import { analysisCsvHeader, analysisCsvRow, DEFINITION_UNAVAILABLE } from '../analysisFiles';
import { escapeMarkdownInline, quoteBlock } from '../transcriptsMarkdown';

export const EXPORT_V2_SCHEMA = 'openinterviewer.export.v2';
export const EXPORT_INTERVIEW_V2_SCHEMA = 'openinterviewer.interview.v2';
export const EXPORT_MANIFEST_V2_SCHEMA = 'openinterviewer.export-manifest.v2';

export type FoundExportStudy = Extract<ReadExportStudyReply, { status: 'found' }>;

export interface ExportManifestFile {
  name: string;
  bytes: number;
  sha256: string;
}

export interface StudyExportManifest {
  schema: typeof EXPORT_MANIFEST_V2_SCHEMA;
  complete: true;
  scope: 'study';
  studyId: string;
  studyName: string;
  exportedAt: string;
  currentVersion: number;
  counts: {
    versions: number;
    interviews: number;
    turns: number;
    readings: number;
    passages: number;
    codes: number;
    memos: number;
    comparisons: number;
  };
  files: ExportManifestFile[];
}

export interface ProjectExportManifest {
  schema: typeof EXPORT_MANIFEST_V2_SCHEMA;
  complete: true;
  scope: 'project';
  projectId: string;
  projectName: string;
  exportedAt: string;
  counts: {
    studies: number;
    interviews: number;
  };
  studies: Array<{
    studyId: string;
    studyName: string;
    directory: string;
    interviews: number;
  }>;
  files: ExportManifestFile[];
}

export interface StudyExportContext {
  study: FoundExportStudy;
  peopleById: ReadonlyMap<string, Person>;
  revisionsByNumber: ReadonlyMap<number, StudyRevision>;
  codeLabelsByRevision: ReadonlyMap<number, ReadonlyMap<string, string>>;
  codeLabelsById: ReadonlyMap<string, string>;
  codesInOrder: ExportCodeEntry[];
}

export interface ExportCodeEntry {
  id: string;
  label: string;
  definition: string | null;
  addedById: string;
  addedByName: string;
  firstVersion: number;
  inCurrentVersion: boolean;
}

const MAX_DATE_MS = 8_640_000_000_000_000;

function isoUtc(timestamp: number | null | undefined): string | null {
  return typeof timestamp === 'number' && Number.isFinite(timestamp) && Math.abs(timestamp) <= MAX_DATE_MS
    ? new Date(timestamp).toISOString()
    : null;
}

export function personName(peopleById: ReadonlyMap<string, Person>, personId: string): string {
  const person = peopleById.get(personId);
  if (!person) return 'unknown';
  return person.name ?? person.email;
}

export function buildStudyExportContext(found: FoundExportStudy): StudyExportContext {
  const peopleById = new Map(found.people.map((person) => [person.id, person]));
  const revisionsByNumber = new Map(found.revisions.map((rev) => [rev.revision, rev]));
  const currentRevision = found.revisions.find((rev) => rev.revision === found.study.revision)
    ?? found.revisions.at(-1);
  const currentCodeIds = new Set(currentRevision?.protocol.reading.codebook.map((code) => code.id) ?? []);

  // Preserve current codebook order first, followed by codes from earlier versions removed later.
  const firstSeenVersion = new Map<string, number>();
  const latestCode = new Map<string, Code>();
  for (const rev of found.revisions) {
    for (const code of rev.protocol.reading.codebook) {
      if (!firstSeenVersion.has(code.id)) firstSeenVersion.set(code.id, rev.revision);
      latestCode.set(code.id, code);
    }
  }

  const codesInOrder: ExportCodeEntry[] = [];
  const seen = new Set<string>();
  const pushCode = (code: Code) => {
    if (seen.has(code.id)) return;
    seen.add(code.id);
    codesInOrder.push({
      id: code.id,
      label: code.label,
      definition: code.definition ?? null,
      addedById: code.addedBy,
      addedByName: personName(peopleById, code.addedBy),
      firstVersion: firstSeenVersion.get(code.id) ?? found.study.revision,
      inCurrentVersion: currentCodeIds.has(code.id),
    });
  };
  for (const code of currentRevision?.protocol.reading.codebook ?? []) pushCode(code);
  for (const code of latestCode.values()) pushCode(code);

  const codeLabelsByRevision = new Map<number, ReadonlyMap<string, string>>(
    found.revisions.map((rev) => [
      rev.revision,
      new Map(rev.protocol.reading.codebook.map((code) => [code.id, code.label])),
    ]),
  );
  const codeLabelsById = new Map(codesInOrder.map((code) => [code.id, code.label]));
  return { study: found, peopleById, revisionsByNumber, codeLabelsByRevision, codeLabelsById, codesInOrder };
}

function truncateCodePoints(value: string, maxCodePoints: number): string {
  return Array.from(value).slice(0, maxCodePoints).join('');
}

export function slugifyExportName(raw: string, fallbackPrefix: string, id: string): string {
  const clean = truncateCodePoints(
    (raw || '')
      .normalize('NFKC')
      .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
    72,
  );
  const ascii = clean
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return ascii || `${fallbackPrefix}-${id.slice(0, 8).toLowerCase()}`;
}

export function exportContentDisposition(rawName: string, fallbackPrefix: string, id: string, suffix: string): string {
  const clean = truncateCodePoints(
    (rawName || '')
      .normalize('NFKC')
      .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
    72,
  );
  const ascii = slugifyExportName(rawName, fallbackPrefix, id);
  const fallback = `${ascii}${suffix}`;
  const utf8 = `${clean || `${fallbackPrefix}-${id.slice(0, 8)}`}${suffix}`;
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(utf8)}`;
}

// ---------- Consent pages & instruction appendices ----------

export function consentEntryName(version: number, language: InterviewLanguage): string {
  return `consent/version-${version}-${language}.md`;
}

export function instructionsEntryName(version: number): string {
  return `instructions/version-${version}.md`;
}

export function interviewProtocolEntryName(version: number): string {
  return `interview-protocol/version-${version}.md`;
}

export function analysisProtocolEntryName(version: number): string {
  return `analysis-protocol/version-${version}.md`;
}

export function stimulusEntryName(stimulusId: string): string {
  return `stimulus/${stimulusId}.html`;
}

export function renderConsentPageMarkdown(
  revision: StudyRevision,
  language: InterviewLanguage,
  peopleById: ReadonlyMap<string, Person>,
): string {
  const page = renderConsentPage(revision.protocol, language);
  const english = LANGUAGE_ENGLISH_NAMES[language];
  const native = LANGUAGE_NATIVE_NAMES[language];
  const languageLabel = native === english ? english : `${english} (${native})`;
  const savedBy = revision.createdBy === 'upgrade'
    ? 'upgrade to 6.0'
    : personName(peopleById, revision.createdBy.by);

  const lines: string[] = [
    `# ${escapeMarkdownInline(page.name)}`,
    '',
    `- Version: ${revision.revision}`,
    `- Language: ${languageLabel} (${LANGUAGE_TAGS[language]})`,
    `- Saved: ${isoUtc(revision.createdAt) ?? 'unknown'}`,
    `- Saved by: ${escapeMarkdownInline(savedBy)}`,
    '',
    '---',
    '',
  ];
  if (page.label !== null) {
    lines.push(escapeMarkdownInline(page.label), '');
  }
  for (const block of page.blocks) {
    if (block !== null) {
      lines.push(block.replace(/\r\n?/g, '\n'), '');
    }
  }
  if (page.acceptLabel !== null) {
    lines.push('---', '', `Accept button: ${escapeMarkdownInline(page.acceptLabel)}`, '');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

function renderGuideItemLine(item: GuideItem, position: number): string[] {
  if (item.kind === 'profile') {
    const req = item.field.required ? 'required' : 'optional';
    const opts = item.field.options && item.field.options.length > 0
      ? ` (options: ${item.field.options.map(escapeMarkdownInline).join(', ')})`
      : '';
    return [`${position}. [profile · ${req} · id: \`${item.id}\`] ${escapeMarkdownInline(item.field.label)}${opts}`];
  }
  const out = [`${position}. [${item.kind} · id: \`${item.id}\`] ${escapeMarkdownInline(item.text)}`];
  for (const probe of item.probes) {
    out.push(`   - Probe: ${escapeMarkdownInline(probe)}`);
  }
  return out;
}

export function renderInstructionsMarkdown(
  revision: StudyRevision,
  peopleById: ReadonlyMap<string, Person>,
): string {
  const { protocol } = revision;
  const savedBy = revision.createdBy === 'upgrade'
    ? 'upgrade to 6.0'
    : personName(peopleById, revision.createdBy.by);

  const lines: string[] = [
    `# ${escapeMarkdownInline(protocol.name)} — version ${revision.revision}`,
    '',
    `- Study ID: ${escapeMarkdownInline(revision.studyId)}`,
    `- Version: ${revision.revision}`,
    `- Saved: ${isoUtc(revision.createdAt) ?? 'unknown'}`,
    `- Saved by: ${escapeMarkdownInline(savedBy)}`,
    `- Languages: ${protocol.languages.map((lang) => `${LANGUAGE_ENGLISH_NAMES[lang]} (${LANGUAGE_TAGS[lang]})`).join(', ')}`,
    `- Voice input: ${protocol.voice}`,
    `- Unfinished interviews: ${protocol.unfinished}`,
    `- Interviewer model: ${escapeMarkdownInline(protocol.models.interview.model)} (${protocol.models.interview.provider})`,
    `- Interviewer reasoning: ${protocol.models.interview.effort ?? protocol.conversationReasoning}`,
    `- Reading model: ${escapeMarkdownInline(protocol.models.reading.model)} (${protocol.models.reading.provider})`,
    `- Reading reasoning: ${protocol.models.reading.effort ?? ANALYSIS_EFFORT}`,
    `- Comparison model: ${escapeMarkdownInline(protocol.models.crossCase.model)} (${protocol.models.crossCase.provider})`,
    `- Comparison reasoning: ${protocol.models.crossCase.effort ?? ANALYSIS_EFFORT}`,
    `- Explore model: ${escapeMarkdownInline(protocol.models.explore.model)} (${protocol.models.explore.provider})`,
    `- Explore reasoning: ${protocol.models.explore.effort ?? ANALYSIS_EFFORT}`,
    '',
    '## Research context',
    '',
    `- Research question: ${escapeMarkdownInline(protocol.researchQuestion || 'none')}`,
    ...(protocol.description ? [`- Description: ${escapeMarkdownInline(protocol.description)}`] : []),
    ...(protocol.topicAreas.length > 0
      ? [`- Topic areas: ${protocol.topicAreas.map(escapeMarkdownInline).join('; ')}`]
      : []),
    '',
    '## Interview guide',
    '',
  ];
  if (protocol.guide.length === 0) {
    lines.push('No guide items.', '');
  } else {
    protocol.guide.forEach((item, index) => {
      lines.push(...renderGuideItemLine(item, index + 1));
    });
    lines.push('');
  }

  lines.push('## Interviewer instructions', '');
  if (protocol.instructions.length === 0) {
    lines.push('No custom instruction blocks.', '');
  } else {
    for (const block of protocol.instructions) {
      lines.push(`### ${escapeMarkdownInline(block.title || 'Untitled instruction')}`, '', quoteBlock(block.text), '');
    }
  }

  if (protocol.stimulus) {
    const { stimulus } = protocol;
    lines.push(
      '## Prototype stimulus',
      '',
      `- Title: ${escapeMarkdownInline(stimulus.title || 'none')}`,
      `- Task: ${escapeMarkdownInline(stimulus.task || 'none')}`,
      stimulus.source.kind === 'url'
        ? `- Source: External URL (${escapeMarkdownInline(stimulus.source.url)})`
        : `- Source: Uploaded HTML (\`${stimulusEntryName(stimulus.source.stimulusId)}\`, SHA-256 \`${stimulus.source.sha256}\`)`,
      '',
    );
  }

  lines.push(
    '## Reading focus and codebook',
    '',
    `- Reading language: ${LANGUAGE_ENGLISH_NAMES[protocol.reading.language]} (${LANGUAGE_TAGS[protocol.reading.language]})`,
    `- Focus: ${escapeMarkdownInline(protocol.reading.focus || 'none')}`,
    '',
  );
  if (protocol.reading.codebook.length === 0) {
    lines.push('No codes in this version.', '');
  } else {
    for (const code of protocol.reading.codebook) {
      const def = code.definition ? ` — ${escapeMarkdownInline(code.definition)}` : '';
      const author = personName(peopleById, code.addedBy);
      lines.push(`- **${escapeMarkdownInline(code.label)}** (\`${code.id}\`, added by ${escapeMarkdownInline(author)})${def}`);
    }
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

export function renderInterviewProtocolMarkdown(
  revision: StudyRevision,
  peopleById: ReadonlyMap<string, Person>,
  options?: { liveCollectionUsed?: boolean },
): string {
  const { protocol } = revision;
  const savedBy = revision.createdBy === 'upgrade'
    ? 'upgrade to 6.0'
    : personName(peopleById, revision.createdBy.by);

  const lines: string[] = [
    `# ${escapeMarkdownInline(protocol.name)} — interview protocol`,
    '',
    `- Study ID: ${escapeMarkdownInline(revision.studyId)}`,
    `- Version: ${revision.revision}`,
    `- Saved: ${isoUtc(revision.createdAt) ?? 'unknown'}`,
    `- Saved by: ${escapeMarkdownInline(savedBy)}`,
    '',
    '## Research context',
    '',
    `- Research question: ${escapeMarkdownInline(protocol.researchQuestion || 'none')}`,
    ...(protocol.description ? [`- Description: ${escapeMarkdownInline(protocol.description)}`] : []),
    ...(protocol.topicAreas.length > 0
      ? [`- Topic areas: ${protocol.topicAreas.map(escapeMarkdownInline).join('; ')}`]
      : []),
    ...(protocol.parentStudyId
      ? [`- Follow-up to study: ${escapeMarkdownInline(protocol.parentStudyId)}`]
      : []),
    '',
    '## Interview guide',
    '',
  ];

  if (protocol.guide.length === 0) {
    lines.push('No guide items.', '');
  } else {
    protocol.guide.forEach((item, index) => {
      lines.push(...renderGuideItemLine(item, index + 1));
    });
    lines.push('');
  }

  if (protocol.stimulus) {
    const { stimulus } = protocol;
    lines.push(
      '## Prototype stimulus',
      '',
      `- Title: ${escapeMarkdownInline(stimulus.title || 'none')}`,
      `- Task: ${escapeMarkdownInline(stimulus.task || 'none')}`,
      stimulus.source.kind === 'url'
        ? `- Source: External URL (${escapeMarkdownInline(stimulus.source.url)})`
        : `- Source: Uploaded HTML (\`${stimulusEntryName(stimulus.source.stimulusId)}\`, SHA-256 \`${stimulus.source.sha256}\`)`,
      ...(stimulus.source.kind === 'html' && stimulus.source.observeInteractions === true
        ? ['- Observed interactions: enabled']
        : []),
      '',
    );
  }

  if (Boolean(options?.liveCollectionUsed) || isLiveInterviewConfigured(protocol)) {
    lines.push(
      '## Live AI interviewer',
      '',
      `- Languages: ${protocol.languages.map((lang) => `${LANGUAGE_ENGLISH_NAMES[lang]} (${LANGUAGE_TAGS[lang]})`).join(', ')}`,
      `- Interviewer model: ${escapeMarkdownInline(protocol.models.interview.model)} (${protocol.models.interview.provider})`,
      `- Interviewer reasoning: ${protocol.models.interview.effort ?? protocol.conversationReasoning}`,
      `- Voice input: ${protocol.voice}`,
      `- Spoken interviewer questions: ${protocol.interviewerVoice ?? 'off'}`,
      `- Unfinished interviews: ${protocol.unfinished}`,
      ...(protocol.researcherContact ? [`- Researcher contact: ${escapeMarkdownInline(protocol.researcherContact)}`] : []),
      '',
    );
    if (protocol.instructions.length === 0) {
      lines.push('No custom instruction blocks.', '');
    } else {
      for (const block of protocol.instructions) {
        lines.push(`### ${escapeMarkdownInline(block.title || 'Untitled instruction')}`, '', quoteBlock(block.text), '');
      }
    }
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

export function renderAnalysisProtocolMarkdown(
  revision: StudyRevision,
  peopleById: ReadonlyMap<string, Person>,
): string {
  const { protocol } = revision;
  const savedBy = revision.createdBy === 'upgrade'
    ? 'upgrade to 6.0'
    : personName(peopleById, revision.createdBy.by);

  const lines: string[] = [
    `# ${escapeMarkdownInline(protocol.name)} — analysis protocol`,
    '',
    `- Study ID: ${escapeMarkdownInline(revision.studyId)}`,
    `- Version: ${revision.revision}`,
    `- Saved: ${isoUtc(revision.createdAt) ?? 'unknown'}`,
    `- Saved by: ${escapeMarkdownInline(savedBy)}`,
    '',
    '## Research question',
    '',
    escapeMarkdownInline(protocol.researchQuestion || 'none'),
    '',
    '## Reading focus and language',
    '',
    `- Output language: ${LANGUAGE_ENGLISH_NAMES[protocol.reading.language]} (${LANGUAGE_TAGS[protocol.reading.language]})`,
    `- Focus: ${escapeMarkdownInline(protocol.reading.focus || 'none')}`,
    '',
    '## Analysis models',
    '',
    `- Reading model: ${escapeMarkdownInline(protocol.models.reading.model)} (${protocol.models.reading.provider})`,
    `- Reading reasoning: ${protocol.models.reading.effort ?? ANALYSIS_EFFORT}`,
    `- Comparison model: ${escapeMarkdownInline(protocol.models.crossCase.model)} (${protocol.models.crossCase.provider})`,
    `- Comparison reasoning: ${protocol.models.crossCase.effort ?? ANALYSIS_EFFORT}`,
    `- Explore model: ${escapeMarkdownInline(protocol.models.explore.model)} (${protocol.models.explore.provider})`,
    `- Explore reasoning: ${protocol.models.explore.effort ?? ANALYSIS_EFFORT}`,
    '',
    '## Codebook',
    '',
  ];

  if (protocol.reading.codebook.length === 0) {
    lines.push('No codes in this version.', '');
  } else {
    for (const code of protocol.reading.codebook) {
      const def = code.definition ? ` — ${escapeMarkdownInline(code.definition)}` : '';
      const author = personName(peopleById, code.addedBy);
      lines.push(`- **${escapeMarkdownInline(code.label)}** (\`${code.id}\`, added by ${escapeMarkdownInline(author)})${def}`);
    }
    lines.push('');
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

// ---------- Normalized interview projection ----------

export interface ExportProfileEntry {
  fieldId: string;
  label: string;
  value: string | null;
  status: ProfileFieldStatus;
}

export interface ExportTurnEntry {
  /** 1-based position in the full stored transcript, preserving 5.x system positions. */
  turn: number;
  role: 'participant' | 'interviewer';
  speaker: string | null;
  at: string | null;
  /** Recording offset in milliseconds on imported turns, when recorded; never an absolute timestamp. */
  offsetMs?: number | null;
  text: string;
  messageId: string | null;
  execution: Execution | null;
  covered?: string[];
  revisit?: number[];
  profile?: ProfileUpdate[];
  concludes?: boolean;
  stimulusEvents?: StimulusMilestoneEvent[];
}

export interface ExportPassageEntry {
  id: string;
  source: 'person' | 'reading';
  readingId: string | null;
  readingGeneration: number | null;
  addedById: string | null;
  addedByName: string | null;
  span: { turn: number; start: number; end: number } | null;
  located: boolean;
  originalCodeId: string | null;
  originalCodeLabel: string | null;
  proposedCode: string | null;
  effectiveStatus: 'active' | 'excluded' | 'superseded-reading';
  effectiveCodeId: string | null;
  effectiveCodeLabel: string | null;
  decisionById: string | null;
  decisionByName: string | null;
  decisionAt: string | null;
  modelReason: string | null;
  text: string;
}

export interface ProjectedExportInterview {
  schema: typeof EXPORT_INTERVIEW_V2_SCHEMA;
  studyId: string;
  studyName: string;
  interview: {
    id: string;
    number: number;
    reference: string;
    format: 'v6' | 'imported' | 'v5' | 'unreadable';
    version: number | null;
    language: InterviewLanguage | null;
    languageTag: string | null;
    ending: Ending | null;
    endingLabel: string;
    acceptedAt: string | null;
    startedAt: string | null;
    completedAt: string | null;
  };
  imported: {
    at: string;
    by: string;
    byName: string;
    conductedAt: string | null;
    sourceLabel: string | null;
  } | null;
  models: {
    requestedInterview: ModelChoice | null;
    conversationReasoning: string | null;
    servedModels: string[];
    routedProviders: string[];
    releases: string[];
  };
  legacyV5: {
    consentHash: string | null;
    providerCommitment: string | null;
    consentTransport: string | null;
    analysisStatus: string;
    analysisProvider: string | null;
    analysisRequestedModel: string | null;
    analysisServedModel: string | null;
    analysisRoutedProvider: string | null;
    analysisTransport: string | null;
    synthesis: unknown;
  } | null;
  profile: ExportProfileEntry[];
  turns: ExportTurnEntry[];
  stimulusEvents: Array<StimulusMilestoneEvent & { turn: number }>;
  readings: Array<{
    id: string;
    runId: string;
    generation: number | null;
    specVersion: number | null;
    requestedModel: ModelChoice | null;
    execution: Execution | null;
    completedAt: string | null;
    summary: string | null;
  }>;
  passages: ExportPassageEntry[];
  effectivePassages: EffectivePassage[];
  decisions: Array<{
    version: number;
    by: string;
    byName: string;
    at: string | null;
    target: ResearcherDecision['target'];
    change: ResearcherDecision['change'];
  }>;
  memos: Array<{
    id: string;
    target: Memo['target'];
    by: string;
    byName: string;
    at: string | null;
    editedAt: string | null;
    text: string;
  }>;
}

function foldV6Profile(turns: readonly Turn[], revision: StudyRevision | undefined): ExportProfileEntry[] {
  const definitions = new Map<string, string>();
  for (const item of revision?.protocol.guide ?? []) {
    if (item.kind === 'profile') definitions.set(item.id, item.field.label);
  }
  const updates = new Map<string, ProfileUpdate>();
  for (const turn of turns) {
    if (turn.role !== 'interviewer') continue;
    for (const update of turn.profile) {
      updates.set(update.fieldId, update);
    }
  }
  const entries: ExportProfileEntry[] = [];
  const seen = new Set<string>();
  for (const [fieldId, label] of definitions.entries()) {
    seen.add(fieldId);
    const update = updates.get(fieldId);
    entries.push({
      fieldId,
      label,
      value: update ? update.value : null,
      status: update ? update.status : 'pending',
    });
  }
  for (const [fieldId, update] of updates.entries()) {
    if (seen.has(fieldId)) continue;
    entries.push({
      fieldId,
      label: DEFINITION_UNAVAILABLE,
      value: update.value,
      status: update.status,
    });
  }
  return entries;
}

function resolveCodeParts(
  code: PassageCode | null,
  codeLabelsById: ReadonlyMap<string, string>,
  fallbackLabelsById?: ReadonlyMap<string, string>,
): { codeId: string | null; label: string | null; proposed: string | null } {
  if (!code) return { codeId: null, label: null, proposed: null };
  if ('codeId' in code) {
    return {
      codeId: code.codeId,
      label: codeLabelsById.get(code.codeId) ?? fallbackLabelsById?.get(code.codeId) ?? code.codeId,
      proposed: null,
    };
  }
  return { codeId: null, label: code.proposed, proposed: code.proposed };
}

export function projectExportInterview(ctx: StudyExportContext, item: ExportItem): ProjectedExportInterview {
  const currentRev = ctx.revisionsByNumber.get(ctx.study.study.revision) ?? ctx.study.revisions.at(-1);
  const defaultStudyName = currentRev?.protocol.name ?? ctx.study.study.id;
  const { transcript, interview } = item;

  let format: 'v6' | 'imported' | 'v5' | 'unreadable' = 'unreadable';
  let version: number | null = null;
  let language: InterviewLanguage | null = null;
  let startedAtMs: number | null = null;
  let completedAtMs: number | null = interview.completedAt;
  let studyName = defaultStudyName;
  let requestedInterview: ModelChoice | null = null;
  let conversationReasoning: string | null = null;
  const servedModels: string[] = [];
  const routedProviders: string[] = [];
  const releases: string[] = [];
  let profile: ExportProfileEntry[] = [];
  let turns: ExportTurnEntry[] = [];
  const stimulusEvents: Array<StimulusMilestoneEvent & { turn: number }> = [];
  let imported: ProjectedExportInterview['imported'] = null;
  let legacyV5: ProjectedExportInterview['legacyV5'] = null;

  if (transcript.kind === 'turns') {
    format = 'v6';
    version = transcript.revision;
    language = transcript.language;
    const rev = ctx.revisionsByNumber.get(transcript.revision);
    if (rev) {
      studyName = rev.protocol.name;
      requestedInterview = rev.protocol.models.interview;
      conversationReasoning = rev.protocol.models.interview.effort ?? rev.protocol.conversationReasoning;
    }
    startedAtMs = transcript.turns[0]?.at ?? item.acceptedAt ?? null;
    const eventsBySeq = new Map<number, StimulusMilestoneEvent[]>();
    for (const ev of item.stimulusEvents ?? []) {
      const milestone: StimulusMilestoneEvent = {
        kind: ev.kind,
        label: ev.label,
        detail: ev.detail ?? null,
        atMs: ev.atMs,
      };
      const bucket = eventsBySeq.get(ev.forSeq);
      if (bucket) bucket.push(milestone);
      else eventsBySeq.set(ev.forSeq, [milestone]);
    }
    const matchedSeqs = new Set<number>();
    const seenModels = new Set<string>();
    const seenRouted = new Set<string>();
    const seenReleases = new Set<string>();
    turns = transcript.turns.map((turn, idx): ExportTurnEntry => {
      const turnNumber = idx + 1;
      const turnEvents = eventsBySeq.get(turn.seq);
      if (turnEvents && turnEvents.length > 0) {
        matchedSeqs.add(turn.seq);
        for (const ev of turnEvents) {
          stimulusEvents.push({ turn: turnNumber, ...ev });
        }
      }
      if (turn.role === 'interviewer') {
        if (turn.execution.model && !seenModels.has(turn.execution.model)) {
          seenModels.add(turn.execution.model);
          servedModels.push(turn.execution.model);
        }
        if (turn.execution.routedProvider && !seenRouted.has(turn.execution.routedProvider)) {
          seenRouted.add(turn.execution.routedProvider);
          routedProviders.push(turn.execution.routedProvider);
        }
        if (turn.execution.release && !seenReleases.has(turn.execution.release)) {
          seenReleases.add(turn.execution.release);
          releases.push(turn.execution.release);
        }
        return {
          turn: turnNumber,
          role: 'interviewer',
          speaker: null,
          at: isoUtc(turn.at),
          text: turn.text,
          messageId: null,
          execution: turn.execution,
          covered: turn.covered,
          revisit: turn.revisit,
          profile: turn.profile,
          concludes: turn.concludes,
          ...(turnEvents && turnEvents.length > 0 ? { stimulusEvents: turnEvents } : {}),
        };
      }
      return {
        turn: turnNumber,
        role: 'participant',
        speaker: null,
        at: isoUtc(turn.at),
        text: turn.text,
        messageId: turn.messageId,
        execution: null,
        ...(turnEvents && turnEvents.length > 0 ? { stimulusEvents: turnEvents } : {}),
      };
    });
    for (const [forSeq, unmatched] of eventsBySeq.entries()) {
      if (matchedSeqs.has(forSeq)) continue;
      for (const ev of unmatched) {
        stimulusEvents.push({ turn: forSeq, ...ev });
      }
    }
    profile = foldV6Profile(transcript.turns, rev);
  } else if (transcript.kind === 'imported') {
    format = 'imported';
    version = null;
    language = transcript.language;
    startedAtMs = transcript.conductedAt;
    completedAtMs = transcript.conductedAt;
    imported = {
      at: new Date(transcript.importedAt).toISOString(),
      by: transcript.importedBy,
      byName: personName(ctx.peopleById, transcript.importedBy),
      conductedAt: isoUtc(transcript.conductedAt),
      sourceLabel: transcript.sourceLabel,
    };
    turns = transcript.turns.map((turn, idx): ExportTurnEntry => ({
      turn: idx + 1,
      role: turn.role,
      speaker: turn.speaker,
      at: null,
      offsetMs: turn.offsetMs ?? null,
      text: turn.text,
      messageId: null,
      execution: null,
    }));
  } else if (transcript.kind === 'v5') {
    format = 'v5';
    const record = transcript.record;
    studyName = record.studyName || defaultStudyName;
    version = record.studyRevision ?? null;
    language = record.interviewLanguage ?? null;
    startedAtMs = record.createdAt;
    if (record.conductedByProvider && record.conductedByModel) {
      requestedInterview = { provider: record.conductedByProvider, model: record.conductedByModel };
    }
    if (record.collectionConfig) {
      conversationReasoning = record.collectionConfig.enableReasoning ? 'medium' : 'low';
    }
    const positions = positionsOf(transcript);
    const rawMessages = Array.isArray(record.transcript) ? record.transcript : [];
    turns = positions.flatMap((pos, index): ExportTurnEntry[] => {
      if (pos.role === 'system') return [];
      const raw = rawMessages[index];
      return [{
        turn: index + 1,
        role: pos.role,
        speaker: null,
        at: isoUtc(raw?.timestamp),
        text: pos.text,
        messageId: typeof raw?.id === 'string' ? raw.id : null,
        execution: null,
      }];
    });
    const schemaById = new Map(
      (record.collectionConfig?.profileSchema ?? []).map((field) => [field.id, field.label]),
    );
    profile = (record.participantProfile?.fields ?? []).map((field) => ({
      fieldId: field.fieldId,
      label: schemaById.get(field.fieldId) ?? DEFINITION_UNAVAILABLE,
      value: field.value,
      status: field.status,
    }));
    legacyV5 = {
      consentHash: record.consentHash ?? null,
      providerCommitment: record.providerCommitment ?? null,
      consentTransport: record.consentTransport ?? null,
      analysisStatus: analysisStatus(record),
      analysisProvider: record.aiProvider ?? null,
      analysisRequestedModel: record.requestedAiModel ?? null,
      analysisServedModel: record.aiModel ?? null,
      analysisRoutedProvider: record.routedProvider ?? null,
      analysisTransport: record.aiTransport ?? (record.synthesis ? 'direct' : null),
      synthesis: record.synthesis ?? null,
    };
  }

  const ending = interview.ended?.how ?? null;
  const endingLabel = format === 'imported' ? 'imported' : ending ? ENDING_WORDS[ending] : 'unknown';

  const readingGenerationById = new Map<string, number | null>(
    item.readings.map((reading) => [reading.id, reading.generation ?? null]),
  );
  const readingSpecRevisionById = new Map<string, number | null>(
    item.readings.map((reading) => [reading.id, reading.specRevision ?? null]),
  );
  const pinnedReading: ExportReading | null = selectPinnedReading(item.readings, null);

  const decisionByPassageId = new Map<string, ResearcherDecision>();
  for (const decision of item.decisions) {
    if (decision.target.kind === 'passage') {
      decisionByPassageId.set(decision.target.passageId, decision);
    }
  }

  const pinnedModelPassages = item.passages.filter(
    (p): p is ModelPassage => p.source === 'reading' && p.readingId === pinnedReading?.id,
  );
  const allModelPassages = item.passages.filter((p): p is ModelPassage => p.source === 'reading');
  const personPassages = item.passages.filter((p): p is PersonPassage => p.source === 'person');
  const computedEffective = effectivePassages(pinnedModelPassages, personPassages, item.decisions, allModelPassages);

  const projectedPassages: ExportPassageEntry[] = item.passages.map((passage: Passage) => {
    const pinnedRevision = passage.source === 'reading'
      ? (readingSpecRevisionById.get(passage.readingId) ?? null)
      : null;
    const pinnedLabels = pinnedRevision !== null ? ctx.codeLabelsByRevision.get(pinnedRevision) : undefined;
    const orig = resolveCodeParts(passage.code, pinnedLabels ?? ctx.codeLabelsById, ctx.codeLabelsById);
    const decision = decisionByPassageId.get(passage.id);
    const isSuperseded = passage.source === 'reading' && passage.readingId !== pinnedReading?.id;
    let effectiveStatus: ExportPassageEntry['effectiveStatus'] = 'active';
    let effectiveCode: PassageCode | null = passage.code;

    if (decision?.change?.kind === 'set-code') {
      effectiveCode = decision.change.code;
    } else if (isSuperseded) {
      effectiveStatus = 'superseded-reading';
    } else if (decision?.change?.kind === 'exclude') {
      effectiveStatus = 'excluded';
      effectiveCode = null;
    }
    const eff = resolveCodeParts(effectiveCode, ctx.codeLabelsById);

    return {
      id: passage.id,
      source: passage.source,
      readingId: passage.source === 'reading' ? passage.readingId : null,
      readingGeneration: passage.source === 'reading' ? (readingGenerationById.get(passage.readingId) ?? null) : null,
      addedById: passage.source === 'person' ? passage.by : null,
      addedByName: passage.source === 'person' ? personName(ctx.peopleById, passage.by) : null,
      span: passage.span,
      located: passage.span !== null,
      originalCodeId: orig.codeId,
      originalCodeLabel: orig.label,
      proposedCode: orig.proposed,
      effectiveStatus,
      effectiveCodeId: eff.codeId,
      effectiveCodeLabel: eff.label,
      decisionById: decision && decision.change !== null ? decision.by : null,
      decisionByName: decision && decision.change !== null ? personName(ctx.peopleById, decision.by) : null,
      decisionAt: decision && decision.change !== null ? isoUtc(decision.at) : null,
      modelReason: passage.source === 'reading' ? passage.modelReason : null,
      text: passage.text,
    };
  });

  return {
    schema: EXPORT_INTERVIEW_V2_SCHEMA,
    studyId: interview.studyId,
    studyName,
    interview: {
      id: interview.id,
      number: interview.number,
      reference: shortInterviewId(interview.id),
      format,
      version,
      language,
      languageTag: language ? LANGUAGE_TAGS[language] : null,
      ending,
      endingLabel,
      acceptedAt: isoUtc(item.acceptedAt),
      startedAt: isoUtc(startedAtMs),
      completedAt: isoUtc(completedAtMs),
    },
    imported,
    models: {
      requestedInterview,
      conversationReasoning,
      servedModels,
      routedProviders,
      releases,
    },
    legacyV5,
    profile,
    turns,
    stimulusEvents,
    readings: item.readings.map((reading) => ({
      id: reading.id,
      runId: reading.runId,
      generation: reading.generation ?? null,
      specVersion: reading.specRevision ?? null,
      requestedModel: reading.model ?? null,
      execution: reading.execution ?? null,
      completedAt: isoUtc(reading.completedAt),
      summary: reading.summary,
    })),
    passages: projectedPassages,
    effectivePassages: computedEffective,
    decisions: item.decisions.map((decision) => ({
      version: decision.version,
      by: decision.by,
      byName: personName(ctx.peopleById, decision.by),
      at: isoUtc(decision.at),
      target: decision.target,
      change: decision.change,
    })),
    memos: item.memos.map((memo) => ({
      id: memo.id,
      target: memo.target,
      by: memo.by,
      byName: personName(ctx.peopleById, memo.by),
      at: isoUtc(memo.at),
      editedAt: isoUtc(memo.editedAt),
      text: memo.text,
    })),
  };
}

// ---------- Markdown transcripts (v2) ----------

export function transcriptsV2CompleteMarker(studyId: string, count: number): string {
  return `<!-- openinterviewer-export-v2 complete: ${studyId}; ${count} ${count === 1 ? 'interview' : 'interviews'} -->`;
}

export function hasTranscriptsV2CompleteMarker(text: string): boolean {
  const lastLine = text.trimEnd().split('\n').pop() ?? '';
  return /^<!-- openinterviewer-export-v2 complete: [A-Za-z0-9-]+; \d+ interviews? -->$/.test(lastLine);
}

export function projectTranscriptsV2CompleteMarker(projectId: string, studies: number, interviews: number): string {
  return `<!-- openinterviewer-project-export-v2 complete: ${projectId}; ${studies} ${studies === 1 ? 'study' : 'studies'}; ${interviews} ${interviews === 1 ? 'interview' : 'interviews'} -->`;
}

export function hasProjectTranscriptsV2CompleteMarker(text: string): boolean {
  const lines = text.trimEnd().split('\n');
  const final = /^<!-- openinterviewer-project-export-v2 complete: ([A-Za-z0-9-]+); (\d+) stud(?:y|ies); (\d+) interviews? -->$/.exec(
    lines.at(-1) ?? '',
  );
  if (!final) return false;
  const expectedStudies = Number(final[2]);
  const expectedInterviews = Number(final[3]);
  const header = lines.filter((line) => /^<!-- openinterviewer-project-export-v2 studies: \d+ -->$/.test(line));
  if (header.length !== 1 || header[0] !== `<!-- openinterviewer-project-export-v2 studies: ${expectedStudies} -->`) {
    return false;
  }
  const members = [
    ...text.matchAll(/^<!-- openinterviewer-project-export-v2 study: ([A-Za-z0-9-]+); (\d+) interviews? -->$/gm),
  ];
  const inner = [
    ...text.matchAll(/^<!-- openinterviewer-export-v2 complete: ([A-Za-z0-9-]+); (\d+) interviews? -->$/gm),
  ];
  if (members.length !== expectedStudies || inner.length !== expectedStudies) return false;
  if (new Set(members.map((m) => m[1])).size !== members.length) return false;
  if (!members.every((m, idx) => m[1] === inner[idx][1] && m[2] === inner[idx][2])) return false;
  const sum = members.reduce((acc, m) => acc + Number(m[2]), 0);
  return sum === expectedInterviews;
}

export function transcriptsV2Header(ctx: StudyExportContext, exportedAt: Date): string {
  const currentRev = ctx.revisionsByNumber.get(ctx.study.study.revision) ?? ctx.study.revisions.at(-1);
  const name = currentRev?.protocol.name ?? ctx.study.study.id;
  const question = currentRev?.protocol.researchQuestion ?? '';
  const lines = [
    `# ${escapeMarkdownInline(name)} — interview transcripts`,
    '',
    `- Study ID: ${escapeMarkdownInline(ctx.study.study.id)}`,
    `- Current version: ${ctx.study.study.revision}`,
    ...(question ? [`- Research question: ${escapeMarkdownInline(question)}`] : []),
    `- Exported: ${exportedAt.toISOString()}`,
    `- Interviews: ${ctx.study.interviewCount}`,
    '',
  ];
  return `${lines.join('\n')}\n`;
}

export function transcriptsV2Interview(projected: ProjectedExportInterview): string {
  const { interview, imported, models, legacyV5 } = projected;
  const langLabel = interview.language
    ? `${LANGUAGE_ENGLISH_NAMES[interview.language]} (${LANGUAGE_TAGS[interview.language]})`
    : 'unknown';

  const lines: string[] = [
    '---',
    '',
    `## Interview ${interview.number}`,
    '',
    `- Interview ID: ${escapeMarkdownInline(interview.id)}`,
    `- Reference: ${escapeMarkdownInline(interview.reference)}`,
  ];

  if (interview.format === 'imported' && imported) {
    lines.push(
      `- Origin: imported`,
      `- Language: ${escapeMarkdownInline(langLabel)}`,
      `- Imported: ${imported.at}`,
      `- Imported by: ${escapeMarkdownInline(imported.byName)}`,
      ...(imported.conductedAt ? [`- Conducted: ${imported.conductedAt}`] : []),
      ...(imported.sourceLabel ? [`- Source: ${escapeMarkdownInline(imported.sourceLabel)}`] : []),
    );
  } else {
    const requested = models.requestedInterview
      ? `${models.requestedInterview.model} (${models.requestedInterview.provider})`
      : 'unknown';
    const served = models.servedModels.length > 0 ? models.servedModels.join(', ') : 'unknown';
    lines.push(
      `- Version: ${interview.version !== null ? String(interview.version) : 'unknown'}`,
      `- Language: ${escapeMarkdownInline(langLabel)}`,
      `- Ending: ${escapeMarkdownInline(interview.endingLabel)}`,
      `- Consent accepted: ${interview.acceptedAt ?? 'unknown'}`,
      `- Started: ${interview.startedAt ?? 'unknown'}`,
      `- Ended: ${interview.completedAt ?? 'unknown'}`,
      `- Requested interviewer model: ${escapeMarkdownInline(requested)}`,
      `- Served interviewer model: ${escapeMarkdownInline(served)}`,
    );
  }
  if (legacyV5?.consentHash) {
    lines.push(`- 5.x consent hash: ${escapeMarkdownInline(legacyV5.consentHash)}`);
  }
  if (legacyV5?.providerCommitment) {
    lines.push(`- 5.x provider commitment: ${escapeMarkdownInline(legacyV5.providerCommitment)}`);
  }
  lines.push('');

  if (interview.format === 'unreadable') {
    lines.push('Stored record could not be read.', '');
    return `${lines.join('\n')}\n`;
  }

  if (projected.profile.length > 0) {
    lines.push('### Participant profile', '');
    for (const field of projected.profile) {
      const value = field.status === 'extracted' && field.value !== null ? field.value : `(${field.status})`;
      lines.push(`- ${escapeMarkdownInline(field.label)}: ${escapeMarkdownInline(value)}`);
    }
    lines.push('');
  }

  lines.push('### Conversation', '');
  if (projected.turns.length === 0) {
    lines.push('No conversation turns recorded.', '');
  } else {
    for (const turn of projected.turns) {
      const roleLabel = turn.role === 'participant' ? 'Participant' : 'Interviewer';
      if (interview.format === 'imported') {
        const speakerLabel = turn.speaker
          ? `${roleLabel} (${escapeMarkdownInline(turn.speaker)})`
          : roleLabel;
        const offsetLabel = turn.offsetMs !== undefined && turn.offsetMs !== null
          ? ` [${formatRecordingOffset(turn.offsetMs)}]`
          : '';
        lines.push(`#### Turn ${turn.turn} · ${speakerLabel}${offsetLabel}`, '', quoteBlock(turn.text), '');
      } else {
        const at = turn.at ?? 'unknown';
        lines.push(`#### Turn ${turn.turn} · ${roleLabel} (${at})`, '', quoteBlock(turn.text), '');
      }
    }
  }

  const activePassages = projected.passages.filter((p) => p.effectiveStatus === 'active');
  if (activePassages.length > 0) {
    lines.push('### Passages', '');
    for (const passage of activePassages) {
      const by = passage.source === 'person'
        ? `Marked by ${passage.addedByName ?? 'unknown'}`
        : passage.decisionByName
          ? `Suggested, kept by ${passage.decisionByName}`
          : 'Suggested';
      const where = passage.span ? `turn ${passage.span.turn} [${passage.span.start}..${passage.span.end})` : 'not found in transcript';
      const code = passage.effectiveCodeLabel ?? 'uncoded';
      lines.push(`- **${escapeMarkdownInline(code)}** (${escapeMarkdownInline(by)} · ${where}):`, '', quoteBlock(passage.text), '');
    }
  }

  if (projected.memos.length > 0) {
    lines.push('### Memos', '');
    for (const memo of projected.memos) {
      const target = memo.target.kind === 'passage' ? `passage ${memo.target.passageId}` : `Interview ${interview.number}`;
      lines.push(`- **${escapeMarkdownInline(memo.byName)}** (${memo.at ?? 'unknown'} · ${escapeMarkdownInline(target)}):`, '', quoteBlock(memo.text), '');
    }
  }

  return `${lines.join('\n')}\n`;
}

export function transcriptsV2Footer(studyId: string, count: number): string {
  return `---\n\n${transcriptsV2CompleteMarker(studyId, count)}\n`;
}

// ---------- Study JSON & CSV tables ----------

export function buildStudyMetadataObject(ctx: StudyExportContext, exportedAt: Date) {
  const { study } = ctx;
  const patternDecisions = new Map(
    study.decisions.map((d) => [targetKey(d.target), d]),
  );
  return {
    schema: EXPORT_V2_SCHEMA,
    exportedAt: exportedAt.toISOString(),
    study: study.study,
    interviewCount: study.interviewCount,
    people: study.people,
    versions: study.revisions.map((rev) => ({
      version: rev.revision,
      createdAt: isoUtc(rev.createdAt),
      createdBy: rev.createdBy === 'upgrade'
        ? { kind: 'upgrade' as const }
        : { kind: 'person' as const, id: rev.createdBy.by, name: personName(ctx.peopleById, rev.createdBy.by) },
      protocol: rev.protocol,
    })),
    codes: ctx.codesInOrder,
    comparisons: study.crossCase.map((view) => ({
      id: view.reading.id,
      runId: view.reading.runId,
      specVersion: view.specRevision,
      requestedModel: view.model ?? null,
      readingModel: view.readingModel ?? null,
      groups: view.groups ?? null,
      execution: view.execution ?? null,
      completedAt: isoUtc(view.completedAt),
      deletedInterviews: view.deletedInterviews ?? 0,
      sources: view.sources,
      passages: view.passages ?? [],
      patterns: view.reading.patterns.map((pattern) => {
        const dec = patternDecisions.get(targetKey({ kind: 'pattern', crossCaseId: view.reading.id, patternId: pattern.id }));
        return {
          ...pattern,
          decision: dec
            ? {
                version: dec.version,
                by: dec.by,
                byName: personName(ctx.peopleById, dec.by),
                at: isoUtc(dec.at),
                change: dec.change,
              }
            : null,
        };
      }),
      divergences: view.reading.divergences,
      limitations: view.reading.limitations,
    })),
    memos: study.memos.map((memo) => ({
      id: memo.id,
      target: memo.target,
      by: memo.by,
      byName: personName(ctx.peopleById, memo.by),
      at: isoUtc(memo.at),
      editedAt: isoUtc(memo.editedAt),
      text: memo.text,
    })),
    ...(study.aggregate ? { legacyV5Aggregate: study.aggregate } : {}),
    ...(study.explorations.length > 0 ? { explorations: study.explorations } : {}),
  };
}

export const INTERVIEWS_V2_CSV_COLUMNS = [
  ['study_id', 'Stored study identifier.'],
  ['interview_number', 'Permanent 1-based study interview number ("Interview 12"), never reused after deletion.'],
  ['interview_id', 'Stored interview identifier.'],
  ['reference', 'Short participant reference shown on the ending screen.'],
  ['format', 'Record format: v6, imported, v5, or unreadable.'],
  ['version', 'Study version under which the interview ran; blank on imported transcripts or when unrecorded on 5.x.'],
  ['language', 'Interview language code; blank when unrecorded on 5.x.'],
  ['language_tag', 'BCP-47 language tag.'],
  ['ending', 'Ending code (concluded, finished, lapsed, ended-by-researcher, link-revoked); blank on imported transcripts and 5.x.'],
  ['ending_label', 'Ending in display words, imported for imported transcripts, or unknown when unrecorded on 5.x.'],
  ['accepted_at_utc', 'Recorded consent acceptance time in ISO 8601 UTC; blank on imported transcripts.'],
  ['started_at_utc', 'First turn, recorded conducted time, or creation time in ISO 8601 UTC.'],
  ['completed_at_utc', 'Ending, recorded conducted time, or save time in ISO 8601 UTC.'],
  ['turn_count', 'Conversation turns exported (excluding 5.x system messages).'],
  ['requested_provider', 'Provider configured for the conversation at the interview version.'],
  ['requested_model', 'Model configured for the conversation at the interview version.'],
  ['conversation_reasoning', 'Thinking effort configured for interviewer turns (none, minimal, low, medium, high, xhigh, or max).'],
  ['served_models', 'Distinct models reported by interviewer turn responses, joined with "; "; blank on imported transcripts, 5.x, or when unreported.'],
  ['routed_providers', 'Distinct upstream providers reported by OpenRouter, joined with "; ".'],
  ['reading_count', 'Completed 6.0 model readings attached to this interview.'],
  ['effective_passage_count', 'Active passages after researcher decisions (latest reading plus person marks).'],
  ['memo_count', 'Memos attached to this interview or its passages.'],
  ['v5_consent_hash', 'Pre-6.0 recorded consent hash; blank for 6.0 and imported interviews.'],
  ['v5_provider_commitment', 'Pre-6.0 recorded provider commitment; blank for 6.0 and imported interviews.'],
  ['v5_consent_transport', 'Pre-6.0 recorded consent transport; blank for 6.0 and imported interviews.'],
  ['v5_analysis_status', 'Pre-6.0 synthesis status; blank for 6.0 and imported interviews.'],
  ['v5_analysis_provider', 'Pre-6.0 synthesis provider; blank for 6.0 and imported interviews.'],
  ['v5_analysis_model', 'Pre-6.0 synthesis served model; blank for 6.0 and imported interviews.'],
  ['imported_at_utc', 'Import timestamp in ISO 8601 UTC for imported transcripts; blank otherwise.'],
  ['imported_by_id', 'Person identifier who imported the transcript; blank otherwise.'],
  ['imported_by_name', 'Current name or email of who imported the transcript; blank otherwise.'],
  ['conducted_at_utc', 'Recorded interview date/time in ISO 8601 UTC for imported transcripts, when provided.'],
  ['source_label', 'Source label recorded on an imported transcript, when provided.'],
] as const;

export function interviewsV2CsvHeader(): string {
  return analysisCsvHeader(INTERVIEWS_V2_CSV_COLUMNS.map(([col]) => col));
}

export function interviewsV2CsvRow(projected: ProjectedExportInterview): string {
  const { interview, imported, models, legacyV5 } = projected;
  return analysisCsvRow([
    projected.studyId,
    interview.number,
    interview.id,
    interview.reference,
    interview.format,
    interview.version,
    interview.language,
    interview.languageTag,
    interview.ending,
    interview.endingLabel,
    interview.acceptedAt,
    interview.startedAt,
    interview.completedAt,
    projected.turns.length,
    models.requestedInterview?.provider,
    models.requestedInterview?.model,
    models.conversationReasoning,
    models.servedModels.join('; '),
    models.routedProviders.join('; '),
    projected.readings.length,
    projected.effectivePassages.length,
    projected.memos.length,
    legacyV5?.consentHash,
    legacyV5?.providerCommitment,
    legacyV5?.consentTransport,
    legacyV5?.analysisStatus,
    legacyV5?.analysisProvider,
    legacyV5?.analysisServedModel,
    imported?.at,
    imported?.by,
    imported?.byName,
    imported?.conductedAt,
    imported?.sourceLabel,
  ]);
}

export const TURNS_V2_CSV_COLUMNS = [
  ['study_id', 'Stored study identifier.'],
  ['interview_number', 'Permanent interview number in the study.'],
  ['interview_id', 'Stored interview identifier.'],
  ['turn', '1-based position in the full stored transcript (preserving 5.x system message positions).'],
  ['role', 'participant or interviewer.'],
  ['speaker', 'Original speaker label on an imported transcript turn, when provided; blank otherwise.'],
  ['at_utc', 'Turn timestamp in ISO 8601 UTC; blank on imported transcript turns.'],
  ['recording_offset_ms', 'Recording offset in milliseconds from the start of the recording on imported transcript turns, when recorded; blank otherwise.'],
  ['language', 'Interview language code, when recorded.'],
  ['message_id', 'Client message identifier on participant turns, or legacy message id.'],
  ['served_model', 'Model reported on this interviewer turn; blank on participant turns, imported transcripts, 5.x, or when unreported.'],
  ['routed_provider', 'Upstream provider reported on this interviewer turn, when routed.'],
  ['release', 'Worker build release that executed this interviewer turn.'],
  ['concludes', 'true when the interviewer closed the conversation on this turn.'],
  ['text', 'Turn text (formula-escaped and CRLF-normalized in CSV; exact in interviews.jsonl).'],
] as const;

export function turnsV2CsvHeader(): string {
  return analysisCsvHeader(TURNS_V2_CSV_COLUMNS.map(([col]) => col));
}

export function turnsV2CsvRows(projected: ProjectedExportInterview): string {
  return projected.turns
    .map((turn) =>
      analysisCsvRow([
        projected.studyId,
        projected.interview.number,
        projected.interview.id,
        turn.turn,
        turn.role,
        turn.speaker,
        turn.at,
        turn.offsetMs ?? null,
        projected.interview.language,
        turn.messageId,
        turn.execution?.model,
        turn.execution?.routedProvider,
        turn.execution?.release,
        turn.concludes === undefined ? '' : String(turn.concludes),
        turn.text,
      ]),
    )
    .join('');
}

export const READINGS_V2_CSV_COLUMNS = [
  ['study_id', 'Stored study identifier.'],
  ['interview_number', 'Permanent interview number in the study.'],
  ['interview_id', 'Stored interview identifier.'],
  ['reading_id', 'Stored reading identifier.'],
  ['run_id', 'Analysis run identifier.'],
  ['generation', '1-based reading generation on this interview.'],
  ['spec_version', 'Study version whose focus and codebook this reading used.'],
  ['requested_provider', 'Provider requested for this reading run.'],
  ['requested_model', 'Model requested for this reading run.'],
  ['requested_effort', 'Thinking effort requested for this reading run (none, minimal, low, medium, high, xhigh, or max); blank when unrecorded.'],
  ['served_model', 'Model reported by the provider response.'],
  ['routed_provider', 'Upstream provider reported when routed.'],
  ['release', 'Worker release that executed the run.'],
  ['completed_at_utc', 'Completion time in ISO 8601 UTC.'],
  ['summary', 'Model reading summary text.'],
] as const;

export function readingsV2CsvHeader(): string {
  return analysisCsvHeader(READINGS_V2_CSV_COLUMNS.map(([col]) => col));
}

export function readingsV2CsvRows(projected: ProjectedExportInterview): string {
  return projected.readings
    .map((reading) =>
      analysisCsvRow([
        projected.studyId,
        projected.interview.number,
        projected.interview.id,
        reading.id,
        reading.runId,
        reading.generation,
        reading.specVersion,
        reading.requestedModel?.provider,
        reading.requestedModel?.model,
        reading.requestedModel?.effort,
        reading.execution?.model,
        reading.execution?.routedProvider,
        reading.execution?.release,
        reading.completedAt,
        reading.summary,
      ]),
    )
    .join('');
}

export const PASSAGES_V2_CSV_COLUMNS = [
  ['study_id', 'Stored study identifier.'],
  ['interview_number', 'Permanent interview number in the study.'],
  ['interview_id', 'Stored interview identifier.'],
  ['passage_id', 'Stored passage identifier.'],
  ['source', 'person (marked by a collaborator) or reading (suggested by a model reading).'],
  ['reading_id', 'Reading identifier for model passages; blank for person passages.'],
  ['reading_generation', 'Reading generation for model passages; blank for person passages.'],
  ['added_by_id', 'Person identifier of who marked a person passage; blank for model passages.'],
  ['added_by_name', 'Current name or email of who marked a person passage.'],
  ['located', 'true when span coordinates locate exact words in a participant turn; false when unlocated.'],
  ['turn', '1-based turn position in the stored transcript.'],
  ['span_start', 'Inclusive UTF-16 code-unit start offset in the turn text.'],
  ['span_end', 'Exclusive UTF-16 code-unit end offset in the turn text.'],
  ['original_code_id', 'Codebook code identifier originally assigned.'],
  ['original_code_label', 'Label of the original code or proposed code.'],
  ['proposed_code', 'Model-proposed code label not in the codebook at run time.'],
  ['effective_status', 'active (including model suggestions kept with a code by a researcher), excluded (removed by decision), or superseded-reading (from an earlier reading generation without a keep decision).'],
  ['effective_code_id', 'Codebook code identifier after researcher decisions.'],
  ['effective_code_label', 'Code label after researcher decisions.'],
  ['decision_by_id', 'Person identifier of the latest non-withdrawn decision on this passage.'],
  ['decision_by_name', 'Current name or email of the person who made that decision.'],
  ['decision_at_utc', 'Timestamp of that decision in ISO 8601 UTC.'],
  ['model_reason', 'Model reason for suggesting the passage; blank for person passages.'],
  ['text', 'Quoted words at span, or claimed quote when unlocated.'],
] as const;

export function passagesV2CsvHeader(): string {
  return analysisCsvHeader(PASSAGES_V2_CSV_COLUMNS.map(([col]) => col));
}

export function passagesV2CsvRows(projected: ProjectedExportInterview): string {
  return projected.passages
    .map((passage) =>
      analysisCsvRow([
        projected.studyId,
        projected.interview.number,
        projected.interview.id,
        passage.id,
        passage.source,
        passage.readingId,
        passage.readingGeneration,
        passage.addedById,
        passage.addedByName,
        String(passage.located),
        passage.span?.turn,
        passage.span?.start,
        passage.span?.end,
        passage.originalCodeId,
        passage.originalCodeLabel,
        passage.proposedCode,
        passage.effectiveStatus,
        passage.effectiveCodeId,
        passage.effectiveCodeLabel,
        passage.decisionById,
        passage.decisionByName,
        passage.decisionAt,
        passage.modelReason,
        passage.text,
      ]),
    )
    .join('');
}

export const CODES_V2_CSV_COLUMNS = [
  ['study_id', 'Stored study identifier.'],
  ['code_id', 'Code identifier, or empty for model-proposed labels not added to the codebook.'],
  ['kind', 'codebook or proposed.'],
  ['label', 'Code label.'],
  ['definition', 'Code definition in the codebook, when set.'],
  ['added_by_id', 'Person identifier who added the codebook code.'],
  ['added_by_name', 'Current name or email of who added the codebook code.'],
  ['first_version', 'First study version containing this code.'],
  ['in_current_version', 'true when present in the study’s current version codebook.'],
  ['effective_passage_count', 'Active passages carrying this code after researcher decisions.'],
  ['interview_count', 'Distinct kept interviews with at least one active passage carrying this code.'],
] as const;

export interface CodeUsageAccumulator {
  byCodeId: Map<string, { passages: number; interviews: Set<number> }>;
  byProposed: Map<string, { passages: number; interviews: Set<number> }>;
}

export function createCodeUsageAccumulator(): CodeUsageAccumulator {
  return { byCodeId: new Map(), byProposed: new Map() };
}

export function recordCodeUsage(acc: CodeUsageAccumulator, projected: ProjectedExportInterview): void {
  for (const passage of projected.effectivePassages) {
    if (!passage.code) continue;
    if ('codeId' in passage.code) {
      let bucket = acc.byCodeId.get(passage.code.codeId);
      if (!bucket) {
        bucket = { passages: 0, interviews: new Set() };
        acc.byCodeId.set(passage.code.codeId, bucket);
      }
      bucket.passages += 1;
      bucket.interviews.add(projected.interview.number);
    } else {
      let bucket = acc.byProposed.get(passage.code.proposed);
      if (!bucket) {
        bucket = { passages: 0, interviews: new Set() };
        acc.byProposed.set(passage.code.proposed, bucket);
      }
      bucket.passages += 1;
      bucket.interviews.add(projected.interview.number);
    }
  }
}

export function buildCodesV2Csv(ctx: StudyExportContext, usage: CodeUsageAccumulator): string {
  const rows: string[] = [analysisCsvHeader(CODES_V2_CSV_COLUMNS.map(([col]) => col))];
  const studyId = ctx.study.study.id;
  const writtenIds = new Set<string>();

  for (const code of ctx.codesInOrder) {
    writtenIds.add(code.id);
    const counts = usage.byCodeId.get(code.id);
    rows.push(
      analysisCsvRow([
        studyId,
        code.id,
        'codebook',
        code.label,
        code.definition,
        code.addedById,
        code.addedByName,
        code.firstVersion,
        String(code.inCurrentVersion),
        counts?.passages ?? 0,
        counts?.interviews.size ?? 0,
      ]),
    );
  }
  for (const [codeId, counts] of usage.byCodeId.entries()) {
    if (writtenIds.has(codeId)) continue;
    rows.push(
      analysisCsvRow([
        studyId,
        codeId,
        'codebook',
        codeId,
        null,
        null,
        null,
        null,
        'false',
        counts.passages,
        counts.interviews.size,
      ]),
    );
  }
  for (const [proposed, counts] of usage.byProposed.entries()) {
    rows.push(
      analysisCsvRow([
        studyId,
        null,
        'proposed',
        proposed,
        null,
        null,
        null,
        null,
        'false',
        counts.passages,
        counts.interviews.size,
      ]),
    );
  }
  return rows.join('');
}

export const MEMOS_V2_CSV_COLUMNS = [
  ['study_id', 'Stored study identifier.'],
  ['memo_id', 'Stored memo identifier.'],
  ['target_kind', 'study, interview, passage, code, or pattern.'],
  ['interview_number', 'Interview number when target is interview or passage.'],
  ['interview_id', 'Interview identifier when target is interview or passage.'],
  ['passage_id', 'Passage identifier when target is passage.'],
  ['code_id', 'Code identifier when target is code.'],
  ['cross_case_id', 'Comparison identifier when target is pattern.'],
  ['pattern_id', 'Pattern identifier when target is pattern.'],
  ['author_id', 'Person identifier of the memo author.'],
  ['author_name', 'Current name or email of the memo author.'],
  ['created_at_utc', 'Creation time in ISO 8601 UTC.'],
  ['edited_at_utc', 'Latest edit time in ISO 8601 UTC; blank when unedited.'],
  ['text', 'Memo text.'],
] as const;

export function memosV2CsvHeader(): string {
  return analysisCsvHeader(MEMOS_V2_CSV_COLUMNS.map(([col]) => col));
}

export function studyMemosV2CsvRows(ctx: StudyExportContext): string {
  const studyId = ctx.study.study.id;
  return ctx.study.memos
    .map((memo) =>
      analysisCsvRow([
        studyId,
        memo.id,
        memo.target.kind,
        null,
        memo.target.kind === 'interview' ? memo.target.interviewId : null,
        memo.target.kind === 'passage' ? memo.target.passageId : null,
        memo.target.kind === 'code' ? memo.target.codeId : null,
        memo.target.kind === 'pattern' ? memo.target.crossCaseId : null,
        memo.target.kind === 'pattern' ? memo.target.patternId : null,
        memo.by,
        personName(ctx.peopleById, memo.by),
        isoUtc(memo.at),
        isoUtc(memo.editedAt),
        memo.text,
      ]),
    )
    .join('');
}

export function interviewMemosV2CsvRows(projected: ProjectedExportInterview): string {
  return projected.memos
    .map((memo) =>
      analysisCsvRow([
        projected.studyId,
        memo.id,
        memo.target.kind,
        projected.interview.number,
        projected.interview.id,
        memo.target.kind === 'passage' ? memo.target.passageId : null,
        memo.target.kind === 'code' ? memo.target.codeId : null,
        memo.target.kind === 'pattern' ? memo.target.crossCaseId : null,
        memo.target.kind === 'pattern' ? memo.target.patternId : null,
        memo.by,
        memo.byName,
        memo.at,
        memo.editedAt,
        memo.text,
      ]),
    )
    .join('');
}

// ---------- Data dictionary (README.md) ----------

function describeColumns(columns: ReadonlyArray<readonly [string, string]>): string {
  return columns.map(([name, desc]) => `- \`${name}\`: ${desc}`).join('\n');
}

export function buildExportV2Readme(ctx: StudyExportContext): string {
  const currentRev = ctx.revisionsByNumber.get(ctx.study.study.revision) ?? ctx.study.revisions.at(-1);
  const name = currentRev?.protocol.name ?? ctx.study.study.id;
  return `# ${escapeMarkdownInline(name)} — data dictionary (${EXPORT_V2_SCHEMA})

All files use open formats (UTF-8 Markdown, CSV, JSON, and JSON Lines) and require no OpenInterviewer code to read.
Timestamps are ISO 8601 UTC. Unrecorded fields (such as per-turn served models or session endings on interviews collected before 6.0) are \`null\` in JSON/JSONL, blank in CSV, and \`unknown\` in Markdown.

## Files in this archive

- \`README.md\`: this data dictionary.
- \`study.json\`: study versions, protocols, codebook, cross-interview comparisons, pattern decisions, study/code/pattern memos, and cited people.
- \`consent/version-<v>-<lang>.md\`: the consent page rendered from each saved version in each of its languages.
- \`interview-protocol/version-<v>.md\`: each saved version's standalone interview protocol (research context, interview guide, prototype stimulus, and live AI interviewer settings when live collection is configured or used).
- \`analysis-protocol/version-<v>.md\`: each saved version's standalone analysis protocol (research question, reading focus and output language, analysis models, and codebook with definitions and authors).
- \`instructions/version-<v>.md\`: each saved version's combined protocol appendix (research question, interview guide, interviewer instruction blocks, prototype stimulus, reading focus, and codebook).
- \`stimulus/<id>.html\`: uploaded HTML prototype stimuli referenced by saved versions, when present.
- \`transcripts.md\`: every kept interview in permanent number order (\`Interview 1\`, \`Interview 2\`, …), with turns quoted verbatim and a closing completion marker.
- \`interviews.jsonl\`: one JSON object per kept interview (${EXPORT_INTERVIEW_V2_SCHEMA}), with exact turn text, imported provenance (\`imported\`), speaker labels (\`speaker\`) and recording offsets in milliseconds (\`offsetMs\`), participant-reported prototype milestones (\`stimulusEvents\`), profile values, readings, passages, researcher decisions, and memos.
- \`interviews.csv\`: one row per kept interview.
- \`turns.csv\`: one row per conversation turn across all kept interviews.
- \`readings.csv\`: one row per 6.0 model reading.
- \`passages.csv\`: one row per passage (person-marked and model-suggested), with span offsets and effective status after researcher decisions.
- \`codes.csv\`: one row per codebook code and model-proposed code, with active passage and interview counts.
- \`memos.csv\`: one row per memo across the study, codes, comparisons, interviews, and passages.
- \`manifest.json\`: final integrity manifest written after snapshot verification, listing counts and SHA-256 digests of every file above.

## Coordinates and encoding

- \`turn\` is 1-based over the full stored transcript, preserving 5.x system message positions so passage spans and 5.x citation indices refer to identical positions.
- \`span_start\` and \`span_end\` are half-open UTF-16 code-unit offsets \`[start, end)\` into the stored turn text. Unlocated model quotations have \`located = false\` and empty offsets.
- CSV files carry a UTF-8 BOM, CRLF record endings, and quoted cells. Text cells beginning with spreadsheet formula characters (\`=\`, \`+\`, \`-\`, \`@\`, tab, CR/LF) are prefixed with \`'\`; read \`interviews.jsonl\` for unescaped text.

## Column definitions

### \`interviews.csv\`

${describeColumns(INTERVIEWS_V2_CSV_COLUMNS)}

### \`turns.csv\`

${describeColumns(TURNS_V2_CSV_COLUMNS)}

### \`readings.csv\`

${describeColumns(READINGS_V2_CSV_COLUMNS)}

### \`passages.csv\`

${describeColumns(PASSAGES_V2_CSV_COLUMNS)}

### \`codes.csv\`

${describeColumns(CODES_V2_CSV_COLUMNS)}

### \`memos.csv\`

${describeColumns(MEMOS_V2_CSV_COLUMNS)}
`;
}
