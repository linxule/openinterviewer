'use client';

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { exportUrlFor } from '@/components/files/port';
import { useMe } from '@/components/shell/me';
import { Blocked, Loading, blockingMe } from '@/components/shell/notices';
import { S as ShellStrings } from '@/components/shell/strings';
import { useTitle } from '@/components/shell/title';
import {
  Button,
  Choice,
  ConfirmInPlace,
  Empty,
  Facts,
  Field,
  LinkMade,
  Notice,
  Outcome,
  PageHeading,
  PersonLine,
  QUIET_LINK,
  ROLE_WORDS,
  Section,
  Shelf,
  STUDY_STATE_WORDS,
  StudyRow,
  TextLink,
  placeTitle,
  useFocusNext,
  useRowName,
} from '@/components/ui';
import type { Person, ProjectRole } from '@/lib/people/types';
import type { ProjectView, StudySummary } from '@/lib/storage/methods';
import type { PeoplePort } from './port';
import { S } from './strings';

type MemberEntry = { person: Person; role: ProjectRole };

type LoadedProject =
  | { status: 'loading' }
  | { status: 'not-available' }
  | { status: 'not-loaded' }
  | { status: 'not-open' }
  | {
      status: 'loaded';
      viewer: Person;
      project: ProjectView;
      allProjects: ProjectView[];
      studies: StudySummary[];
      members: MemberEntry[];
    };

type PageError = { words: string; ambiguous?: boolean };

const ROLE_OPTIONS: readonly { value: Exclude<ProjectRole, 'owner'>; label: string }[] = [
  { value: 'write', label: ROLE_WORDS.write },
  { value: 'read', label: ROLE_WORDS.read },
];

function personLabel(person: Person): string {
  return person.name ?? person.email;
}

