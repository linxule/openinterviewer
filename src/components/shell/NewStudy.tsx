'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Button,
  Choice,
  Field,
  GroundChoice,
  Notice,
  PageHeading,
  QUIET_LINK,
  TextLink,
  placeTitle,
  useFocusNext,
} from '@/components/ui';
import type { Person } from '@/lib/people/types';
import { nextGround, studyGround, type Ground } from '@/lib/protocol/ground';
import type { StudyRevision } from '@/lib/protocol/types';
import { PROTOCOL_LIMITS } from '@/lib/protocol/validate';
import type { ProjectView } from '@/lib/storage/methods';
import { useMe } from './me';
import { Loading, Stopped, blockingMe, type Blocking } from './notices';
import { usePorts } from './ports';
import { S } from './strings';
import { useTitle } from './title';

export type NewStudyStartWith = 'interview-protocol' | 'import' | 'analysis-protocol';

type Opening =
  | { status: 'loading' }
  | { status: 'project'; project: ProjectView & { role: 'write' | 'owner' }; initialGround: Ground }
  | Blocking;

type CreateErrorKind = keyof typeof S.newStudyForm.errors;

type FailureState =
  | { kind: 'error'; status: CreateErrorKind }
  | { kind: 'stale'; current: StudyRevision };

export interface NewStudyProps {
  /** The project the address names. */
  projectId: string | null;
  /** Called once the study is stored at version 1, with its id and the chosen starting destination path. */
  onSaved: (studyId: string, destinationPath: string) => void;
}

const START_OPTIONS: readonly { value: NewStudyStartWith; label: string }[] = [
  { value: 'interview-protocol', label: S.newStudyForm.startOptions['interview-protocol'] },
  { value: 'import', label: S.newStudyForm.startOptions.import },
  { value: 'analysis-protocol', label: S.newStudyForm.startOptions['analysis-protocol'] },
];

const pendingName = (projectId: string) => `oi:new-study:${projectId}`;
const pendingAttemptName = (projectId: string) => `oi:new-study-attempt:${projectId}`;

export function destinationForStart(studyId: string, startWith: NewStudyStartWith): string {
  switch (startWith) {
    case 'import':
      return `/studies/${studyId}/interviews?import=1`;
    case 'interview-protocol':
      return `/studies/${studyId}/interview-protocol`;
    case 'analysis-protocol':
      return `/studies/${studyId}/analysis-protocol`;
  }
}

/**
 * The id of the study being started in this tab for this project. It stays
 * the same over a reload and across ambiguous retries, and is forgotten once
 * the study is created.
 */
function pendingStudyId(projectId: string | null): string {
  const minted = crypto.randomUUID();
  if (projectId === null) return minted;
  try {
    const kept = window.sessionStorage.getItem(pendingName(projectId));
    if (kept) return kept;
    window.sessionStorage.setItem(pendingName(projectId), minted);
  } catch {
    // Without session storage the id lives in this render's memory only.
  }
  return minted;
}

type StoredAttempt = { key: string; body: string };

