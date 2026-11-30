/** Someone who signs in. Every researcher request resolves its actor to one; readers show the name beside what they wrote. */
export interface Person {
  id: string;
  /** Lowercased; the identity the sign-in layer vouches for. */
  email: string;
  /** Set by the person at first sign-in. */
  name: string | null;
  /** May create projects, assign an owner to a project whose owner has left, and manage installation owners. */
  installationOwner: boolean;
}

/** Each role includes the ones before it. */
export const PROJECT_ROLES = ['read', 'write', 'owner'] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];

/** A person's role in one project. Every researcher method's authorization check and the members page read it. */
export interface Membership {
  projectId: string;
  personId: string;
  role: ProjectRole;
}

/** Who is asking. The Worker builds it from the verified sign-in; the object resolves the person and authorizes. */
export type Actor =
  | { kind: 'person'; email: string }
  /** The operator CLI; it acts on the installation only. */
  | { kind: 'operator' };