function projectAddress(projectId: string, baseOrigin?: string): string {
  const origin =
    baseOrigin
    ?? (typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://study.example.edu');
  return `${origin.replace(/\/$/, '')}/projects/${encodeURIComponent(projectId)}`;
}

function mapCommonError(
  status: string,
  invalidMessage: string,
): PageError {
  switch (status) {
    case 'invalid':
      return { words: invalidMessage };
    case 'forbidden':
      return { words: S.errors.forbidden };
    case 'not-found':
      return { words: S.errors.notFound };
    case 'not-member':
      return { words: S.errors.notMember };
    case 'is-owner':
      return { words: S.errors.isOwner };
    case 'held':
      return { words: S.errors.held };
    case 'ambiguous':
      return { words: S.errors.ambiguous, ambiguous: true };
    default:
      return { words: S.errors.unavailable };
  }
}

function MemberRowControls({
  member,
  projectName,
  busy,
  onChangeRole,
  onRemove,
}: {
  member: MemberEntry & { role: Exclude<ProjectRole, 'owner'> };
  projectName: string;
  busy: boolean;
  onChangeRole: (nextRole: Exclude<ProjectRole, 'owner'>) => Promise<void>;
  onRemove: () => Promise<void>;
}) {
  const withRow = useRowName();
  const nextRole: Exclude<ProjectRole, 'owner'> = member.role === 'write' ? 'read' : 'write';
  const label = personLabel(member.person);

  return (
    <>
      <Button
        type="button"
        variant="text"
        pending={busy}
        aria-label={withRow(S.people.changeRoleAria(nextRole))}
        onClick={() => void onChangeRole(nextRole)}
      >
        {S.people.changeRoleTo(nextRole)}
      </Button>
      <ConfirmInPlace
        trigger={S.people.removeTrigger}
        triggerVariant="text"
        question={S.people.removeQuestion(label, projectName)}
        confirm={S.people.removeConfirm}
        cancel={S.people.removeCancel}
        tone="destructive"
        onConfirm={onRemove}
      >
        {S.people.removeConsequence}
      </ConfirmInPlace>
    </>
  );
}

export interface ProjectPageProps {
  projectId: string;
  port: PeoplePort;
  /** Optional canonical origin override for deterministic invitation URLs in tests and dev fixtures. */
  origin?: string;
}

export function ProjectPage({ projectId, port, origin }: ProjectPageProps) {
  const { me, reload: reloadMe, signedOut } = useMe();
  const [state, setState] = useState<LoadedProject>({ status: 'loading' });
  const [terminal, setTerminal] = useState<string | null>(null);
  const [pageError, setPageError] = useState<PageError | null>(null);

  const [peopleOutcome, setPeopleOutcome] = useState<string | null>(null);
  const [invited, setInvited] = useState<{ email: string; url: string } | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [handoverOutcome, setHandoverOutcome] = useState<string | null>(null);
  const [recoveryOutcome, setRecoveryOutcome] = useState<string | null>(null);
  const [settingsOutcome, setSettingsOutcome] = useState<string | null>(null);
  const [studiesOutcome, setStudiesOutcome] = useState<string | null>(null);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<Exclude<ProjectRole, 'owner'>>('write');
  const [inviting, setInviting] = useState(false);

  const [selectedSuccessorId, setSelectedSuccessorId] = useState('');
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [renameDraft, setRenameDraft] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [movingStudy, setMovingStudy] = useState(false);
  const [rowBusy, setRowBusy] = useState(false);
  const [studyToMoveId, setStudyToMoveId] = useState('');
  const [moveDestinationId, setMoveDestinationId] = useState('');

  const inviteEmailId = useId();
  const successorFieldId = useId();
  const recoveryFieldId = useId();
  const renameFieldId = useId();

  const terminalRef = useRef<HTMLParagraphElement>(null);
  const peopleOutcomeRef = useRef<HTMLParagraphElement>(null);
  const inviteTriggerRef = useRef<HTMLButtonElement>(null);
  const inviteInputRef = useRef<HTMLInputElement>(null);
  const handoverOutcomeRef = useRef<HTMLParagraphElement>(null);
  const recoveryOutcomeRef = useRef<HTMLParagraphElement>(null);
  const settingsOutcomeRef = useRef<HTMLParagraphElement>(null);
  const studiesOutcomeRef = useRef<HTMLParagraphElement>(null);
  const errorNoticeRef = useRef<HTMLDivElement>(null);

  type FocusTarget =
    | 'terminal'
    | 'people-outcome'
    | 'invite-trigger'
    | 'invite-input'
    | 'handover-outcome'
    | 'recovery-outcome'
    | 'settings-outcome'
    | 'studies-outcome'
    | 'error';

  const focusNext = useFocusNext((to: FocusTarget) => {
    switch (to) {
      case 'terminal':
        return terminalRef.current;
      case 'people-outcome':
        return peopleOutcomeRef.current;
      case 'invite-trigger':
        return inviteTriggerRef.current;
      case 'invite-input':
        return inviteInputRef.current;
      case 'handover-outcome':
        return handoverOutcomeRef.current;
      case 'recovery-outcome':
        return recoveryOutcomeRef.current;
      case 'settings-outcome':
        return settingsOutcomeRef.current;
      case 'studies-outcome':
        return studiesOutcomeRef.current;
      case 'error':
        return errorNoticeRef.current;
    }
  });

  const showError = (err: PageError) => {
    focusNext('error');
    setPageError(err);
  };

  const load = useCallback(async (viewer: Person) => {
    setPageError(null);
    const listed = await port.listProjects();
    if (listed.status === 'signed-out') {
      signedOut();
      return;
    }
    if (listed.status === 'held') {
      setState({ status: 'not-available' });
      return;
    }
    if (listed.status !== 'projects') {
      setState({ status: 'not-loaded' });
      return;
    }

    const project = listed.projects.find((candidate) => candidate.id === projectId);
    if (!project) {
      setState({ status: 'not-open' });
      return;
    }

    // Installation owner who is not a member of this project sees project name, owner, and recovery only.
    if (project.role === null) {
      setRenameDraft(project.name);
      setState({
        status: 'loaded',
        viewer,
        project,
        allProjects: listed.projects,
        studies: [],
        members: [],
      });
      return;
    }

    const [studiesReply, membersReply] = await Promise.all([
      port.listStudies({ projectId: project.id }),
      port.listMembers({ projectId: project.id }),
    ]);

    if (studiesReply.status === 'signed-out' || membersReply.status === 'signed-out') {
      signedOut();
      return;
    }
    if (
      studiesReply.status === 'not-found'
      || studiesReply.status === 'forbidden'
      || membersReply.status === 'not-found'
      || membersReply.status === 'forbidden'
    ) {
      setState({ status: 'not-open' });
      return;
    }
    if (studiesReply.status === 'held' || membersReply.status === 'held') {
      setState({ status: 'not-available' });
      return;
    }
    if (studiesReply.status !== 'studies' || membersReply.status !== 'members') {
      setState({ status: 'not-loaded' });
      return;
    }

    setRenameDraft(project.name);
    const nonOwners = membersReply.members.filter((entry) => entry.role !== 'owner');
    setSelectedSuccessorId((prev) =>
      nonOwners.some((entry) => entry.person.id === prev) ? prev : (nonOwners[0]?.person.id ?? ''),
    );
    setState({
      status: 'loaded',
      viewer,
      project,
      allProjects: listed.projects,
      studies: studiesReply.studies,
      members: membersReply.members,
    });
  }, [port, projectId, signedOut]);

  useEffect(() => {
    if (me.status === 'person') {
      void load(me.person);
    }
  }, [me, load]);

  const activePerson =
    me.status === 'person'
      ? me.person
      : me.status === 'loading' && state.status === 'loaded'
        ? state.viewer
        : null;

  const headingTitle =
    activePerson !== null && state.status === 'loaded' && terminal === null
      ? state.project.name
      : S.projectFallbackHeading;
  useTitle(placeTitle(headingTitle, ShellStrings.product));

  if (me.status === 'loading' && activePerson === null) {
    return (
      <>
        <PageHeading title={S.projectFallbackHeading} />
        <Loading className="mt-7" />
      </>
    );
  }

  if (activePerson === null && me.status !== 'loading' && me.status !== 'person') {
    const why =
      me.status === 'unknown'
        ? ({ status: 'not-open', words: S.noProjectAtAddress(me.email) } as const)
        : blockingMe(me, reloadMe, S.notLoaded);
    return (
      <>
        <PageHeading title={S.projectFallbackHeading} />
        <Blocked why={why} />
      </>
    );
  }

  const person = activePerson!;

  if (terminal) {
    return (
      <>
        <PageHeading title={S.projectFallbackHeading} />
        <div className="mt-7 max-w-measure space-y-3 font-sans">
          <Outcome ref={terminalRef}>
            {terminal}
          </Outcome>
          <p>
            <TextLink href="/studies">{S.leave.backToStudies}</TextLink>
          </p>
        </div>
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
        <PageHeading title={S.projectFallbackHeading} />
        <Loading className="mt-7" />
      </>
    );
  }
  if (state.status === 'not-available') {
    return (
      <>
        <PageHeading title={S.projectFallbackHeading} />
        <Blocked why={{ status: 'not-available', onRetry: retry }} />
      </>
    );
  }
  if (state.status === 'not-loaded') {
    return (
      <>
        <PageHeading title={S.projectFallbackHeading} />
        <Blocked why={{ status: 'not-loaded', words: S.notLoaded, onRetry: retry }} />
      </>
    );
  }
  if (state.status === 'not-open') {
    return (
      <>
        <PageHeading title={S.projectFallbackHeading} />
        <Blocked why={{ status: 'not-open', words: S.noProjectAtAddress(person.email) }} />
      </>
    );
  }

  const { project, allProjects, studies, members } = state;
  const role = project.role;
  const isOwner = role === 'owner';
  const canEdit = role === 'owner' || role === 'write';
  const isMember = role !== null;
  const showRecovery = person.installationOwner && role !== 'owner';

  const writableDestinations = allProjects.filter(
    (candidate) =>
      candidate.id !== project.id
      && (candidate.role === 'owner' || candidate.role === 'write'),
  );

  const nonOwnerMembers = members.filter(
    (entry): entry is MemberEntry & { role: Exclude<ProjectRole, 'owner'> } => entry.role !== 'owner',
  );
  const chosenSuccessor = nonOwnerMembers.find((entry) => entry.person.id === selectedSuccessorId) ?? nonOwnerMembers[0];

  const headerFacts = [
    role === 'owner'
      ? null
      : project.owner
        ? S.ownerFact(personLabel(project.owner))
        : S.noOwnerFact,
    role === 'read' ? S.canReadProject : null,
    role === null ? S.notMemberFact : null,
  ];

  const closeInvite = () => {
    focusNext('invite-trigger');
    setInviteOpen(false);
    setInviteEmail('');
    setInviteRole('write');
    setPageError(null);
  };

  const handleInvite = async (event: FormEvent) => {
    event.preventDefault();
    const wantedEmail = inviteEmail.trim().toLowerCase();
    if (!wantedEmail || inviting) return;
    setInviting(true);
    setPageError(null);
    setPeopleOutcome(null);
    const reply = await port.addMember({
      projectId: project.id,
      email: wantedEmail,
      role: inviteRole,
    });
    setInviting(false);

    if (reply.status === 'signed-out') {
      signedOut();
      return;
    }
    if (reply.status === 'already-member') {
      showError({ words: S.people.alreadyMember });
      return;
    }
    if (reply.status !== 'added') {
      showError(mapCommonError(reply.status, S.errors.invalidEmail));
      return;
    }

    const nextMembers = [...members, { person: reply.person, role: inviteRole }];
    setState({ ...state, members: nextMembers });
    if (!selectedSuccessorId) setSelectedSuccessorId(reply.person.id);
    setInviteEmail('');
    setInviteRole('write');
    setInviteOpen(false);
    setInvited({
      email: reply.person.email,
      url: projectAddress(project.id, origin),
    });
  };

  const handleChangeRole = async (member: MemberEntry, nextRole: Exclude<ProjectRole, 'owner'>) => {
    if (rowBusy) return;
    setRowBusy(true);
    setPageError(null);
    setInvited(null);
    const reply = await port.setRole({
      projectId: project.id,
      personId: member.person.id,
      role: nextRole,
    });
    setRowBusy(false);

    if (reply.status === 'signed-out') {
      signedOut();
      return;
    }
    if (reply.status !== 'saved') {
      showError(mapCommonError(reply.status, S.errors.forbidden));
      return;
    }

    const nextMembers = members.map((entry) =>
      entry.person.id === member.person.id ? { ...entry, role: nextRole } : entry,
    );
    focusNext('people-outcome');
    setPeopleOutcome(S.people.roleChanged(personLabel(member.person), nextRole));
    setState({ ...state, members: nextMembers });
  };

  const handleRemoveMember = async (member: MemberEntry) => {
    setPageError(null);
    setInvited(null);
    const reply = await port.removeMember({
      projectId: project.id,
      personId: member.person.id,
    });
    if (reply.status === 'signed-out') {
      signedOut();
      return;
    }
    if (reply.status !== 'removed') {
      showError(mapCommonError(reply.status, S.errors.forbidden));
      return;
    }

    const nextMembers = members.filter((entry) => entry.person.id !== member.person.id);
    const remainingCandidates = nextMembers.filter((entry) => entry.role !== 'owner');
    if (selectedSuccessorId === member.person.id) {
      setSelectedSuccessorId(remainingCandidates[0]?.person.id ?? '');
    }
    focusNext('people-outcome');
    setPeopleOutcome(S.people.removed(personLabel(member.person)));
    setState({ ...state, members: nextMembers });
  };

  const handleTransferOwnership = async () => {
    if (!chosenSuccessor) return;
    setPageError(null);
    const reply = await port.transferOwnership({
      projectId: project.id,
      personId: chosenSuccessor.person.id,
    });
    if (reply.status === 'signed-out') {
      signedOut();
      return;
    }
    if (reply.status !== 'transferred') {
      showError(mapCommonError(reply.status, S.errors.forbidden));
      return;
    }

    const nextMembers: MemberEntry[] = members.map((entry) => {
      if (entry.person.id === chosenSuccessor.person.id) return { ...entry, role: 'owner' };
      if (entry.role === 'owner') return { ...entry, role: 'write' };
      return entry;
    });
    const nextProject: ProjectView = {
      ...project,
      owner: chosenSuccessor.person,
      role: 'write',
    };
    focusNext('handover-outcome');
    setHandoverOutcome(S.handover.transferred(personLabel(chosenSuccessor.person)));
    setState({ ...state, project: nextProject, members: nextMembers });
    reloadMe();
  };

  const handleAssignOwner = async () => {
    const wantedEmail = recoveryEmail.trim().toLowerCase();
    if (!wantedEmail) return;
    setPageError(null);
    const reply = await port.assignOwner({
      projectId: project.id,
      email: wantedEmail,
    });
    if (reply.status === 'signed-out') {
      signedOut();
      return;
    }
    if (reply.status !== 'assigned') {
      showError(mapCommonError(reply.status, S.errors.invalidEmail));
      return;
    }

    setRecoveryEmail('');
    const outcomeWords = S.recovery.assigned(personLabel(reply.person));
    if (reply.person.id === person.id || reply.person.email === person.email) {
      reloadMe();
      await load(person);
      focusNext('recovery-outcome');
      setRecoveryOutcome(outcomeWords);
      return;
    }
    focusNext('recovery-outcome');
    setRecoveryOutcome(outcomeWords);
    const nextMembers: MemberEntry[] =
      members.length === 0
        ? []
        : [
            ...members
              .filter((entry) => entry.person.id !== reply.person.id)
              .map((entry): MemberEntry => (entry.role === 'owner' ? { ...entry, role: 'write' } : entry)),
            { person: reply.person, role: 'owner' },
          ];
    setState({
      ...state,
      project: { ...project, owner: reply.person },
      members: nextMembers,
    });
  };

  const handleLeaveProject = async () => {
    setPageError(null);
    const reply = await port.leaveProject({ projectId: project.id });
    if (reply.status === 'signed-out') {
      signedOut();
      return;
    }
    if (reply.status !== 'left') {
      showError(mapCommonError(reply.status, S.errors.isOwner));
      return;
    }
    focusNext('terminal');
    setTerminal(S.leave.left(project.name));
    reloadMe();
  };

  const handleRename = async (event: FormEvent) => {
    event.preventDefault();
    const wanted = renameDraft.trim();
    if (!wanted || wanted === project.name || renaming) return;
    setRenaming(true);
    setPageError(null);
    setSettingsOutcome(null);
    const reply = await port.renameProject({ projectId: project.id, name: wanted });
    setRenaming(false);

    if (reply.status === 'signed-out') {
      signedOut();
      return;
    }
    if (reply.status !== 'renamed') {
      showError(mapCommonError(reply.status, S.errors.invalidProjectName));
      return;
    }

    focusNext('settings-outcome');
    setSettingsOutcome(S.settings.renamed(reply.project.name));
    setState({ ...state, project: reply.project });
  };

  const handleDeleteProject = async () => {
    setPageError(null);
    const reply = await port.deleteProject({ projectId: project.id });
    if (reply.status === 'signed-out') {
      signedOut();
      return;
    }
    if (reply.status === 'not-empty') {
      showError({ words: S.errors.notEmpty(reply.studies) });
      return;
    }
    if (reply.status !== 'deleted') {
      showError(mapCommonError(reply.status, S.errors.forbidden));
      return;
    }
    focusNext('terminal');
    setTerminal(S.settings.deleted(project.name));
    reloadMe();
  };

  const handleMoveStudy = async (study: StudySummary, destinationId: string) => {
    if (movingStudy) return;
    const destination = writableDestinations.find((candidate) => candidate.id === destinationId);
    if (!destination) return;
    setMovingStudy(true);
    setPageError(null);
    try {
      const reply = await port.moveStudy({ studyId: study.id, projectId: destination.id });
      if (reply.status === 'signed-out') {
        signedOut();
        return;
      }
      if (reply.status !== 'moved') {
        showError(mapCommonError(reply.status, S.errors.forbidden));
        return;
      }
      setSettingsOpen(true);
      focusNext('studies-outcome');
      setStudiesOutcome(S.studies.moved(study.name, destination.name));
      setState((prev) =>
        prev.status === 'loaded'
          ? { ...prev, studies: prev.studies.filter((candidate) => candidate.id !== study.id) }
          : prev,
      );
    } finally {
      setMovingStudy(false);
    }
  };

  const settingsSummary = [
    S.settings.summaryRename,
    studies.length > 0 && writableDestinations.length > 0 ? S.settings.summaryMove : null,
    nonOwnerMembers.length > 0 ? S.settings.summaryHandover : null,
    studies.length === 0 ? S.settings.summaryDelete : null,
  ]
    .filter((item) => item !== null)
    .join(' · ');

  const newStudyAction = canEdit ? (
    <TextLink
      href={`/studies/new?project=${encodeURIComponent(project.id)}`}
      aria-label={S.studies.newStudyIn(project.name)}
    >
      {S.studies.newStudy}
    </TextLink>
  ) : undefined;

  return (
    <>
      <PageHeading
        title={project.name}
        actions={
          isMember ? (
            <a
              href={exportUrlFor({ scope: 'project', projectId: project.id, format: 'zip' })}
              className={QUIET_LINK}
            >
              {S.downloadProject}
            </a>
          ) : undefined
        }
      />
      {headerFacts.some((fact) => fact !== null) ? (
        <p className="mt-2 font-sans">
          <Facts items={headerFacts} />
        </p>
      ) : null}

      <div className="mt-8 space-y-8 font-sans">

      {pageError ? (
        <div ref={errorNoticeRef} tabIndex={-1}>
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

      {isMember ? (
        <Section
          id="studies"
          title={S.studies.heading}
          actions={studies.length > 0 ? newStudyAction : undefined}
        >
          {studies.length > 0 ? (
            <Shelf label={S.studies.heading}>
              {studies.map((study) => (
                <StudyRow
                  key={study.id}
                  href={`/studies/${study.id}`}
                  name={study.name}
                  ground={study.ground}
                  facts={[
                    STUDY_STATE_WORDS[study.collecting],
                    ...(study.inProgress > 0 ? [S.studies.inProgress(study.inProgress)] : []),
                    S.studies.interviews(study.interviews),
                  ]}
                />
              ))}
            </Shelf>
          ) : (
            <Empty action={newStudyAction}>{S.studies.empty}</Empty>
          )}
        </Section>
      ) : null}

      {isMember ? (
        <Section
          id="people"
          title={S.people.heading}
          actions={
            isOwner && !inviteOpen ? (
              <Button
                ref={inviteTriggerRef}
                type="button"
                variant="text"
                onClick={() => {
                  setInvited(null);
                  setPageError(null);
                  focusNext('invite-input');
                  setInviteOpen(true);
                }}
              >
                {S.people.inviteHeading}
              </Button>
            ) : undefined
          }
        >
          <ul aria-label={S.people.listLabel}>
            {members.map((member) => (
              <PersonLine
                key={member.person.id}
                name={member.person.name}
                email={member.person.email}
                role={member.role}
                controls={
                  isOwner && member.role !== 'owner' ? (
                    <MemberRowControls
                      member={member as MemberEntry & { role: Exclude<ProjectRole, 'owner'> }}
                      projectName={project.name}
                      busy={rowBusy}
                      onChangeRole={(nextRole) => handleChangeRole(member, nextRole)}
                      onRemove={() => handleRemoveMember(member)}
                    />
                  ) : undefined
                }
              />
            ))}
          </ul>

          {peopleOutcome ? (
            <Outcome ref={peopleOutcomeRef}>
              {peopleOutcome}
            </Outcome>
          ) : null}

          {isOwner && inviteOpen ? (
            <form
              onSubmit={(event) => void handleInvite(event)}
              className="max-w-measure space-y-4 pt-2"
              onKeyDown={(event) => {
                if (event.key === 'Escape' && !inviting) {
                  event.stopPropagation();
                  closeInvite();
                }
              }}
            >
              <Field label={S.people.emailLabel} htmlFor={inviteEmailId}>
                <input
                  ref={inviteInputRef}
                  type="email"
                  value={inviteEmail}
                  maxLength={320}
                  autoComplete="off"
                  onChange={(event) => {
                    setInviteEmail(event.target.value);
                    if (pageError) setPageError(null);
                  }}
                />
              </Field>
              <Choice
                legend={S.people.roleLegend}
                value={inviteRole}
                options={ROLE_OPTIONS}
                onChange={setInviteRole}
              />
              <div className="flex flex-wrap gap-2">
                <Button type="submit" variant="primary" disabled={inviteEmail.trim() === ''} pending={inviting && S.people.adding}>
                  {S.people.addSubmit}
                </Button>
                <Button type="button" disabled={inviting} onClick={closeInvite}>
                  {S.people.cancel}
                </Button>
              </div>
            </form>
          ) : null}

          {isOwner && invited ? (
            <div className="mt-4">
              <LinkMade
                key={invited.email}
                name={invited.email}
                url={invited.url}
                prompt={S.people.inviteSentCopy(invited.email)}
                copyLabel={S.people.copyAddress}
                onDismiss={() => {
                  focusNext('invite-trigger');
                  setInvited(null);
                }}
              />
            </div>
          ) : null}

          {handoverOutcome ? (
            <Outcome ref={handoverOutcomeRef} className="pt-2">
              {handoverOutcome}
            </Outcome>
          ) : null}

          {!isOwner ? (
            <div className="pt-4">
              <ConfirmInPlace
                trigger={S.leave.trigger}
                question={S.leave.question(project.name)}
                confirm={S.leave.confirm}
                cancel={S.leave.cancel}
                tone="destructive"
                onConfirm={handleLeaveProject}
              >
                {S.leave.consequence}
              </ConfirmInPlace>
            </div>
          ) : null}
        </Section>
      ) : null}

      {showRecovery ? (
        <Section id="recovery" title={S.recovery.heading} intro={S.recovery.intro}>
          <div className="max-w-measure space-y-3">
            <Field label={S.recovery.emailLabel} htmlFor={recoveryFieldId}>
              <input
                type="email"
                value={recoveryEmail}
                maxLength={320}
                autoComplete="off"
                onChange={(event) => {
                  setRecoveryEmail(event.target.value);
                  if (pageError) setPageError(null);
                  setRecoveryOutcome(null);
                }}
              />
            </Field>
            {recoveryEmail.trim() !== '' ? (
              <ConfirmInPlace
                trigger={S.recovery.trigger}
                question={S.recovery.question(recoveryEmail.trim().toLowerCase(), project.name)}
                confirm={S.recovery.confirm}
                cancel={S.recovery.cancel}
                tone="primary"
                onConfirm={handleAssignOwner}
              >
                {S.recovery.consequence}
              </ConfirmInPlace>
            ) : null}
          </div>
        </Section>
      ) : null}

      {recoveryOutcome ? (
        <Outcome ref={recoveryOutcomeRef} className="max-w-measure">
          {recoveryOutcome}
        </Outcome>
      ) : null}

      {isOwner ? (
        <Section
          id="settings"
          title={S.settings.heading}
          fold={{
            open: settingsOpen,
            onToggle: () => setSettingsOpen((prev) => !prev),
            summary: settingsSummary,
          }}
        >
          <form onSubmit={(event) => void handleRename(event)} className="max-w-measure space-y-3">
            <Field label={S.settings.nameLabel} htmlFor={renameFieldId}>
              <input
                type="text"
                value={renameDraft}
                maxLength={200}
                autoComplete="off"
                onChange={(event) => {
                  setRenameDraft(event.target.value);
                  if (pageError) setPageError(null);
                  setSettingsOutcome(null);
                }}
              />
            </Field>
            <Button
              type="submit"
              variant="quiet"
              disabled={renameDraft.trim() === '' || renameDraft.trim() === project.name}
              pending={renaming && S.settings.renaming}
            >
              {S.settings.renameSubmit}
            </Button>
          </form>

          {settingsOutcome ? (
            <Outcome ref={settingsOutcomeRef}>
              {settingsOutcome}
            </Outcome>
          ) : null}

          {studies.length > 0 && writableDestinations.length > 0 ? (() => {
            const selectedStudy = studies.find((candidate) => candidate.id === studyToMoveId) ?? studies[0];
            const selectedDestination =
              writableDestinations.find((candidate) => candidate.id === moveDestinationId)
              ?? writableDestinations[0];
            if (!selectedStudy || !selectedDestination) return null;
            return (
              <div className="max-w-measure space-y-3 pt-4">
                <h3 className="text-body font-bold text-ink-900">{S.studies.moveHeading}</h3>
                <div className="flex flex-wrap items-end gap-3">
                  {studies.length > 1 ? (
                    <Field label="Study">
                      <select
                        value={selectedStudy.id}
                        disabled={movingStudy}
                        onChange={(event) => setStudyToMoveId(event.target.value)}
                      >
                        {studies.map((candidate) => (
                          <option key={candidate.id} value={candidate.id}>
                            {candidate.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                  ) : null}
                  {writableDestinations.length > 1 ? (
                    <Field label={S.studies.moveDestination}>
                      <select
                        value={selectedDestination.id}
                        disabled={movingStudy}
                        onChange={(event) => setMoveDestinationId(event.target.value)}
                      >
                        {writableDestinations.map((dest) => (
                          <option key={dest.id} value={dest.id}>
                            {dest.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                  ) : null}
                  <ConfirmInPlace
                    trigger={S.studies.moveTrigger}
                    question={S.studies.moveQuestion(selectedStudy.name, selectedDestination.name)}
                    confirm={S.studies.moveConfirm}
                    cancel={S.studies.moveCancel}
                    tone="primary"
                    onConfirm={() => handleMoveStudy(selectedStudy, selectedDestination.id)}
                  >
                    {S.studies.moveConsequence(selectedDestination.name)}
                  </ConfirmInPlace>
                </div>
              </div>
            );
          })() : null}

          {studiesOutcome ? (
            <Outcome ref={studiesOutcomeRef}>
              {studiesOutcome}
            </Outcome>
          ) : null}

          {nonOwnerMembers.length > 0 && chosenSuccessor ? (
            <div className="max-w-measure space-y-3 pt-4">
              <h3 className="text-body font-bold text-ink-900">{S.handover.heading}</h3>
              <p className="text-body text-ink-700">{S.handover.intro}</p>
              <Field label={S.handover.memberLabel} htmlFor={successorFieldId}>
                <select
                  value={chosenSuccessor.person.id}
                  onChange={(event) => setSelectedSuccessorId(event.target.value)}
                >
                  {nonOwnerMembers.map((entry) => (
                    <option key={entry.person.id} value={entry.person.id}>
                      {personLabel(entry.person)} ({entry.person.email})
                    </option>
                  ))}
                </select>
              </Field>
              <ConfirmInPlace
                trigger={S.handover.trigger}
                question={S.handover.question(personLabel(chosenSuccessor.person), project.name)}
                confirm={S.handover.confirm}
                cancel={S.handover.cancel}
                tone="primary"
                onConfirm={handleTransferOwnership}
              >
                {S.handover.consequence}
              </ConfirmInPlace>
            </div>
          ) : null}

          {studies.length === 0 ? (
            <div className="pt-4">
              <ConfirmInPlace
                trigger={S.settings.deleteTrigger}
                question={S.settings.deleteQuestion(project.name)}
                confirm={S.settings.deleteConfirm}
                cancel={S.settings.deleteCancel}
                tone="destructive"
                onConfirm={handleDeleteProject}
              >
                {S.settings.deleteConsequence}
              </ConfirmInPlace>
            </div>
          ) : null}
        </Section>
      ) : null}
      </div>
    </>
  );
}
