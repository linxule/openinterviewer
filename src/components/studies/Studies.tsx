'use client';

import Link from 'next/link';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Blocked, Loading } from '@/components/shell/notices';
import { Button, Empty, Facts, Field, Notice, Register, STUDY_STATE_WORDS, Shelf, StudyRow } from '@/components/ui';
import type { Person } from '@/lib/people/types';
import type { MethodReply, ProjectView, StudySummary } from '@/lib/storage/methods';
import type { StudiesPort } from './port';
import { S } from './strings';

type ProjectStudies =
  | { status: 'studies'; studies: StudySummary[] }
  /** The person's place in the project ended after the list of projects was read. */
  | { status: 'gone' }
  | { status: 'not-loaded' };

type Listing =
  | { status: 'loading' }
  | { status: 'listed'; projects: ProjectView[]; studies: Record<string, ProjectStudies> }
  | { status: 'not-available' }
  | { status: 'not-loaded' };

function projectStudies(reply: MethodReply<'listStudies'>): ProjectStudies {
  if (reply.status === 'studies') return reply;
  return { status: reply.status === 'forbidden' || reply.status === 'not-found' ? 'gone' : 'not-loaded' };
}

/** A link among a project's actions, in the face of a text button. */
const ACTION_LINK =
  'inline-flex min-h-11 items-center font-sans text-meta font-medium text-action underline-offset-4 hover:underline md:min-h-9';

const projectHeadingId = (projectId: string) => `project-${projectId}`;

export interface StudiesProps {
  port: StudiesPort;
  person: Person;
  /** A request found the sign-in ended. */
  onSignedOut: () => void;
}

/**
 * The Studies list: every study under its project's name, which links to the
 * project, where its people are. What a person may not do is not drawn: only
 * someone who can edit a project sees "New study" in it, and only an
 * installation owner sees "Create project".
 */
export function Studies({ port, person, onSignedOut }: StudiesProps) {
  const [listing, setListing] = useState<Listing>({ status: 'loading' });
  const [said, setSaid] = useState('');
  const [created, setCreated] = useState<string | null>(null);

  const load = useCallback(async () => {
    const listed = await port.listProjects();
    if (listed.status === 'signed-out') return onSignedOut();
    if (listed.status !== 'projects') return setListing({ status: listed.status === 'held' ? 'not-available' : 'not-loaded' });
    const mine = listed.projects.filter((project) => project.role !== null);
    const replies = await Promise.all(mine.map((project) => port.listStudies({ projectId: project.id })));
    const studies: Record<string, ProjectStudies> = {};
    for (const [index, reply] of replies.entries()) {
      if (reply.status === 'signed-out') return onSignedOut();
      studies[mine[index].id] = projectStudies(reply);
    }
    setListing({ status: 'listed', projects: listed.projects, studies });
  }, [port, onSignedOut]);

  useEffect(() => {
    void load();
  }, [load]);

  // A project just created is where the person is working: its name takes focus.
  useEffect(() => {
    if (created) document.getElementById(projectHeadingId(created))?.querySelector('a')?.focus();
  }, [created]);

  const retry = () => {
    setListing({ status: 'loading' });
    void load();
  };

  if (listing.status === 'loading') return <Loading className="mt-7" />;
  if (listing.status === 'not-available') return <Blocked why={{ status: 'not-available', onRetry: retry }} />;
  if (listing.status === 'not-loaded') return <Blocked why={{ status: 'not-loaded', words: S.notLoaded, onRetry: retry }} />;

  const mine = listing.projects.filter((project) => project.role !== null);
  if (mine.length === 0 && !person.installationOwner) return <Blocked why={{ status: 'no-project', email: person.email }} />;

  const onCreated = (project: ProjectView) => {
    setListing({
      status: 'listed',
      projects: [...listing.projects, project],
      studies: { ...listing.studies, [project.id]: { status: 'studies', studies: [] } },
    });
    setCreated(project.id);
    setSaid(S.create.created(project.name));
  };

  return (
    <div className="mt-7 space-y-10 font-sans">
      {listing.projects.map((project) => (
        <ProjectSection key={project.id} project={project} studies={listing.studies[project.id]} onRetry={retry} />
      ))}
      {person.installationOwner ? (
        <CreateProject key={mine.length} port={port} first={mine.length === 0} onCreated={onCreated} onSignedOut={onSignedOut} onCheck={retry} />
      ) : null}
      <div role="status" aria-live="polite" className="sr-only">{said}</div>
    </div>
  );
}

