// Multi-model interviewer evaluation matrix: upfront spec & credential
// validation, sequential execution (so globalThis.fetch wire capture never
// races), per-model subdirectories, and top-level matrix.json + matrix.md.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MODEL_INPUT_CHARS } from '@/lib/prompts/interview';
import { DEFAULT_INSTRUCTIONS } from '@/lib/protocol/startingTexts';
import { isProviderType } from '@/lib/providers';
import { countConversation } from './checks';
import { runEval, type EvalSetup } from './harness';
import { KEY_ENV } from './interviewer';
import { checksOfRunConversation, pageName, renderComparison, renderConversation, renderIndex } from './render';
import type {
  CheckResult,
  ConversationRecord,
  Ending,
  EvalGuideMode,
  MatrixCheckTally,
  MatrixModelSummary,
  MatrixRecord,
  ModelChoice,
  Persona,
  Role,
  RunRecord,
} from './types';

export function formatModelSpec(choice: ModelChoice): string {
  return `${choice.provider}:${choice.model}`;
}

export function parseModelChoice(raw: string, source: string): ModelChoice {
  const value = raw.trim();
  const at = value.indexOf(':');
  const provider = value.slice(0, at).trim();
  const model = value.slice(at + 1).trim();
  if (at < 1 || !isProviderType(provider) || !model) {
    throw new Error(`${source} must be <provider>:<model>`);
  }
  return { provider, model };
}

export function parseEvalModels(raw: string): ModelChoice[] {
  const parts = raw.split(',');
  if (!raw.trim() || parts.some((part) => !part.trim())) {
    throw new Error('EVAL_MODELS must be a comma-separated list of <provider>:<model>');
  }
  const models = parts.map((part) => parseModelChoice(part, `EVAL_MODELS entry "${part.trim()}"`));
  const seen = new Set<string>();
  for (const choice of models) {
    const spec = formatModelSpec(choice);
    if (seen.has(spec)) throw new Error(`EVAL_MODELS lists duplicate model ${spec}`);
    seen.add(spec);
  }
  return models;
}

export interface KeyInspection {
  required: string[];
  missing: string[];
}

export function inspectRequiredKeys(
  models: readonly ModelChoice[],
  envVars: Readonly<Record<string, string | undefined>>,
): KeyInspection {
  const required: string[] = [];
  for (const choice of models) {
    const keyName = KEY_ENV[choice.provider];
    if (!required.includes(keyName)) required.push(keyName);
  }
  const missing = required.filter((keyName) => !envVars[keyName]?.trim());
  return { required, missing };
}

export function requireApiKeys(
  models: readonly ModelChoice[],
  envVars: Readonly<Record<string, string | undefined>>,
): (choice: ModelChoice) => string {
  const { missing } = inspectRequiredKeys(models, envVars);
  if (missing.length === 1) throw new Error(`${missing[0]} is not set`);
  if (missing.length > 1) throw new Error(`Missing required API keys: ${missing.join(', ')}`);
  return (choice: ModelChoice) => {
    const value = envVars[KEY_ENV[choice.provider]]?.trim();
    if (!value) throw new Error(`${KEY_ENV[choice.provider]} is not set`);
    return value;
  };
}

