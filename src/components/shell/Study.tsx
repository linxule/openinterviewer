'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Empty, PLACES, STUDY_STATE_WORDS, StudyFrame, placeTitle, type Place, type StudyFrameProps } from '@/components/ui';
import type { Person, ProjectRole } from '@/lib/people/types';
import { studyGround } from '@/lib/protocol/ground';
import type { StudyRevision } from '@/lib/protocol/types';
import type { MethodReply, ProjectView } from '@/lib/storage/methods';
import { useMe } from './me';
import { Loading, Stopped, blockingMe, type Blocking } from './notices';
import type { FoundStudy, ShellPort } from './port';
import { usePorts } from './ports';
import { S } from './strings';
import { useTitle } from './title';

type Found = { status: 'found'; found: FoundStudy; project: ProjectView; role: ProjectRole };
type StudyState = { status: 'loading' } | Found | { status: 'no-study' | 'held' | 'unavailable' };

/** A study is shown with its project, so a study whose project the person cannot see is not shown at all. */
function studyState(read: MethodReply<'readStudy'>, listed: MethodReply<'listProjects'>): Exclude<StudyState, { status: 'loading' }> {
  // An address that is not a study's id names no study, as one that names a study nobody may see.
  if (read.status === 'forbidden' || read.status === 'not-found' || read.status === 'invalid') return { status: 'no-study' };
  if (read.status !== 'found') return { status: read.status };
  if (listed.status === 'held') return { status: 'held' };
  if (listed.status !== 'projects') return { status: 'unavailable' };
  const project = listed.projects.find((candidate) => candidate.id === read.study.projectId);
  if (!project?.role) return { status: 'no-study' };
  return { status: 'found', found: read, project, role: project.role };
}

const StudyContext = createContext<{ state: StudyState; load: (keep: boolean) => void }>({ state: { status: 'loading' }, load: () => {} });

/**
 * One study, read once for all of its places: moving between them does not
 * read it again. It sits in the layout of a study's address.
 */
export function StudyProvider({ studyId, children }: { studyId: string; children: ReactNode }) {
  const { shell } = usePorts();
  const { signedOut } = useMe();
  const [state, setState] = useState<StudyState>({ status: 'loading' });
  const latest = useRef(0);

  const read = useCallback(async (port: ShellPort, keep: boolean) => {
    const request = ++latest.current;
    const [study, projects] = await Promise.all([port.readStudy({ studyId }), port.listProjects()]);
    if (request !== latest.current) return;
    if (study.status === 'signed-out' || projects.status === 'signed-out') return signedOut();
    const next = studyState(study, projects);
    // A re-read that could not be served leaves the study on screen as it was.
    setState((shown) => (keep && shown.status === 'found' && (next.status === 'held' || next.status === 'unavailable') ? shown : next));
  }, [studyId, signedOut]);

  useEffect(() => {
    void read(shell, false);
  }, [read, shell]);

  const load = useCallback((keep: boolean) => {
    if (!keep) setState({ status: 'loading' });
    void read(shell, keep);
  }, [read, shell]);
  const value = useMemo(() => ({ state, load }), [state, load]);
  return <StudyContext.Provider value={value}>{children}</StudyContext.Provider>;
}

/** What the shell gives a place: the frame to render itself in, who is looking, and the study as it was read, once. */
export interface StudyInPlace {
  /** Everything of the frame but what goes inside it. The place renders `<StudyFrame {...frame}>` around its screen. */
  frame: Omit<StudyFrameProps, 'actions' | 'children'>;
  person: Person;
  found: FoundStudy;
  project: ProjectView;
  /** Reads the study again after the place changed what the frame shows: its name, its colour, or whether it takes participants. */
  refresh: () => void;
}

const PLACE_HEADING = Object.fromEntries(PLACES.map((place) => [place.id, place.label])) as Record<Place, string>;

export interface StudyPlaceProps {
  place: Place;
  /**
   * A heading the address decides beyond the place's name: "Interview 12", or
   * one that depends on the study's current version, "Interview protocol, version 3".
   */
  heading?: string | ((current: StudyRevision) => string);
  /** The place's screen. Until one is built the frame stands, and says so. */
  children?: (study: StudyInPlace) => ReactNode;
}

/**
 * One place of a study, inside a StudyProvider: it waits for the person and
 * the study, says in words why a study cannot be shown, and otherwise hands
 * the place its frame. The address decides the place and the heading, so the
 * tab's title and the heading agree.
 */
export function StudyPlace({ place, heading: asked = PLACE_HEADING[place], children }: StudyPlaceProps) {
  const { me, reload } = useMe();
  const { state, load } = useContext(StudyContext);
  const refresh = useCallback(() => load(true), [load]);
  const shown = me.status === 'person' && state.status === 'found' ? { person: me.person, ...state } : null;
  const heading = typeof asked === 'string' ? asked : shown ? asked(shown.found.current) : PLACE_HEADING[place];
  useTitle(placeTitle(heading, shown ? shown.found.current.protocol.name : S.product));

  if (shown) {
    const { person, found, project, role } = shown;
    const { study, current } = found;
    const inPlace: StudyInPlace = {
      frame: {
        studyId: study.id,
        studyName: current.protocol.name,
        ground: studyGround(study.id, current.protocol.ground),
        project: { name: project.name, href: `/projects/${project.id}` },
        place,
        heading,
        role,
        state: STUDY_STATE_WORDS[study.collecting],
      },
      person,
      found,
      project,
      refresh,
    };
    return children ? children(inPlace) : <StudyFrame {...inPlace.frame}><Empty>{S.unbuilt}</Empty></StudyFrame>;
  }

  if (me.status === 'loading' || (me.status === 'person' && state.status === 'loading')) {
    return <Loading />;
  }

  const retry = () => load(false);
  let why: Blocking;
  if (me.status !== 'person') why = blockingMe(me, reload, S.studyNotLoaded);
  else if (state.status === 'held') why = { status: 'not-available', onRetry: retry };
  else if (state.status === 'unavailable') why = { status: 'not-loaded', words: S.studyNotLoaded, onRetry: retry };
  else why = { status: 'not-open', words: S.noStudyHere(me.person.email) };
  return <Stopped heading={heading} why={why} />;
}
