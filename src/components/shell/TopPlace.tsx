'use client';

import type { ReactNode } from 'react';
import { PageHeading, placeTitle } from '@/components/ui';
import type { Person } from '@/lib/people/types';
import { useMe } from './me';
import { Blocked, Loading, blockingMe } from './notices';
import { S } from './strings';
import { useTitle } from './title';

/**
 * A place above any study, such as the list of studies: its title, its
 * heading, which takes focus, and its screen once the person is known. Until
 * then, or when they cannot be, the page says why in words.
 */
export function TopPlace({ heading, notLoaded, children }: {
  heading: string;
  /** What to say when the installation could not say who is signed in. */
  notLoaded: string;
  children: (person: Person) => ReactNode;
}) {
  const { me, reload } = useMe();
  useTitle(placeTitle(heading, S.product));
  return (
    <>
      <PageHeading title={heading} />
      {me.status === 'loading' ? (
        <Loading className="mt-7" />
      ) : me.status === 'person' ? (
        children(me.person)
      ) : (
        <Blocked why={blockingMe(me, reload, notLoaded)} />
      )}
    </>
  );
}
