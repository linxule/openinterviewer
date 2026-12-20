// What the Studies list needs from the installation, in the browser: the
// object's own replies (src/lib/storage/methods.ts), and the reply only a
// browser can get, a sign-in that has ended.

import type { SignedOut } from '@/components/shell/port';
import type { MethodInput, MethodReply } from '@/lib/storage/methods';

export interface StudiesPort {
  listProjects(): Promise<MethodReply<'listProjects'> | SignedOut>;
  listStudies(input: { projectId: string }): Promise<MethodReply<'listStudies'> | SignedOut>;
  createProject(input: { name: string }): Promise<MethodReply<'createProject'> | SignedOut>;
  createStudy(input: Omit<MethodInput<'createStudy'>, 'actor' | 'now'>): Promise<MethodReply<'createStudy'> | SignedOut>;
}
