'use client';

import { useCallback, useEffect, useState } from 'react';
import { ProtocolPlace } from '@/components/protocol/ProtocolPlace';
import { placeTitle } from '@/components/ui';
import type { Person } from '@/lib/people/types';
import { nextGround, studyGround } from '@/lib/protocol/ground';
import { startingProtocol } from '@/lib/protocol/startingTexts';
import type { Protocol } from '@/lib/protocol/types';
import { DEFAULT_MODEL_BY_PROVIDER } from '@/lib/providerRegistry';
import type { ProjectView } from '@/lib/storage/methods';
import { useMe } from './me';
import { Loading, Stopped, blockingMe, type Blocking } from './notices';
import { usePorts } from './ports';
import { S } from './strings';
import { useTitle } from './title';

type Opening = { status: 'loading' } | { status: 'project'; project: ProjectView & { role: 'write' | 'owner' }; protocol: Protocol } | Blocking;

export interface NewStudyProps {
  /** The project the address names. */
  projectId: string | null;
  /** The first save stored the study: the page moves on to its Protocol address. */
  onSaved: (studyId: string) => void;
}

const pendingName = (projectId: string) => `oi:new-study:${projectId}`;

/**
 * The id of the study being written in this tab for this project. It stays
 * the same over a reload, so the draft kept under it is found again, and it is
 * forgotten once the study is saved.
 */
function pendingStudyId(projectId: string | null): string {
  const minted = crypto.randomUUID();
  if (projectId === null) return minted;
  try {
    const kept = window.sessionStorage.getItem(pendingName(projectId));
    if (kept) return kept;
    window.sessionStorage.setItem(pendingName(projectId), minted);
  } catch {
    // Without this tab's storage the draft is kept in memory only, and so is the id.
  }
  return minted;
}

function forgetPending(projectId: string) {
  try {
    window.sessionStorage.removeItem(pendingName(projectId));
  } catch {
    // Nothing was kept.
  }
}

/**
 * "New study": a named study with the starting words, open in the Protocol
 * place and stored nowhere until its first save, which puts it in the project
 * the address names. It starts on the colour no other study in the project
 * stands on yet (`nextGround`), which the researcher sees and can change.
 */
export function NewStudy({ projectId, onSaved }: NewStudyProps) {
  const { me, reload } = useMe();
  useTitle(placeTitle(S.newStudy, S.product));
  if (me.status === 'loading') return <Loading />;
  if (me.status !== 'person') return <Stopped heading={S.newStudy} why={blockingMe(me, reload, S.studyNotLoaded)} />;
  return <InProject key={projectId} person={me.person} projectId={projectId} onSaved={onSaved} />;
}

function InProject({ person, projectId, onSaved }: NewStudyProps & { person: Person }) {
  const { shell, studies, protocol, requestTurn } = usePorts();
  const { signedOut } = useMe();
  const [opening, setOpening] = useState<Opening>({ status: 'loading' });
  const [studyId] = useState(() => pendingStudyId(projectId));
  const [starting] = useState(() =>
    startingProtocol({
      name: S.untitledStudy,
      researchQuestion: '',
      languages: ['en'],
      model: { provider: 'gemini', model: DEFAULT_MODEL_BY_PROVIDER.gemini },
      readingLanguage: 'en',
    })
  );

  const load = useCallback(async () => {
    const listed = await shell.listProjects();
    if (listed.status === 'signed-out') return signedOut();
    const retry = () => {
      setOpening({ status: 'loading' });
      void load();
    };
    if (listed.status === 'held') return setOpening({ status: 'not-available', onRetry: retry });
    if (listed.status !== 'projects') return setOpening({ status: 'not-loaded', words: S.studyNotLoaded, onRetry: retry });
    const project = listed.projects.find((candidate) => candidate.id === projectId);
    if (!project || (project.role !== 'write' && project.role !== 'owner')) {
      return setOpening({ status: 'not-open', words: S.noProjectHere(person.email) });
    }
    // The project's studies only decide the starting colour: without them it is the first in the order.
    const siblings = await studies.listStudies({ projectId: project.id });
    if (siblings.status === 'signed-out') return signedOut();
    const taken = siblings.status === 'studies' ? siblings.studies.map((study) => study.ground) : [];
    setOpening({ status: 'project', project: { ...project, role: project.role }, protocol: { ...starting, ground: nextGround(taken) } });
  }, [shell, studies, signedOut, projectId, person.email, starting]);

  useEffect(() => {
    void load();
  }, [load]);

  if (opening.status === 'loading') return <Loading />;
  if (opening.status !== 'project') return <Stopped heading={S.newStudy} why={opening} />;
  const { project, protocol: opened } = opening;
  return (
    <ProtocolPlace
      frame={{
        studyId,
        studyName: S.untitledStudy,
        ground: studyGround(studyId, opened.ground),
        project: { name: project.name, href: `/projects/${project.id}` },
        place: 'protocol',
        heading: S.newStudy,
        role: project.role,
        unsaved: true,
      }}
      projectId={project.id}
      person={person}
      start={{ status: 'new', protocol: opened }}
      // The place calls this once the study is stored.
      refresh={() => {
        forgetPending(project.id);
        onSaved(studyId);
      }}
      port={protocol}
      versionHref={() => `/studies/${studyId}/protocol`}
      requestTurn={requestTurn}
    />
  );
}
