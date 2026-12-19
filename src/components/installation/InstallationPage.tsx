'use client';

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useMe } from '@/components/shell/me';
import { Blocked, Loading, blockingMe } from '@/components/shell/notices';
import { S as ShellStrings } from '@/components/shell/strings';
import { useTitle } from '@/components/shell/title';
import {
  Button,
  ConfirmInPlace,
  Empty,
  Facts,
  Field,
  Notice,
  Outcome,
  PageHeading,
  RowName,
  Section,
  TextLink,
  nextGround,
  placeTitle,
  useFocusNext,
} from '@/components/ui';
import type { Person } from '@/lib/people/types';
import type { Protocol } from '@/lib/protocol/types';
import type { ProjectView, StudySummary } from '@/lib/storage/methods';
import type { InstallationPort, InstallationReadinessView } from './port';
import { describeReadinessError, S } from './strings';

type SampleState =
  | { loaded: false }
  | { loaded: true; projectId: string; studyId: string; studyName: string };

type SourceStudyOption = {
  study: StudySummary;
  project: ProjectView;
};

type LoadedInstallation =
  | { status: 'loading' }
  | { status: 'not-available' }
  | { status: 'not-loaded' }
  | { status: 'forbidden' }
  | {
      status: 'loaded';
      viewer: Person;
      readiness: InstallationReadinessView;
      owners: Person[];
      sample: SampleState;
      writableProjects: ProjectView[];
      studiesByProject: Record<string, StudySummary[]>;
      sourceStudies: SourceStudyOption[];
    };

type PageError = { words: string; ambiguous?: boolean };

const PROVIDER_LABELS = [
  ['anthropic', 'Anthropic'],
  ['gemini', 'Google Gemini'],
  ['openai', 'OpenAI'],
  ['openrouter', 'OpenRouter'],
] as const;

function personLabel(person: Person): string {
  return person.name ?? person.email;
}

function mapFailure(status: string, invalidWords: string): PageError {
  switch (status) {
    case 'invalid':
      return { words: invalidWords };
    case 'forbidden':
      return { words: S.errors.forbidden };
    case 'not-found':
      return { words: S.errors.notFound };
    case 'held':
      return { words: S.errors.held };
    case 'ambiguous':
      return { words: S.errors.ambiguous, ambiguous: true };
    default:
      return { words: S.errors.unavailable };
  }
}

export interface InstallationPageProps {
  port: InstallationPort;
}

