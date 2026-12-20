'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Button,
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

type WritableProject = ProjectView & { role: 'write' | 'owner' };

type Opening =
  | { status: 'loading' }
  | {
      status: 'project';
      project: WritableProject;
      writableProjects: readonly WritableProject[];
      initialGround: Ground;
    }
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

function isWritableProject(project: ProjectView): project is WritableProject {
  return project.role === 'write' || project.role === 'owner';
}

/**
 * "New study": a calm single-sheet doorway that creates the study at version 1
 * (`collecting: 'paused'`) on the first unused project colour and opens
 * directly in the researcher's chosen starting place in one click.
 */
export function NewStudy({ projectId, onSaved }: NewStudyProps) {
  const { me, reload } = useMe();
  useTitle(placeTitle(S.newStudy, S.product));
  if (me.status === 'loading') return <Loading />;
  if (me.status !== 'person') return <Stopped heading={S.newStudy} why={blockingMe(me, reload, S.studyNotLoaded)} />;
  return <InProject key={projectId ?? '__default__'} person={me.person} projectId={projectId} onSaved={onSaved} />;
}

function InProject({ person, projectId, onSaved }: NewStudyProps & { person: Person }) {
  const { shell, studies } = usePorts();
  const { signedOut } = useMe();
  const [opening, setOpening] = useState<Opening>({ status: 'loading' });

  const load = useCallback(async () => {
    const listed = await shell.listProjects();
    if (listed.status === 'signed-out') return signedOut();
    const retry = () => {
      setOpening({ status: 'loading' });
      void load();
    };
    if (listed.status === 'held') return setOpening({ status: 'not-available', onRetry: retry });
    if (listed.status !== 'projects') return setOpening({ status: 'not-loaded', words: S.studyNotLoaded, onRetry: retry });
    const writableProjects = listed.projects.filter(isWritableProject);
    const project =
      projectId === null
        ? writableProjects[0]
        : writableProjects.find((candidate) => candidate.id === projectId);
    if (!project) {
      return setOpening({ status: 'not-open', words: S.noProjectHere(person.email) });
    }
    const siblings = await studies.listStudies({ projectId: project.id });
    if (siblings.status === 'signed-out') return signedOut();
    const taken = siblings.status === 'studies' ? siblings.studies.map((study) => study.ground) : [];
    setOpening({
      status: 'project',
      project,
      writableProjects,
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
      initialProject={opening.project}
      writableProjects={opening.writableProjects}
      initialGround={opening.initialGround}
      onSaved={onSaved}
    />
  );
}

function NewStudyForm({
  initialProject,
  writableProjects,
  initialGround,
  onSaved,
}: {
  initialProject: WritableProject;
  writableProjects: readonly WritableProject[];
  initialGround: Ground;
  onSaved: (studyId: string, destinationPath: string) => void;
}) {
  const { studies } = usePorts();
  const { signedOut } = useMe();
  const [project, setProject] = useState<WritableProject>(initialProject);
  const [studyIdByProject, setStudyIdByProject] = useState<Record<string, string>>(() => ({
    [initialProject.id]: pendingStudyId(initialProject.id),
  }));
  const [name, setName] = useState('');
  const [ground, setGround] = useState<Ground>(initialGround);
  const [groundTouched, setGroundTouched] = useState(false);
  const [researchQuestion, setResearchQuestion] = useState('');
  const [activeTarget, setActiveTarget] = useState<NewStudyStartWith>('interview-protocol');
  const [nameError, setNameError] = useState<string | null>(null);
  const [failure, setFailure] = useState<FailureState | null>(null);
  const [saving, setSaving] = useState(false);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const projectSwitchSeqRef = useRef(0);
  const attemptByProjectRef = useRef<Record<string, StoredAttempt | null>>({
    [initialProject.id]: readPendingAttempt(initialProject.id),
  });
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

  const currentStudyId = studyIdByProject[project.id] ?? pendingStudyId(project.id);

  const handleProjectChange = async (nextProjectId: string) => {
    if (busyRef.current) return;
    const nextProject = writableProjects.find((candidate) => candidate.id === nextProjectId);
    if (!nextProject || nextProject.id === project.id) return;
    const switchSeq = ++projectSwitchSeqRef.current;
    setProject(nextProject);
    setStudyIdByProject((prev) =>
      prev[nextProject.id] ? prev : { ...prev, [nextProject.id]: pendingStudyId(nextProject.id) },
    );
    if (!(nextProject.id in attemptByProjectRef.current)) {
      attemptByProjectRef.current[nextProject.id] = readPendingAttempt(nextProject.id);
    }
    if (failure?.kind === 'error' && failure.status !== 'ambiguous') {
      setFailure(null);
    }
    if (!groundTouched) {
      const siblings = await studies.listStudies({ projectId: nextProject.id });
      if (!mountedRef.current || switchSeq !== projectSwitchSeqRef.current) return;
      if (siblings.status === 'signed-out') {
        signedOut();
        return;
      }
      if (siblings.status === 'studies') {
        setGround(nextGround(siblings.studies.map((study) => study.ground)));
      }
    }
  };

  const finish = (targetProjectId: string, createdStudyId: string, destination: string) => {
    forgetPending(targetProjectId);
    attemptByProjectRef.current[targetProjectId] = null;
    onSaved(createdStudyId, destination);
  };

  const submitCreation = async (startWith: NewStudyStartWith) => {
    if (busyRef.current) return;
    setActiveTarget(startWith);
    const trimmedName = name.trim();
    if (trimmedName.length === 0) {
      setNameError(S.newStudyForm.nameRequired);
      focusNext('name');
      return;
    }

    const targetProject = project;
    const targetStudyId = currentStudyId;
    const trimmedRQ = researchQuestion.trim();
    const requestBody = JSON.stringify({
      projectId: targetProject.id,
      studyId: targetStudyId,
      name: trimmedName,
      ground,
      researchQuestion: trimmedRQ,
      collecting: 'paused',
    });

    let attempt = attemptByProjectRef.current[targetProject.id] ?? null;
    if (!attempt || attempt.body !== requestBody) {
      attempt = { key: crypto.randomUUID(), body: requestBody };
      attemptByProjectRef.current[targetProject.id] = attempt;
      writePendingAttempt(targetProject.id, attempt);
    }

    busyRef.current = true;
    setSaving(true);
    setNameError(null);
    const reply = await studies.createStudy({
      projectId: targetProject.id,
      studyId: targetStudyId,
      name: trimmedName,
      ground,
      researchQuestion: trimmedRQ,
      collecting: 'paused',
      idempotencyKey: attempt.key,
    });
    busyRef.current = false;
    if (!mountedRef.current) {
      if (reply.status === 'created') {
        forgetPending(targetProject.id);
      }
      return;
    }
    setSaving(false);

    if (reply.status === 'signed-out') {
      signedOut();
      return;
    }
    const destination = destinationForStart(targetStudyId, startWith);
    if (reply.status === 'created') {
      finish(targetProject.id, targetStudyId, destination);
      return;
    }
    if (reply.status === 'stale') {
      const existing = reply.current.protocol;
      if (
        existing.name === trimmedName
        && existing.researchQuestion === trimmedRQ
        && studyGround(targetStudyId, existing.ground) === ground
      ) {
        finish(targetProject.id, targetStudyId, destination);
        return;
      }
      setFailure({ kind: 'stale', current: reply.current });
      focusNext('notice');
      return;
    }
    if (reply.status === 'key-reused') {
      attemptByProjectRef.current[targetProject.id] = null;
      writePendingAttempt(targetProject.id, null);
    }
    setFailure({ kind: 'error', status: reply.status });
    focusNext('notice');
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submitCreation('interview-protocol');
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
                    onClick={() => finish(project.id, currentStudyId, destinationForStart(currentStudyId, activeTarget))}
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
                    <Button type="button" onClick={() => void submitCreation(activeTarget)}>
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

        {writableProjects.length > 1 ? (
          <Field label={f.project} htmlFor="new-study-project">
            <select
              value={project.id}
              disabled={saving}
              onChange={(event) => void handleProjectChange(event.target.value)}
              className="min-h-11 w-full md:min-h-9"
            >
              {writableProjects.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name}
                </option>
              ))}
            </select>
          </Field>
        ) : null}

        <GroundChoice
          legend={f.color}
          value={ground}
          onChange={(next) => {
            setGround(next);
            setGroundTouched(true);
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

        <div className="flex flex-wrap items-center gap-x-5 gap-y-3 pt-2">
          <Button
            type="submit"
            variant="primary"
            disabled={saving && activeTarget !== 'interview-protocol'}
            pending={saving && activeTarget === 'interview-protocol' && f.creating}
          >
            {f.startOptions['interview-protocol']}
          </Button>
          <Button
            type="button"
            variant="quiet"
            disabled={saving && activeTarget !== 'import'}
            pending={saving && activeTarget === 'import' && f.creating}
            onClick={() => void submitCreation('import')}
          >
            {f.startOptions.import}
          </Button>
          <Button
            type="button"
            variant="quiet"
            disabled={saving && activeTarget !== 'analysis-protocol'}
            pending={saving && activeTarget === 'analysis-protocol' && f.creating}
            onClick={() => void submitCreation('analysis-protocol')}
          >
            {f.startOptions['analysis-protocol']}
          </Button>
          <Link href={`/projects/${project.id}`} className={QUIET_LINK}>
            {f.cancel}
          </Link>
        </div>
      </form>
    </div>
  );
}