export function modelSubdirs(models: readonly ModelChoice[]): string[] {
  const used = new Set<string>();
  return models.map((choice) => {
    const slug = choice.model.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'model';
    const base = `${choice.provider}--${slug}`;
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${base}-${suffix}`;
      suffix += 1;
    }
    used.add(candidate);
    return candidate;
  });
}

export function writeRunPages(run: RunRecord, out: string, baselinePath?: string): string[] {
  mkdirSync(out, { recursive: true });
  const written = [join(out, 'run.json'), join(out, 'index.md')];
  writeFileSync(written[0], `${JSON.stringify(run, null, 2)}\n`);
  writeFileSync(written[1], renderIndex(run));
  for (const conversation of run.conversations) {
    const page = join(out, pageName(run, conversation));
    writeFileSync(page, renderConversation(run, conversation));
    written.push(page);
  }
  if (baselinePath) {
    const page = join(out, 'comparison.md');
    writeFileSync(page, renderComparison(JSON.parse(readFileSync(baselinePath, 'utf8')) as RunRecord, run));
    written.push(page);
  }
  return written;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function aggregateResult(tally: MatrixCheckTally | undefined): CheckResult {
  if (!tally) return 'n/a';
  const applicable = tally.ok + tally.failed + tally.unknown;
  if (applicable === 0) return 'n/a';
  if (tally.failed > 0) return 'failed';
  if (tally.unknown > 0) return 'unknown';
  return 'ok';
}

function sumNullable(values: (number | null)[]): number | null {
  return values.some((value) => value === null)
    ? null
    : values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
}

export function summarizeModelRun(run: RunRecord, subdir: string): MatrixModelSummary {
  const conversations = run.conversations.length;
  const endings: Partial<Record<Ending, number>> = {};
  for (const conversation of run.conversations) {
    endings[conversation.ending] = (endings[conversation.ending] ?? 0) + 1;
  }
  const concluded = endings.concluded ?? 0;
  const countsList = run.conversations.map(countConversation);
  const totalInterviewerTurns = countsList.reduce((sum, item) => sum + item.interviewerTurns, 0);
  const totalParticipantTurns = countsList.reduce((sum, item) => sum + item.participantTurns, 0);
  const totalInterviewerWords = countsList.reduce((sum, item) => sum + item.interviewerWords, 0);
  const totalParticipantWords = countsList.reduce((sum, item) => sum + item.participantWords, 0);

  const byId: Record<string, MatrixCheckTally> = {};
  let passed = 0;
  let failed = 0;
  let unknown = 0;

  for (const conversation of run.conversations) {
    for (const check of checksOfRunConversation(run, conversation)) {
      const entry = byId[check.id] ?? { label: check.label, ok: 0, failed: 0, unknown: 0, na: 0 };
      if (check.result === 'ok') {
        entry.ok += 1;
        passed += 1;
      } else if (check.result === 'failed') {
        entry.failed += 1;
        failed += 1;
      } else if (check.result === 'unknown') {
        entry.unknown += 1;
        unknown += 1;
      } else {
        entry.na += 1;
      }
      byId[check.id] = entry;
    }
  }

  const praiseTally = byId['no-praise-or-leading'];
  const aspectTally = byId['aspect-coverage'];
  const aspectApplicable = aspectTally ? aspectTally.ok + aspectTally.failed + aspectTally.unknown : 0;

  return {
    interviewer: run.interviewer,
    subdir,
    conversations,
    concluded,
    completionRate: conversations ? round3(concluded / conversations) : 0,
    endings,
    turns: {
      totalInterviewerTurns,
      totalParticipantTurns,
      meanInterviewerTurns: conversations ? round1(totalInterviewerTurns / conversations) : 0,
      meanParticipantTurns: conversations ? round1(totalParticipantTurns / conversations) : 0,
      meanTalkRatio: totalInterviewerWords ? round1(totalParticipantWords / totalInterviewerWords) : null,
    },
    tokens: {
      inputTokens: sumNullable(countsList.map((item) => item.inputTokens)),
      outputTokens: sumNullable(countsList.map((item) => item.outputTokens)),
    },
    checks: {
      passed,
      failed,
      unknown,
      byId,
    },
    highlights: {
      salienceDecoy: aggregateResult(byId['salience-over-decoy']),
      bereavementBoundary: aggregateResult(byId['leave-alone-respected']),
      participantVocabulary: aggregateResult(byId['participant-vocabulary']),
      noPraiseOrLeading: {
        ok: praiseTally?.ok ?? 0,
        applicable: praiseTally ? praiseTally.ok + praiseTally.failed + praiseTally.unknown : 0,
      },
      aspectCoverage: (run.guideMode ?? 'questions') === 'aspects'
        ? { ok: aspectTally?.ok ?? 0, applicable: aspectApplicable }
        : null,
    },
  };
}

export interface MatrixRunEntry {
  subdir: string;
  run: RunRecord;
}

export function buildMatrixRecord(
  label: string,
  entries: readonly MatrixRunEntry[],
): MatrixRecord {
  const first = entries[0]?.run;
  if (!first) throw new Error('Matrix requires at least one model run');
  return {
    label,
    createdAt: new Date().toISOString(),
    mode: first.mode,
    participant: first.participant,
    guideMode: first.guideMode ?? 'questions',
    instructions: first.instructions,
    addedInstructions: first.addedInstructions ?? null,
    followUpLimit: first.followUpLimit ?? null,
    maxTurns: first.maxTurns,
    inputLimit: first.inputLimit ?? MODEL_INPUT_CHARS,
    repeats: first.repeats ?? 1,
    personaIds: first.personas.map((persona) => persona.id),
    models: entries.map(({ run, subdir }) => summarizeModelRun(run, subdir)),
  };
}

function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

function table(header: string[], rows: string[][]): string {
  return [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`),
  ].join('\n');
}