export function InstallationPage({ port }: InstallationPageProps) {
  const { me, reload: reloadMe, signedOut } = useMe();
  useTitle(placeTitle(S.heading, ShellStrings.product));

  const [state, setState] = useState<LoadedInstallation>({ status: 'loading' });
  const [pageError, setPageError] = useState<PageError | null>(null);

  const [sampleBusy, setSampleBusy] = useState(false);
  const [sampleOutcome, setSampleOutcome] = useState<string | null>(null);

  const [copyOpen, setCopyOpen] = useState(false);
  const [sourceStudyId, setSourceStudyId] = useState('');
  const [destinationProjectId, setDestinationProjectId] = useState('');
  const [copyName, setCopyName] = useState('');
  const [copying, setCopying] = useState(false);
  const [copiedStudy, setCopiedStudy] = useState<{ studyId: string; message: string } | null>(null);
  const pendingCopyRef = useRef<{
    signature: string;
    studyId: string;
    idempotencyKey: string;
    protocol: Protocol;
  } | null>(null);

  const [addOwnerOpen, setAddOwnerOpen] = useState(false);
  const [ownerEmail, setOwnerEmail] = useState('');
  const [addingOwner, setAddingOwner] = useState(false);
  const [ownerOutcome, setOwnerOutcome] = useState<string | null>(null);

  const sourceSelectId = useId();
  const destSelectId = useId();
  const copyNameId = useId();
  const ownerEmailId = useId();

  const errorRef = useRef<HTMLDivElement>(null);
  const sampleOutcomeRef = useRef<HTMLParagraphElement>(null);
  const copiedOutcomeRef = useRef<HTMLParagraphElement>(null);
  const ownerOutcomeRef = useRef<HTMLParagraphElement>(null);
  const addOwnerTriggerRef = useRef<HTMLButtonElement>(null);
  const ownerEmailRef = useRef<HTMLInputElement>(null);

  type FocusTarget =
    | 'error'
    | 'sample-outcome'
    | 'copied-outcome'
    | 'owner-outcome'
    | 'add-owner-trigger'
    | 'owner-email';
  const focusNext = useFocusNext((to: FocusTarget) => {
    switch (to) {
      case 'error':
        return errorRef.current;
      case 'sample-outcome':
        return sampleOutcomeRef.current;
      case 'copied-outcome':
        return copiedOutcomeRef.current;
      case 'owner-outcome':
        return ownerOutcomeRef.current;
      case 'add-owner-trigger':
        return addOwnerTriggerRef.current;
      case 'owner-email':
        return ownerEmailRef.current;
    }
  });

  const showError = (err: PageError) => {
    focusNext('error');
    setPageError(err);
  };

  const load = useCallback(async (viewer: Person) => {
    setPageError(null);
    const [readinessReply, ownersReply, sampleReply, projectsReply] = await Promise.all([
      port.readReadiness(),
      port.listInstallationOwners(),
      port.readSampleStatus(),
      port.listProjects(),
    ]);

    if (
      readinessReply.status === 'signed-out'
      || ownersReply.status === 'signed-out'
      || sampleReply.status === 'signed-out'
      || projectsReply.status === 'signed-out'
    ) {
      signedOut();
      return;
    }

    if (
      readinessReply.status === 'forbidden'
      || ownersReply.status === 'forbidden'
      || ownersReply.status === 'not-found'
      || sampleReply.status === 'forbidden'
      || sampleReply.status === 'not-found'
    ) {
      setState({ status: 'forbidden' });
      return;
    }

    if (
      readinessReply.status === 'held'
      || ownersReply.status === 'held'
      || sampleReply.status === 'held'
      || projectsReply.status === 'held'
    ) {
      setState({ status: 'not-available' });
      return;
    }

    if (
      readinessReply.status !== 'readiness'
      || ownersReply.status !== 'owners'
      || sampleReply.status !== 'sample'
      || projectsReply.status !== 'projects'
    ) {
      setState({ status: 'not-loaded' });
      return;
    }

    const memberProjects = projectsReply.projects.filter((project) => project.role !== null);
    const writableProjects = memberProjects.filter(
      (project) => project.role === 'owner' || project.role === 'write',
    );

    const studyReplies = await Promise.all(
      memberProjects.map((project) => port.listStudies({ projectId: project.id })),
    );
    const studiesByProject: Record<string, StudySummary[]> = {};
    const sourceStudies: SourceStudyOption[] = [];

    for (const [index, reply] of studyReplies.entries()) {
      if (reply.status === 'signed-out') {
        signedOut();
        return;
      }
      const project = memberProjects[index];
      const list = reply.status === 'studies' ? reply.studies : [];
      studiesByProject[project.id] = list;
      for (const study of list) {
        sourceStudies.push({ study, project });
      }
    }

    setSourceStudyId((prev) => {
      const chosen = sourceStudies.find((item) => item.study.id === prev) ?? sourceStudies[0];
      if (chosen && prev !== chosen.study.id) {
        setCopyName(S.copy.defaultCopyName(chosen.study.name));
      }
      return chosen?.study.id ?? '';
    });
    setDestinationProjectId((prev) =>
      writableProjects.some((p) => p.id === prev) ? prev : (writableProjects[0]?.id ?? ''),
    );

    setState({
      status: 'loaded',
      viewer,
      readiness: {
        release: readinessReply.release,
        ready: readinessReply.ready,
        errors: readinessReply.errors,
        providers: readinessReply.providers,
      },
      owners: ownersReply.owners,
      sample: sampleReply.loaded
        ? {
            loaded: true,
            projectId: sampleReply.projectId,
            studyId: sampleReply.studyId,
            studyName: sampleReply.studyName,
          }
        : { loaded: false },
      writableProjects,
      studiesByProject,
      sourceStudies,
    });
  }, [port, signedOut]);

  useEffect(() => {
    if (me.status === 'person' && me.person.installationOwner) {
      void load(me.person);
    }
  }, [me, load]);

  const activePerson =
    me.status === 'person'
      ? me.person
      : me.status === 'loading' && state.status === 'loaded'
        ? state.viewer
        : null;

  if (me.status === 'loading' && activePerson === null) {
    return (
      <>
        <PageHeading title={S.heading} />
        <Loading className="mt-7" />
      </>
    );
  }

  if (activePerson === null && me.status !== 'loading' && me.status !== 'person') {
    return (
      <>
        <PageHeading title={S.heading} />
        <Blocked why={blockingMe(me, reloadMe, S.notLoaded)} />
      </>
    );
  }

  const person = activePerson!;

  // Non-owners cannot reach or inspect Installation.
  if (!person.installationOwner || state.status === 'forbidden') {
    return (
      <>
        <PageHeading title={S.heading} />
        <Blocked why={{ status: 'not-open', words: S.notOwner(person.email) }} />
      </>
    );
  }

  const retry = () => {
    setState({ status: 'loading' });
    void load(person);
  };

  if (state.status === 'loading') {
    return (
      <>
        <PageHeading title={S.heading} />
        <Loading className="mt-7" />
      </>
    );
  }
  if (state.status === 'not-available') {
    return (
      <>
        <PageHeading title={S.heading} />
        <Blocked why={{ status: 'not-available', onRetry: retry }} />
      </>
    );
  }
  if (state.status === 'not-loaded') {
    return (
      <>
        <PageHeading title={S.heading} />
        <Blocked why={{ status: 'not-loaded', words: S.notLoaded, onRetry: retry }} />
      </>
    );
  }

  const { readiness, owners, sample, writableProjects, studiesByProject, sourceStudies } = state;

  const configuredProviders = PROVIDER_LABELS.filter(([key]) => readiness.providers[key]).map(
    ([, label]) => label,
  );
  const missingProviders = PROVIDER_LABELS.filter(([key]) => !readiness.providers[key]).map(
    ([, label]) => label,
  );
  const missingProvidersSentence = S.readiness.providersMissing(missingProviders);

  const selectedSource =
    sourceStudies.find((item) => item.study.id === sourceStudyId) ?? sourceStudies[0] ?? null;
  const selectedDestination =
    writableProjects.find((project) => project.id === destinationProjectId)
    ?? writableProjects[0]
    ?? null;

  const handleSeedSample = async () => {
    if (sampleBusy) return;
    setSampleBusy(true);
    setPageError(null);
    const reply = await port.seedSampleStudy();
    setSampleBusy(false);

    if (reply.status === 'signed-out') {
      signedOut();
      return;
    }
    if (reply.status === 'already-seeded') {
      focusNext('sample-outcome');
      setSampleOutcome(S.sample.alreadySeededOutcome);
      await load(person);
      return;
    }
    if (reply.status !== 'seeded') {
      showError(mapFailure(reply.status, S.errors.unavailable));
      return;
    }

    focusNext('sample-outcome');
    setSampleOutcome(S.sample.seededOutcome);
    await load(person);
  };

  const handleClearSample = async () => {
    setPageError(null);
    const reply = await port.clearSampleStudy();
    if (reply.status === 'signed-out') {
      signedOut();
      return;
    }
    if (reply.status === 'has-participant-data') {
      showError({ words: S.sample.hasParticipantData });
      return;
    }
    if (reply.status !== 'cleared') {
      showError(mapFailure(reply.status, S.errors.unavailable));
      return;
    }

    focusNext('sample-outcome');
    setSampleOutcome(S.sample.clearedOutcome);
    await load(person);
  };

  const handleCopyStudy = async (event: FormEvent) => {
    event.preventDefault();
    const wantedName = copyName.trim();
    if (!selectedSource || !selectedDestination || !wantedName || copying) return;

    setCopying(true);
    setPageError(null);
    setCopiedStudy(null);

    const signature = JSON.stringify([selectedSource.study.id, selectedDestination.id, wantedName]);
    let pending = pendingCopyRef.current?.signature === signature ? pendingCopyRef.current : null;
    if (!pending) {
      const sourceRead = await port.readStudy({ studyId: selectedSource.study.id });
      if (sourceRead.status === 'signed-out') {
        setCopying(false);
        signedOut();
        return;
      }
      if (sourceRead.status !== 'found') {
        setCopying(false);
        showError(mapFailure(sourceRead.status, S.errors.notFound));
        return;
      }

      const takenGrounds = (studiesByProject[selectedDestination.id] ?? []).map((s) => s.ground);
      const baseProtocol = structuredClone(sourceRead.current.protocol);
      const copiedProtocol: Protocol = {
        ...baseProtocol,
        name: wantedName,
        ground: nextGround(takenGrounds),
        reading: {
          ...baseProtocol.reading,
          codebook: baseProtocol.reading.codebook.map((code) => ({
            ...code,
            addedBy: person.id,
          })),
        },
      };
      pending = {
        signature,
        studyId: crypto.randomUUID(),
        idempotencyKey: `copy-${crypto.randomUUID()}`,
        protocol: copiedProtocol,
      };
      pendingCopyRef.current = pending;
    }

    const saveReply = await port.saveRevision({
      studyId: pending.studyId,
      expectedRevision: 0,
      projectId: selectedDestination.id,
      protocol: pending.protocol,
      idempotencyKey: pending.idempotencyKey,
    });
    setCopying(false);

    if (saveReply.status === 'signed-out') {
      signedOut();
      return;
    }
    if (saveReply.status !== 'saved') {
      if (saveReply.status === 'key-reused') pendingCopyRef.current = null;
      showError(mapFailure(saveReply.status, S.errors.invalidCopy));
      return;
    }

    pendingCopyRef.current = null;
    focusNext('copied-outcome');
    setCopiedStudy({
      studyId: pending.studyId,
      message: S.copy.copiedOutcome(wantedName, selectedDestination.name),
    });
    await load(person);
  };

  const handleAddOwner = async (event: FormEvent) => {
    event.preventDefault();
    const wantedEmail = ownerEmail.trim().toLowerCase();
    if (!wantedEmail || addingOwner) return;

    setAddingOwner(true);
    setPageError(null);
    setOwnerOutcome(null);
    const reply = await port.setInstallationOwner({
      email: wantedEmail,
      value: true,
    });
    setAddingOwner(false);

    if (reply.status === 'signed-out') {
      signedOut();
      return;
    }
    if (reply.status !== 'saved') {
      showError(mapFailure(reply.status, S.errors.invalidEmail));
      return;
    }

    setOwnerEmail('');
    setAddOwnerOpen(false);
    focusNext('owner-outcome');
    setOwnerOutcome(S.owners.addedOutcome(wantedEmail));
    await load(person);
  };

  const closeAddOwner = () => {
    focusNext('add-owner-trigger');
    setAddOwnerOpen(false);
    setOwnerEmail('');
    setPageError(null);
  };

  const handleRemoveOwner = async (target: Person) => {
    setPageError(null);
    const reply = await port.setInstallationOwner({
      email: target.email,
      value: false,
    });
    if (reply.status === 'signed-out') {
      signedOut();
      return;
    }
    if (reply.status === 'last-owner') {
      showError({ words: S.owners.lastOwnerError });
      return;
    }
    if (reply.status !== 'saved') {
      showError(mapFailure(reply.status, S.errors.unavailable));
      return;
    }

    if (target.id === person.id || target.email === person.email) {
      reloadMe();
      return;
    }
    focusNext('owner-outcome');
    setOwnerOutcome(S.owners.removedOutcome(personLabel(target)));
    setState({
      ...state,
      owners: owners.filter((candidate) => candidate.id !== target.id),
    });
  };

  return (
    <>
      <PageHeading title={S.heading} />
      <p className="mt-2 font-sans">
        <Facts items={[S.releaseFact(readiness.release)]} />
      </p>

      <div className="mt-8 space-y-8 font-sans">

      {pageError ? (
        <div ref={errorRef} tabIndex={-1}>
          <Notice
            tone="error"
            actions={
              pageError.ambiguous ? (
                <Button type="button" onClick={retry}>
                  {S.check}
                </Button>
              ) : undefined
            }
          >
            {pageError.words}
          </Notice>
        </div>
      ) : null}

      <Section id="readiness" title={S.readiness.heading}>
        {readiness.ready ? (
          <p className="max-w-measure text-body font-semibold text-ink-900">{S.readiness.ready}</p>
        ) : (
          <div className="max-w-measure space-y-3 border-l-[6px] border-ink-900 py-1 pl-4">
            <p className="text-body font-semibold text-ink-900">{S.readiness.notReady}</p>
            <ul className="list-disc space-y-1.5 pl-5 text-body text-ink-700">
              {readiness.errors.map((code) => (
                <li key={code}>{describeReadinessError(code)}</li>
              ))}
            </ul>
          </div>
        )}
        <div className="max-w-measure space-y-1 text-meta text-ink-700">
          <p>{S.readiness.providersConfigured(configuredProviders)}</p>
          {configuredProviders.length > 0 && missingProvidersSentence ? (
            <p className="text-ink-500">{missingProvidersSentence}</p>
          ) : null}
          <p className="text-ink-500">
            {readiness.providers.voiceTranscription
              ? S.readiness.voiceReady
              : S.readiness.voiceUnavailable}
          </p>
        </div>
      </Section>

      <Section id="sample-study" title={S.sample.heading} intro={S.sample.intro}>
        {sample.loaded ? (
          <div className="max-w-measure space-y-3">
            <p className="text-body text-ink-900">{S.sample.loadedSentence(sample.studyName)}</p>
            <div className="flex flex-wrap items-center gap-4">
              <TextLink href={`/studies/${encodeURIComponent(sample.studyId)}`}>
                {S.sample.openStudy}
              </TextLink>
              <TextLink href={`/projects/${encodeURIComponent(sample.projectId)}`}>
                {S.sample.openProject}
              </TextLink>
            </div>
            <ConfirmInPlace
              trigger={S.sample.removeTrigger}
              question={S.sample.removeQuestion}
              confirm={S.sample.removeConfirm}
              cancel={S.sample.removeCancel}
              tone="destructive"
              onConfirm={handleClearSample}
            >
              {S.sample.removeConsequence}
            </ConfirmInPlace>
          </div>
        ) : (
          <Empty
            action={
              <Button
                type="button"
                variant="quiet"
                pending={sampleBusy && S.sample.loading}
                onClick={() => void handleSeedSample()}
              >
                {S.sample.loadButton}
              </Button>
            }
          >
            {S.sample.absent}
          </Empty>
        )}
        {sampleOutcome ? (
          <Outcome ref={sampleOutcomeRef}>
            {sampleOutcome}
          </Outcome>
        ) : null}
      </Section>

      <Section
        id="copy-study"
        title={S.copy.heading}
        intro={S.copy.intro}
        fold={{
          open: copyOpen,
          onToggle: () => setCopyOpen((prev) => !prev),
          summary:
            sourceStudies.length === 0
              ? S.copy.noStudies
              : writableProjects.length === 0
                ? S.copy.noWritableProject
                : S.copy.summary,
        }}
      >
        {sourceStudies.length === 0 ? (
          <Empty>{S.copy.noStudies}</Empty>
        ) : writableProjects.length === 0 ? (
          <Empty>{S.copy.noWritableProject}</Empty>
        ) : selectedSource && selectedDestination ? (
          <form onSubmit={(event) => void handleCopyStudy(event)} className="max-w-measure space-y-4">
            <Field label={S.copy.sourceLabel} htmlFor={sourceSelectId}>
              <select
                value={selectedSource.study.id}
                onChange={(event) => {
                  const nextId = event.target.value;
                  setSourceStudyId(nextId);
                  const found = sourceStudies.find((item) => item.study.id === nextId);
                  if (found) setCopyName(S.copy.defaultCopyName(found.study.name));
                  setCopiedStudy(null);
                }}
              >
                {sourceStudies.map(({ study, project }) => (
                  <option key={study.id} value={study.id}>
                    {study.name} ({project.name})
                  </option>
                ))}
              </select>
            </Field>

            <Field label={S.copy.destinationLabel} htmlFor={destSelectId}>
              <select
                value={selectedDestination.id}
                onChange={(event) => {
                  setDestinationProjectId(event.target.value);
                  setCopiedStudy(null);
                }}
              >
                {writableProjects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </Field>

            <Field label={S.copy.nameLabel} htmlFor={copyNameId}>
              <input
                type="text"
                value={copyName}
                maxLength={200}
                autoComplete="off"
                onChange={(event) => {
                  setCopyName(event.target.value);
                  if (pageError) setPageError(null);
                  setCopiedStudy(null);
                }}
              />
            </Field>

            <Button
              type="submit"
              variant="primary"
              disabled={copyName.trim() === ''}
              pending={copying && S.copy.copying}
            >
              {S.copy.submit}
            </Button>
          </form>
        ) : null}

        {copiedStudy ? (
          <div className="max-w-measure space-y-2">
            <Outcome ref={copiedOutcomeRef}>
              {copiedStudy.message}
            </Outcome>
            <p>
              <TextLink href={`/studies/${encodeURIComponent(copiedStudy.studyId)}/protocol`}>
                {S.copy.openCopiedProtocol}
              </TextLink>
            </p>
          </div>
        ) : null}
      </Section>

      <Section
        id="installation-owners"
        title={S.owners.heading}
        intro={S.owners.intro}
        actions={
          !addOwnerOpen ? (
            <Button
              ref={addOwnerTriggerRef}
              type="button"
              variant="text"
              onClick={() => {
                setPageError(null);
                setOwnerOutcome(null);
                focusNext('owner-email');
                setAddOwnerOpen(true);
              }}
            >
              {S.owners.addHeading}
            </Button>
          ) : undefined
        }
      >
        <ul aria-label={S.owners.listLabel}>
          {owners.map((owner) => {
            const label = personLabel(owner);
            return (
              <li
                key={owner.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 py-3 sm:grid-cols-[minmax(0,19rem)_auto] sm:justify-start sm:gap-x-8"
              >
                <span className="min-w-0">
                  <span className="block truncate text-body font-bold text-ink-900">{label}</span>
                  {owner.name ? (
                    <span className="block truncate text-meta text-ink-500">{owner.email}</span>
                  ) : null}
                </span>
                {owners.length > 1 ? (
                  <span className="col-span-2 flex flex-wrap gap-x-3 sm:col-span-1 sm:-my-3 sm:justify-end sm:has-[[role=group]]:my-0 has-[[role=group]]:col-span-full has-[[role=group]]:col-start-1 has-[[role=group]]:row-start-auto has-[[role=group]]:justify-start">
                    <RowName.Provider value={label}>
                      <ConfirmInPlace
                        trigger={S.owners.removeTrigger}
                        triggerVariant="text"
                        question={S.owners.removeQuestion(label)}
                        confirm={S.owners.removeConfirm}
                        cancel={S.owners.removeCancel}
                        tone="destructive"
                        onConfirm={() => handleRemoveOwner(owner)}
                      >
                        {S.owners.removeConsequence}
                      </ConfirmInPlace>
                    </RowName.Provider>
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>

        {ownerOutcome ? (
          <Outcome ref={ownerOutcomeRef}>
            {ownerOutcome}
          </Outcome>
        ) : null}

        {addOwnerOpen ? (
          <form
            onSubmit={(event) => void handleAddOwner(event)}
            className="max-w-measure space-y-3 pt-2"
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !addingOwner) {
                event.stopPropagation();
                closeAddOwner();
              }
            }}
          >
            <Field label={S.owners.emailLabel} htmlFor={ownerEmailId}>
              <input
                ref={ownerEmailRef}
                type="email"
                value={ownerEmail}
                maxLength={320}
                autoComplete="off"
                onChange={(event) => {
                  setOwnerEmail(event.target.value);
                  if (pageError) setPageError(null);
                }}
              />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="primary" disabled={ownerEmail.trim() === ''} pending={addingOwner && S.owners.adding}>
                {S.owners.addSubmit}
              </Button>
              <Button type="button" disabled={addingOwner} onClick={closeAddOwner}>
                {S.owners.addCancel}
              </Button>
            </div>
          </form>
        ) : null}
      </Section>
      </div>
    </>
  );
}