function readPendingAttempt(projectId: string): StoredAttempt | null {
  try {
    const raw = window.sessionStorage.getItem(pendingAttemptName(projectId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed
      && typeof parsed === 'object'
      && typeof (parsed as StoredAttempt).key === 'string'
      && typeof (parsed as StoredAttempt).body === 'string'
    ) {
      return { key: (parsed as StoredAttempt).key, body: (parsed as StoredAttempt).body };
    }
  } catch {
    // Ignore unreadable tab storage.
  }
  return null;
}

function writePendingAttempt(projectId: string, attempt: StoredAttempt | null): void {
  try {
    if (attempt === null) {
      window.sessionStorage.removeItem(pendingAttemptName(projectId));
    } else {
      window.sessionStorage.setItem(pendingAttemptName(projectId), JSON.stringify(attempt));
    }
  } catch {
    // Without session storage the in-memory ref still preserves the key across retries.
  }
}

function forgetPending(projectId: string) {
  try {
    window.sessionStorage.removeItem(pendingName(projectId));
    window.sessionStorage.removeItem(pendingAttemptName(projectId));
  } catch {
    // Nothing was kept.
  }
}

/**
 * "New study": a calm single-sheet doorway that creates the study at version 1
 * (`collecting: 'paused'`) on the first unused project colour and opens
 * directly in the researcher's chosen starting place.
 */
export function NewStudy({ projectId, onSaved }: NewStudyProps) {
  const { me, reload } = useMe();
  useTitle(placeTitle(S.newStudy, S.product));
  if (me.status === 'loading') return <Loading />;
  if (me.status !== 'person') return <Stopped heading={S.newStudy} why={blockingMe(me, reload, S.studyNotLoaded)} />;
  return <InProject key={projectId} person={me.person} projectId={projectId} onSaved={onSaved} />;
}

function InProject({ person, projectId, onSaved }: NewStudyProps & { person: Person }) {
  const { shell, studies } = usePorts();
  const { signedOut } = useMe();
  const [opening, setOpening] = useState<Opening>({ status: 'loading' });
  const [studyId] = useState(() => pendingStudyId(projectId));

  const load = useCallback(async () => {
    const listed = await shell.listProjects();
    if (listed.status === 'signed-out') return signedOut();
    const retry = () => {
      setOpening({ status: 'loading' });
      void load();
    };
    if (listed.status === 'held') return setOpening({ status: 'not-available', onRetry: retry });
    if (listed.status !== 'projects') return setOpening({ status: 'not-loaded', words: S.studyNotLoaded, onRetry: retry });
    const project = listed.projects.find((candidate) => candidate.id === projectId);
    if (!project || (project.role !== 'write' && project.role !== 'owner')) {
      return setOpening({ status: 'not-open', words: S.noProjectHere(person.email) });
    }
    const siblings = await studies.listStudies({ projectId: project.id });
    if (siblings.status === 'signed-out') return signedOut();
    const taken = siblings.status === 'studies' ? siblings.studies.map((study) => study.ground) : [];
    setOpening({
      status: 'project',
      project: { ...project, role: project.role },
      initialGround: nextGround(taken),
    });
  }, [shell, studies, signedOut, projectId, person.email]);

  useEffect(() => {
    void load();
  }, [load]);

  if (opening.status === 'loading') return <Loading />;
  if (opening.status !== 'project') return <Stopped heading={S.newStudy} why={opening} />;

  return (
    <NewStudyForm
      project={opening.project}
      studyId={studyId}
      initialGround={opening.initialGround}
      onSaved={onSaved}
    />
  );
}

function NewStudyForm({
  project,
  studyId,
  initialGround,
  onSaved,
}: {
  project: ProjectView & { role: 'write' | 'owner' };
  studyId: string;
  initialGround: Ground;
  onSaved: (studyId: string, destinationPath: string) => void;
}) {
  const { studies } = usePorts();
  const { signedOut } = useMe();
  const [name, setName] = useState('');
  const [ground, setGround] = useState<Ground>(initialGround);
  const [researchQuestion, setResearchQuestion] = useState('');
  const [startWith, setStartWith] = useState<NewStudyStartWith>('interview-protocol');
  const [nameError, setNameError] = useState<string | null>(null);
  const [failure, setFailure] = useState<FailureState | null>(null);
  const [saving, setSaving] = useState(false);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const attemptRef = useRef<StoredAttempt | null>(readPendingAttempt(project.id));
  const nameInputRef = useRef<HTMLInputElement>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  const focusNext = useFocusNext<'name' | 'notice'>((to) =>
    to === 'name' ? nameInputRef.current : noticeRef.current,
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const finish = (destination: string) => {
    forgetPending(project.id);
    attemptRef.current = null;
    onSaved(studyId, destination);
  };

  const submitCreation = async () => {
    if (busyRef.current) return;
    const trimmedName = name.trim();
    if (trimmedName.length === 0) {
      setNameError(S.newStudyForm.nameRequired);
      focusNext('name');
      return;
    }
    const trimmedRQ = researchQuestion.trim();
    const requestBody = JSON.stringify({
      projectId: project.id,
      studyId,
      name: trimmedName,
      ground,
      researchQuestion: trimmedRQ,
      collecting: 'paused',
    });

    let attempt = attemptRef.current;
    if (!attempt || attempt.body !== requestBody) {
      attempt = { key: crypto.randomUUID(), body: requestBody };
      attemptRef.current = attempt;
      writePendingAttempt(project.id, attempt);
    }

    busyRef.current = true;
    setSaving(true);
    setNameError(null);
    const reply = await studies.createStudy({
      projectId: project.id,
      studyId,
      name: trimmedName,
      ground,
      researchQuestion: trimmedRQ,
      collecting: 'paused',
      idempotencyKey: attempt.key,
    });
    busyRef.current = false;
    if (!mountedRef.current) {
      if (reply.status === 'created') {
        forgetPending(project.id);
      }
      return;
    }
    setSaving(false);

    if (reply.status === 'signed-out') {
      signedOut();
      return;
    }
    const destination = destinationForStart(studyId, startWith);
    if (reply.status === 'created') {
      finish(destination);
      return;
    }
    if (reply.status === 'stale') {
      const existing = reply.current.protocol;
      if (
        existing.name === trimmedName
        && existing.researchQuestion === trimmedRQ
        && studyGround(studyId, existing.ground) === ground
      ) {
        finish(destination);
        return;
      }
      setFailure({ kind: 'stale', current: reply.current });
      focusNext('notice');
      return;
    }
    if (reply.status === 'key-reused') {
      attemptRef.current = null;
      writePendingAttempt(project.id, null);
    }
    setFailure({ kind: 'error', status: reply.status });
    focusNext('notice');
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submitCreation();
  };

  const f = S.newStudyForm;
  const retryable =
    failure?.kind === 'error'
    && (failure.status === 'ambiguous' || failure.status === 'unavailable');

  return (
    <div className="font-sans">
      <p className="mb-2">
        <TextLink href={`/projects/${project.id}`}>{project.name}</TextLink>
      </p>
      <PageHeading title={S.newStudy} />

      <form onSubmit={handleSubmit} className="mt-8 max-w-[44rem] space-y-8">
        {failure ? (
          <div ref={noticeRef} tabIndex={-1}>
            {failure.kind === 'stale' ? (
              <Notice
                actions={
                  <Button
                    type="button"
                    variant="primary"
                    onClick={() => finish(destinationForStart(studyId, startWith))}
                  >
                    {f.openExisting}
                  </Button>
                }
              >
                {f.alreadyCreated}
              </Notice>
            ) : (
              <Notice
                tone={failure.status === 'held' ? 'neutral' : 'error'}
                actions={
                  retryable ? (
                    <Button type="button" onClick={() => void submitCreation()}>
                      {f.tryAgain}
                    </Button>
                  ) : undefined
                }
              >
                {f.errors[failure.status]}
              </Notice>
            )}
          </div>
        ) : null}

        <Field
          label={f.name}
          htmlFor="new-study-name"
          voice="words"
          error={nameError ?? undefined}
        >
          <input
            ref={nameInputRef}
            type="text"
            value={name}
            maxLength={PROTOCOL_LIMITS.name}
            autoComplete="off"
            onChange={(event) => {
              setName(event.target.value);
              setNameError(null);
              if (failure?.kind === 'error' && failure.status !== 'ambiguous') {
                setFailure(null);
              }
            }}
          />
        </Field>

        <GroundChoice
          legend={f.color}
          value={ground}
          onChange={(next) => {
            setGround(next);
            if (failure?.kind === 'error' && failure.status !== 'ambiguous') {
              setFailure(null);
            }
          }}
        />

        <Field
          label={f.researchQuestion}
          htmlFor="new-study-research-question"
          hint={f.researchQuestionHint}
        >
          <textarea
            rows={3}
            value={researchQuestion}
            maxLength={PROTOCOL_LIMITS.researchQuestion}
            onChange={(event) => {
              setResearchQuestion(event.target.value);
              if (failure?.kind === 'error' && failure.status !== 'ambiguous') {
                setFailure(null);
              }
            }}
          />
        </Field>

        <Choice
          legend={f.startWith}
          value={startWith}
          options={START_OPTIONS}
          onChange={setStartWith}
        />

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-2">
          <Button
            type="submit"
            variant="primary"
            disabled={name.trim().length === 0}
            pending={saving && f.creating}
          >
            {f.submit}
          </Button>
          <Link href={`/projects/${project.id}`} className={QUIET_LINK}>
            {f.cancel}
          </Link>
        </div>
      </form>
    </div>
  );
}