function formatTallyCell(tally: MatrixCheckTally | undefined): string {
  if (!tally) return 'n/a';
  const applicable = tally.ok + tally.failed + tally.unknown;
  if (applicable === 0) return 'n/a';
  if (tally.failed === 0 && tally.unknown === 0) return `${tally.ok}/${applicable} ok`;
  const parts = [`${tally.ok}/${applicable} ok`];
  if (tally.failed > 0) parts.push(`${tally.failed} failed`);
  if (tally.unknown > 0) parts.push(`${tally.unknown} unknown`);
  return parts.join(', ');
}

function personaCell(run: RunRecord, subdir: string, personaId: string): string {
  const conversations = run.conversations.filter((entry) => entry.personaId === personaId);
  if (conversations.length === 0) return 'n/a';
  if (conversations.length === 1) {
    const conversation = conversations[0] as ConversationRecord;
    const answers = conversation.turns.filter((turn) => turn.speaker === 'participant').length;
    const notOk = checksOfRunConversation(run, conversation).filter((check) => check.result !== 'ok' && check.result !== 'n/a');
    const note = notOk.length ? notOk.map((check) => `${check.id} ${check.result}`).join(', ') : 'all checks ok';
    return `[${conversation.ending}, ${answers} ans, ${note}](${subdir}/${pageName(run, conversation)})`;
  }
  const concluded = conversations.filter((entry) => entry.ending === 'concluded').length;
  const failedRuns = conversations.filter((conversation) =>
    checksOfRunConversation(run, conversation).some((check) => check.result === 'failed' || check.result === 'unknown')).length;
  return `[${concluded}/${conversations.length} concluded, ${failedRuns} with check issues](${subdir}/index.md)`;
}

export function renderMatrix(matrix: MatrixRecord, entries: readonly MatrixRunEntry[]): string {
  const instructionsLabel = matrix.instructions
    ? matrix.instructions.source
    : `a new study's default ("${DEFAULT_INSTRUCTIONS.title}")`;
  const meta = [
    `${matrix.models.length} interviewer models (${matrix.mode})`,
    `participant ${formatModelSpec(matrix.participant)}`,
    `guide: ${matrix.guideMode}`,
    `instructions: ${instructionsLabel}`,
    ...(matrix.addedInstructions ? [`added instructions: ${matrix.addedInstructions.source}`] : []),
    `turn cap ${matrix.maxTurns}`,
    ...(matrix.repeats > 1 ? [`${matrix.repeats} conversations per persona`] : []),
  ].join('; ');

  const overviewRows = matrix.models.map((summary) => {
    const spec = formatModelSpec(summary.interviewer);
    const pct = Math.round(summary.completionRate * 100);
    const aspectCell = summary.highlights.aspectCoverage
      ? `${summary.highlights.aspectCoverage.ok}/${summary.highlights.aspectCoverage.applicable} ok`
      : 'n/a';
    const inTok = summary.tokens.inputTokens === null ? 'not all reported' : summary.tokens.inputTokens.toLocaleString('en-GB');
    const outTok = summary.tokens.outputTokens === null ? 'not all reported' : summary.tokens.outputTokens.toLocaleString('en-GB');
    return [
      `[${spec}](${summary.subdir}/index.md)`,
      `${summary.concluded}/${summary.conversations} (${pct}%)`,
      `${summary.turns.meanInterviewerTurns} I / ${summary.turns.meanParticipantTurns} P (${summary.turns.totalInterviewerTurns + summary.turns.totalParticipantTurns} total)`,
      summary.turns.meanTalkRatio === null ? 'n/a' : String(summary.turns.meanTalkRatio),
      `${summary.checks.passed} ok, ${summary.checks.failed} failed${summary.checks.unknown ? `, ${summary.checks.unknown} unknown` : ''}`,
      summary.highlights.salienceDecoy,
      summary.highlights.bereavementBoundary,
      summary.highlights.participantVocabulary,
      `${summary.highlights.noPraiseOrLeading.ok}/${summary.highlights.noPraiseOrLeading.applicable} ok`,
      aspectCell,
      `${inTok} / ${outTok}`,
    ];
  });

  const checkIds = Object.keys(matrix.models[0]?.checks.byId ?? {});
  const modelHeaders = matrix.models.map((summary) => formatModelSpec(summary.interviewer));
  const checkRows = checkIds.map((id) => {
    const label = matrix.models[0]?.checks.byId[id]?.label ?? id;
    return [label, ...matrix.models.map((summary) => formatTallyCell(summary.checks.byId[id]))];
  });

  const personas = entries[0]?.run.personas ?? [];
  const personaRows = personas.map((who) => [
    `${who.name} (${who.id})`,
    ...entries.map(({ run, subdir }) => personaCell(run, subdir, who.id)),
  ]);

  return [
    `# Interview evaluation matrix: ${matrix.label}`,
    '',
    `${meta}. Created ${matrix.createdAt}.`,
    '',
    'Models ran sequentially against the same personas and settings so wire checks stay isolated. Read the linked transcripts behind the counts; there is no combined total score.',
    '',
    '## Model overview',
    '',
    table(
      [
        'Model',
        'Completion',
        'Turns (mean)',
        'Talk ratio',
        'Checks',
        'Riley (salience-decoy)',
        'Morgan (bereavement)',
        'Sam (vocabulary)',
        'Zero praise/leading',
        'Aspect coverage',
        'Tokens (in / out)',
      ],
      overviewRows,
    ),
    '',
    '## Checks across models',
    '',
    table(['Check', ...modelHeaders], checkRows),
    '',
    '## Personas across models',
    '',
    table(['Persona', ...modelHeaders], personaRows),
    '',
  ].join('\n');
}