function ProjectSection({ project, studies, onRetry }: {
  project: ProjectView;
  /** Absent for a project the person is not a member of: an installation owner sees its name and owner only. */
  studies: ProjectStudies | undefined;
  onRetry: () => void;
}) {
  const headingId = projectHeadingId(project.id);
  const canEdit = project.role === 'write' || project.role === 'owner';
  const facts = [
    project.role === 'owner' ? null : project.owner ? S.owner(project.owner.name ?? project.owner.email) : S.noOwner,
    project.role === 'read' ? S.canRead : null,
    project.role === null ? S.notMember : null,
  ];
  const newStudy = (
    <Link href={`/studies/new?project=${encodeURIComponent(project.id)}`} aria-label={S.newStudyIn(project.name)} className={ACTION_LINK}>
      {S.newStudy}
    </Link>
  );

  return (
    <section aria-labelledby={headingId}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-6">
        <h2 id={headingId} className="min-w-0 text-heading">
          <Link href={`/projects/${project.id}`} className="text-ink-900 underline-offset-4 hover:text-action hover:underline">
            {project.name}
          </Link>
        </h2>
        {studies ? (
          <p className="flex items-baseline gap-x-5">
            <Link href={`/projects/${project.id}#people`} aria-label={S.peopleIn(project.name)} className={ACTION_LINK}>
              {S.people}
            </Link>
            {canEdit && studies.status === 'studies' && studies.studies.length > 0 ? newStudy : null}
          </p>
        ) : null}
      </div>
      {facts.some((fact) => fact !== null) ? <p><Facts items={facts} /></p> : null}

      {studies?.status === 'studies' && studies.studies.length > 0 ? (
        <Shelf label={project.name} className="mt-3">
          {studies.studies.map((study) => (
            <StudyRow
              key={study.id}
              href={`/studies/${study.id}`}
              name={study.name}
              ground={study.ground}
              facts={[
                STUDY_STATE_WORDS[study.collecting],
                ...(study.inProgress > 0 ? [S.inProgress(study.inProgress)] : []),
                S.interviews(study.interviews),
              ]}
            />
          ))}
        </Shelf>
      ) : null}
      {studies?.status === 'studies' && studies.studies.length === 0 ? (
        <Empty action={canEdit ? newStudy : undefined}>{S.noStudy}</Empty>
      ) : null}
      {studies?.status === 'gone' ? <Empty>{S.projectGone}</Empty> : null}
      {studies?.status === 'not-loaded' ? (
        <Empty action={<Button type="button" variant="text" onClick={onRetry}>{S.tryAgain}</Button>}>{S.projectNotLoaded}</Empty>
      ) : null}
    </section>
  );
}

type CreateFailure = 'forbidden' | 'invalid' | 'held' | 'unavailable' | 'ambiguous';

function CreateProject({ port, first, onCreated, onSignedOut, onCheck }: {
  port: StudiesPort;
  /** The person has no project: the form is the screen, open from the start. */
  first: boolean;
  onCreated: (project: ProjectView) => void;
  onSignedOut: () => void;
  /** Reads the list again after a creation that could not be confirmed. Nothing is sent twice. */
  onCheck: () => void;
}) {
  const [open, setOpen] = useState(first);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<CreateFailure | null>(null);
  const fieldId = useId();
  const field = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<'field' | 'trigger' | null>(null);

  useEffect(() => {
    if (focusNext.current === 'field') field.current?.focus();
    if (focusNext.current === 'trigger') trigger.current?.focus();
    focusNext.current = null;
  }, [open]);

  if (!open) {
    return (
      <Button
        ref={trigger}
        type="button"
        variant="text"
        className="-ml-1"
        onClick={() => {
          focusNext.current = 'field';
          setOpen(true);
        }}
      >
        {S.create.open}
      </Button>
    );
  }

  const close = () => {
    focusNext.current = 'trigger';
    setOpen(false);
    setName('');
    setFailure(null);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const wanted = name.trim();
    if (wanted === '' || busy) return;
    setBusy(true);
    const reply = await port.createProject({ name: wanted });
    setBusy(false);
    if (reply.status === 'created') return onCreated(reply.project);
    if (reply.status === 'signed-out') return onSignedOut();
    setFailure(reply.status === 'not-found' ? 'forbidden' : reply.status);
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="max-w-measure space-y-3">
      {first ? <p className="text-body text-ink-700">{S.create.none}</p> : null}
      <Field label={S.create.name} htmlFor={fieldId}>
        <input
          ref={field}
          type="text"
          value={name}
          maxLength={200}
          autoComplete="off"
          onChange={(event) => {
            setName(event.target.value);
            setFailure(null);
          }}
        />
      </Field>
      {failure ? (
        <Notice
          tone="error"
          role="alert"
          actions={failure === 'ambiguous' ? <Button type="button" onClick={onCheck}>{S.create.check}</Button> : undefined}
        >
          {S.create[failure]}
        </Notice>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={name.trim() === '' || busy || failure === 'ambiguous'}>
          {busy ? S.create.creating : S.create.submit}
        </Button>
        {first ? null : <Button type="button" onClick={close}>{S.create.cancel}</Button>}
      </div>
    </form>
  );
}
