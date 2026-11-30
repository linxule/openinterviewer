// What the researcher's shell needs from the installation, in the browser. The
// replies are the object's own (src/lib/storage/methods.ts) as a browser sees
// them: the Worker supplies the actor, and a sign-in that has ended is one more
// reply, which only a browser can get.

import type { MethodReply } from '@/lib/storage/methods';

/** The sign-in ended before the request reached the installation. */
export type SignedOut = { status: 'signed-out' };

/**
 * Who is signed in. For an address the installation does not know, the reply
 * carries the address the sign-in vouched for, so the page can say which
 * address a project owner should add.
 */
export type MeReply =
  | Exclude<MethodReply<'whoAmI'>, { status: 'unknown' }>
  | { status: 'unknown'; email: string }
  | SignedOut;

/** A study as `readStudy` found it: the study, its current version and the people that version names. */
export type FoundStudy = Extract<MethodReply<'readStudy'>, { status: 'found' }>;

export interface ShellPort {
  whoAmI(): Promise<MeReply>;
  listProjects(): Promise<MethodReply<'listProjects'> | SignedOut>;
  readStudy(input: { studyId: string }): Promise<MethodReply<'readStudy'> | SignedOut>;
}