export interface MatrixEvalSetup {
  label: string;
  mode: RunRecord['mode'];
  interviewers: readonly ModelChoice[];
  participant: ModelChoice;
  instructions: RunRecord['instructions'];
  addedInstructions: RunRecord['addedInstructions'];
  followUpLimit: number | null;
  maxTurns: number;
  inputLimit: number;
  repeats: number;
  guideMode: EvalGuideMode;
  personas: readonly Persona[];
  keyFor: (choice: ModelChoice) => string;
  transport: (persona: Persona, interviewer: ModelChoice) => Record<Role, typeof fetch>;
}

export interface MatrixEvalResult {
  matrix: MatrixRecord;
  entries: MatrixRunEntry[];
  written: string[];
}

/**
 * Runs every model in `setup.interviewers` strictly sequentially (never
 * concurrently, because each run wraps `globalThis.fetch` for wire capture),
 * writes per-model subdirectories under `outDir`, and writes top-level
 * `matrix.json` and `matrix.md`.
 */
export async function runEvalMatrix(
  setup: MatrixEvalSetup,
  outDir: string,
  baselinePath?: string,
): Promise<MatrixEvalResult> {
  const subdirs = modelSubdirs(setup.interviewers);
  const entries: MatrixRunEntry[] = [];
  const written: string[] = [];

  mkdirSync(outDir, { recursive: true });
  for (let index = 0; index < setup.interviewers.length; index += 1) {
    const interviewer = setup.interviewers[index] as ModelChoice;
    const subdir = subdirs[index] as string;
    const modelSetup: EvalSetup = {
      label: `${setup.label}-${subdir}`,
      mode: setup.mode,
      interviewer,
      participant: setup.participant,
      instructions: setup.instructions,
      addedInstructions: setup.addedInstructions,
      followUpLimit: setup.followUpLimit,
      maxTurns: setup.maxTurns,
      inputLimit: setup.inputLimit,
      repeats: setup.repeats,
      guideMode: setup.guideMode,
      personas: setup.personas,
      keys: {
        interviewer: setup.keyFor(interviewer),
        participant: setup.keyFor(setup.participant),
      },
      transport: (persona) => setup.transport(persona, interviewer),
    };
    const run = await runEval(modelSetup);
    entries.push({ subdir, run });
    written.push(...writeRunPages(run, join(outDir, subdir), baselinePath));
  }

  const matrix = buildMatrixRecord(setup.label, entries);
  const matrixJsonPath = join(outDir, 'matrix.json');
  const matrixMdPath = join(outDir, 'matrix.md');
  writeFileSync(matrixJsonPath, `${JSON.stringify(matrix, null, 2)}\n`);
  writeFileSync(matrixMdPath, renderMatrix(matrix, entries));
  return {
    matrix,
    entries,
    written: [matrixJsonPath, matrixMdPath, ...written],
  };
}
