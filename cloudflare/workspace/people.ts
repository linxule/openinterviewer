// People, membership and installation owners. Every method's step runs inside
// the transaction that authorized it (access.ts). Until this module is built,
// each one replies `unavailable`.

import { notBuilt, type OpenStep, type ResearcherStep } from './access';

export const whoAmI: ResearcherStep<'whoAmI'> = notBuilt;
export const setName: ResearcherStep<'setName'> = notBuilt;
export const addMember: ResearcherStep<'addMember'> = notBuilt;
export const setRole: ResearcherStep<'setRole'> = notBuilt;
export const removeMember: ResearcherStep<'removeMember'> = notBuilt;
export const transferOwnership: ResearcherStep<'transferOwnership'> = notBuilt;
export const leaveProject: ResearcherStep<'leaveProject'> = notBuilt;
export const assignOwner: ResearcherStep<'assignOwner'> = notBuilt;
export const setInstallationOwner: ResearcherStep<'setInstallationOwner'> = notBuilt;
export const listMembers: ResearcherStep<'listMembers'> = notBuilt;
/** Operator only, and only while no installation owner exists. */
export const bootstrapOwner: OpenStep<'bootstrapOwner'> = notBuilt;
