// Every word the People, Project, first-visit name and no-project screens show.
// English only; sentence case; roles named by what they do ("Owner", "Can edit", "Can read").

import { ROLE_WORDS } from '@/components/ui';
import type { ProjectRole } from '@/lib/people/types';

export const S = {
  projectFallbackHeading: 'Project',
  notLoaded: 'This project could not be loaded.',
  noProjectAtAddress: (email: string) =>
    `You’re signed in as ${email}, and no project at this address is open to that account.`,
  noMembership: (email: string) =>
    `You’re signed in as ${email}; ask the project owner to add that address.`,
  signOut: 'Sign out',
  useAnotherAccount: 'Use another account',
  tryAgain: 'Try again',
  check: 'Check',

  ownerFact: (owner: string) => `Owner: ${owner}`,
  noOwnerFact: 'No owner assigned',
  canReadProject: 'You can read this project',
  notMemberFact: 'You are not a member of this project',
  downloadProject: 'Download project',

  studies: {
    heading: 'Studies',
    empty: 'No study in this project yet.',
    newStudy: 'New study',
    newStudyIn: (project: string) => `New study in ${project}`,
    inProgress: (count: number) => `${count} in progress`,
    interviews: (count: number) =>
      count === 0 ? 'No interviews yet' : count === 1 ? '1 interview' : `${count} interviews`,
    moveTrigger: 'Move study',
    moveDestination: 'Move to project',
    moveConfirm: 'Move study',
    moveCancel: 'Keep here',
    moveQuestion: (study: string, destination: string) => `Move ${study} to ${destination}?`,
    moveConsequence: (destination: string) =>
      `The people in ${destination} will have access to its protocol, interviews and readings.`,
    moved: (study: string, destination: string) => `Moved ${study} to ${destination}.`,
  },

  people: {
    heading: 'People',
    listLabel: 'People in this project',
    changeRoleTo: (role: Exclude<ProjectRole, 'owner'>) => ROLE_WORDS[role],
    changeRoleAria: (role: Exclude<ProjectRole, 'owner'>) => `Change role to ${ROLE_WORDS[role]} for`,
    roleChanged: (person: string, role: Exclude<ProjectRole, 'owner'>) =>
      `${person} now has ${ROLE_WORDS[role].toLowerCase()} access.`,

    removeTrigger: 'Remove',
    removeQuestion: (person: string, project: string) => `Remove ${person} from ${project}?`,
    removeConsequence:
      'Their access ends on their next request. Versions, codes and memos they wrote keep their name.',
    removeConfirm: 'Remove access',
    removeCancel: 'Keep in project',
    removed: (person: string) => `${person}’s project access was removed.`,

    inviteHeading: 'Add a person',
    emailLabel: 'Email address',
    roleLegend: 'Access in this project',
    addSubmit: 'Add person',
    adding: 'Adding…',
    inviteSentCopy: (email: string, url: string) =>
      `Send ${email} this address: ${url}. They sign in with that email address.`,
    inviteAddressLabel: (email: string) => `Project address for ${email}`,
    copyAddress: 'Copy address',
    copied: 'Copied.',
    copyFailed: 'This browser would not copy. Select the address and copy it.',
    done: 'Done',
    alreadyMember: 'That email address is already in this project.',
  },

  handover: {
    heading: 'Hand over ownership',
    intro: 'Choose someone already in this project. You will keep edit access.',
    memberLabel: 'New owner',
    trigger: 'Make them owner',
    question: (person: string, project: string) => `Make ${person} the owner of ${project}?`,
    consequence: 'You will become a person who can edit. Only the new owner can hand it back.',
    confirm: 'Make owner',
    cancel: 'Stay owner',
    transferred: (person: string) => `${person} is now the owner. You can edit.`,
  },

  recovery: {
    heading: 'Assign a new owner',
    intro:
      'Use this when the project’s owner has left and cannot hand it over. You will not join the project or read its research.',
    emailLabel: 'New owner’s email address',
    trigger: 'Assign new owner',
    question: (email: string, project: string) => `Assign ${email} as the owner of ${project}?`,
    consequence:
      'The previous owner becomes someone who can edit, and the new address becomes the owner immediately.',
    confirm: 'Assign owner',
    cancel: 'Cancel',
    assigned: (person: string) => `${person} is now the owner of this project.`,
  },

  leave: {
    heading: 'Leave project',
    ownerMustHandOver: 'Hand over ownership to another person before leaving this project.',
    trigger: 'Leave this project',
    question: (project: string) => `Leave ${project}?`,
    consequence:
      'You won’t be able to open its studies unless the owner adds you again. Versions, codes and memos you wrote keep your name.',
    confirm: 'Leave project',
    cancel: 'Stay',
    left: (project: string) => `You’ve left ${project}.`,
    backToStudies: 'Back to Studies',
  },

  settings: {
    heading: 'Project settings',
    nameLabel: 'Project name',
    renameSubmit: 'Save name',
    renaming: 'Saving…',
    renamed: (name: string) => `Renamed project to ${name}.`,

    deleteNotEmpty: (count: number) =>
      count === 1
        ? 'To delete this project, delete or move its 1 study first.'
        : `To delete this project, delete or move its ${count} studies first.`,
    deleteTrigger: 'Delete empty project',
    deleteQuestion: (project: string) => `Delete ${project}?`,
    deleteConsequence: 'This project holds no studies. Its people list will be removed.',
    deleteConfirm: 'Delete project',
    deleteCancel: 'Keep project',
    deleted: (project: string) => `Deleted ${project}.`,
  },

  firstVisit: {
    heading: 'Choose how your name appears',
    intro: 'Teammates see your name on versions, codes and memos you write. You can change it later from your account menu.',
    nameLabel: 'Your name',
    save: 'Save name',
    saving: 'Saving…',
    skip: 'Skip for now',
    saved: (name: string) => `Saved your name as ${name}.`,
  },

  account: {
    menuLabel: 'Account',
    signedInAs: (email: string) => `Signed in as ${email}`,
    nameLabel: 'Your name',
    saveName: 'Save name',
    savingName: 'Saving…',
    close: 'Close',
    savedName: (name: string) => `Saved your name as ${name}.`,
  },

  createProject: {
    heading: 'Create a project',
    none: 'No project on this installation yet. Create the first one to start a study.',
    nameLabel: 'Project name',
    submit: 'Create project',
    creating: 'Creating…',
    created: (name: string) => `Created the project ${name}.`,
  },

  errors: {
    invalidEmail: 'Enter a valid email address, such as colleague@university.edu.',
    invalidName: 'Enter a name between 1 and 200 characters.',
    invalidProjectName: 'Enter a project name between 1 and 200 characters.',
    forbidden: 'Your account does not have permission for that change.',
    notFound: 'This project is no longer open to your account.',
    notMember: 'That person is no longer in this project.',
    isOwner: 'The project’s owner cannot be removed or leave before handing over ownership.',
    notEmpty: (count: number) =>
      count === 1
        ? 'This project now holds 1 study. Delete or move it first.'
        : `This project now holds ${count} studies. Delete or move them first.`,
    held: 'This installation is not accepting changes at the moment. Try again shortly.',
    unavailable: 'That didn’t go through. Nothing was changed.',
    ambiguous: 'We couldn’t confirm whether that change was saved. Check the page before trying again.',
  },
} as const;
