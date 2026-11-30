// Every word the Studies list shows a researcher. English only.

import { S as SHELL } from '@/components/shell/strings';

const count = (number: number, one: string, many: string) => `${number} ${number === 1 ? one : many}`;

export const S = {
  heading: SHELL.studies,
  notLoaded: 'Your studies could not be loaded.',
  tryAgain: SHELL.tryAgain,

  inProgress: (number: number) => `${number} in progress`,
  interviews: (number: number) => (number === 0 ? 'No interviews yet' : count(number, 'interview', 'interviews')),

  people: 'People',
  peopleIn: (project: string) => `People in ${project}`,
  newStudy: SHELL.newStudy,
  newStudyIn: (project: string) => `New study in ${project}`,
  owner: (name: string) => `Owner: ${name}`,
  noOwner: 'This project has no owner',
  canRead: 'You can read this project',
  notMember: 'You are not a member of this project',
  noStudy: 'No study in this project yet.',
  projectNotLoaded: 'This project’s studies could not be loaded.',
  projectGone: 'This project is no longer open to you.',

  create: {
    none: 'No project yet. A project holds studies and the people who work on them.',
    open: 'Create project',
    name: 'Project name',
    submit: 'Create project',
    creating: 'Creating…',
    cancel: 'Cancel',
    created: (name: string) => `Created the project ${name}.`,
    forbidden: 'Only an installation owner can create a project.',
    invalid: 'The installation did not take that name. The project was not created.',
    held: 'The installation is not taking changes at the moment. The project was not created.',
    unavailable: 'That didn’t go through. The project was not created.',
    ambiguous: 'We couldn’t confirm whether the project was created.',
    check: 'Check',
  },
} as const;
