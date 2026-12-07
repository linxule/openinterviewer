'use client';

import Link from 'next/link';
import { useId, useRef, useState, type FormEvent } from 'react';
import { useAccessLogoutUrl, useSignIn } from '@/components/shell/session';
import { Button, Field, Notice, Outcome, PageHeading, QUIET_LINK, useFocusNext } from '@/components/ui';
import type { Person } from '@/lib/people/types';
import type { ProjectView } from '@/lib/storage/methods';
import type { PeoplePort } from './port';
import { S } from './strings';

function createFailure(status: 'forbidden' | 'not-found' | 'held' | 'unavailable' | 'invalid' | 'ambiguous'): string {
  switch (status) {
    case 'invalid':
      return S.errors.invalidProjectName;
    case 'forbidden':
    case 'not-found':
      return S.errors.forbidden;
    case 'held':
      return S.errors.held;
    case 'ambiguous':
      return S.errors.ambiguous;
    case 'unavailable':
      return S.errors.unavailable;
  }
}

export interface NotAMemberScreenProps {
  heading?: string;
  email: string;
  /** Present only when the signed-in person is an installation owner with no project yet. */
  installationOwner?: Person | null;
  port?: Pick<PeoplePort, 'createProject'>;
  logoutUrl?: string | null;
  onCreated?: (project: ProjectView) => void;
  onSignedOut?: () => void;
}

/**
 * Shown when a signed-in email has no project yet. Non-members see their
 * signed-in email and the Cloudflare Access sign-out link, without being asked
 * for a display name. Installation owners with no project see "Create project".
 */
export function NotAMemberScreen({
  heading = 'Studies',
  email,
  installationOwner = null,
  port,
  logoutUrl: explicitLogoutUrl,
  onCreated,
  onSignedOut,
}: NotAMemberScreenProps) {
  const contextLogoutUrl = useAccessLogoutUrl();
  const signIn = useSignIn();
  const logoutUrl = explicitLogoutUrl !== undefined ? explicitLogoutUrl : contextLogoutUrl;

  const [projectName, setProjectName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdProject, setCreatedProject] = useState<ProjectView | null>(null);

  const fieldId = useId();
  const outcomeRef = useRef<HTMLParagraphElement>(null);
  const failureRef = useRef<HTMLParagraphElement>(null);
  const focusNext = useFocusNext((to: 'outcome' | 'failure') => (to === 'outcome' ? outcomeRef : failureRef).current);

  if (!installationOwner?.installationOwner || !port) {
    const action = logoutUrl ? (
      <a href={logoutUrl} className={QUIET_LINK}>
        {S.signOut}
      </a>
    ) : (
      <Button type="button" onClick={() => signIn('/studies')}>
        {S.useAnotherAccount}
      </Button>
    );

    return (
      <div>
        <PageHeading title={heading} />
        <Notice className="mt-7" actions={action}>
          {S.noMembership(email)}
        </Notice>
      </div>
    );
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = projectName.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    const reply = await port.createProject({ name: trimmed });
    setBusy(false);
    if (reply.status === 'signed-out') {
      onSignedOut?.();
      return;
    }
    if (reply.status !== 'created') {
      setError(createFailure(reply.status));
      focusNext('failure');
      return;
    }
    focusNext('outcome');
    setCreatedProject(reply.project);
    onCreated?.(reply.project);
  };

  return (
    <div className="font-sans">
      <PageHeading title={heading} />
      {createdProject ? (
        <div className="mt-7 max-w-measure space-y-3 border-l-[6px] border-ink-900 py-1 pl-4 motion-safe:animate-settle">
          <Outcome ref={outcomeRef}>
            {S.createProject.created(createdProject.name)}
          </Outcome>
          <p className="flex flex-wrap gap-4 text-meta font-semibold">
            <Link
              href={`/projects/${createdProject.id}`}
              className="text-action underline decoration-1 underline-offset-4 hover:decoration-2"
            >
              {createdProject.name}
            </Link>
            <Link
              href={`/studies/new?project=${encodeURIComponent(createdProject.id)}`}
              className="text-action underline decoration-1 underline-offset-4 hover:decoration-2"
            >
              {S.studies.newStudy}
            </Link>
          </p>
        </div>
      ) : (
        <form onSubmit={(event) => void submit(event)} className="mt-7 max-w-measure space-y-4">
          <p className="text-body text-ink-700">{S.createProject.none}</p>
          <Field label={S.createProject.nameLabel} htmlFor={fieldId}>
            <input
              type="text"
              value={projectName}
              maxLength={200}
              autoComplete="off"
              onChange={(event) => {
                setProjectName(event.target.value);
                if (error) setError(null);
              }}
            />
          </Field>
          {error ? (
            <Outcome ref={failureRef} failed>
              {error}
            </Outcome>
          ) : null}
          <Button type="submit" variant="primary" disabled={projectName.trim() === ''} pending={busy && S.createProject.creating}>
            {S.createProject.submit}
          </Button>
        </form>
      )}
    </div>
  );
}
