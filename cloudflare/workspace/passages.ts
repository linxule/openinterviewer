// A person's passages: marked on any kept interview, read or not. Until this
// module is built, `addPassage` replies `unavailable`.

import { notBuilt, type ResearcherStep } from './access';

export const addPassage: ResearcherStep<'addPassage'> = notBuilt;
