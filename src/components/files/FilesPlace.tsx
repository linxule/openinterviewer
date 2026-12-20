'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Button,
  ConfirmInPlace,
  Empty,
  Facts,
  Ground,
  Notice,
  Outcome,
  PageHeading,
  Section,
  StudyFrame,
  TextLink,
  useFocusNext,
  VersionLine,
  type StudyFrameProps,
} from '@/components/ui';
import type { InterviewLanguage } from '@/lib/i18n/languages';
import type { Person } from '@/lib/people/types';
import { renderConsentPage } from '@/lib/protocol/consentPage';
import type { StudyRevision } from '@/lib/protocol/types';
import type { ProjectView, RevisionSummary } from '@/lib/storage/methods';
import {
  downloadExportFromApi,
  type DownloadHandler,
  type DownloadTarget,
  type FilesPort,
  type StudyFound,
} from './port';
import { ConsentPage, Preview } from '@/components/protocol/ParticipantPages';
import { S } from './strings';

/** Preload protocols for up to this many versions immediately; older ones load when asked. */
const PRELOAD_VERSIONS_LIMIT = 10;

export interface FilesPlaceProps {
  /** The study's frame from the shell; `role` governs destructive controls by absence. */
  frame: Omit<StudyFrameProps, 'actions' | 'children'>;
  /** The study and current version already read once by the shell. */
  found: StudyFound;
  /** The project this study belongs to, for "Download project" and navigation after deletion. */
  project: ProjectView;
  port: FilesPort;
  /** Injectable download transport for `/dev/files` and unit tests; defaults to HTTP fetch. */
  download?: DownloadHandler;
}

type UnreadStatus = 'held' | 'unavailable' | 'forbidden' | 'not-found' | 'invalid';
type DownloadNotice = { words: string; failed: boolean };
type ViewedConsent = { revision: number; language: InterviewLanguage };

function mergePeople(lists: ReadonlyArray<readonly Person[]>): Map<string, Person> {
  const map = new Map<string, Person>();
  for (const list of lists) {
    for (const person of list) map.set(person.id, person);
  }
  return map;
}

function filterConsentRevisions(list: readonly RevisionSummary[]): RevisionSummary[] {
  const changed = list.filter((summary) => summary.revision === 1 || summary.consentChanged !== false);
  return changed.length > 0 ? changed : [...list];
}

export function FilesPlace({
  frame,
  found,
  project,
  port,
  download = downloadExportFromApi,
}: FilesPlaceProps) {
  const { studyId } = frame;
  const { current } = found;
  const isOwner = frame.role === 'owner';

  const [revisions, setRevisions] = useState<RevisionSummary[] | null>(null);
  const [loadedRevisions, setLoadedRevisions] = useState<Record<number, StudyRevision>>(() => ({
    [current.revision]: current,
  }));
  const [extraPeople, setExtraPeople] = useState<Person[]>([]);
  const [unread, setUnread] = useState<UnreadStatus | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [downloadOutcome, setDownloadOutcome] = useState<DownloadNotice | null>(null);
  const [consentError, setConsentError] = useState<string | null>(null);
  const [consentOpen, setConsentOpen] = useState(false);
  const [viewedConsent, setViewedConsent] = useState<ViewedConsent | null>(null);
  const [deleted, setDeleted] = useState(false);

  const downloadOutcomeRef = useRef<HTMLParagraphElement>(null);
  const consentPreviewRef = useRef<HTMLDivElement>(null);
  const consentErrorRef = useRef<HTMLParagraphElement>(null);
  const deletedRef = useRef<HTMLParagraphElement>(null);
  const viewButtonsRef = useRef<Map<string, HTMLButtonElement>>(new Map());

  const focusNext = useFocusNext((target: string) => {
    if (target === 'download-outcome') return downloadOutcomeRef.current;
    if (target === 'consent-preview') return consentPreviewRef.current;
    if (target === 'consent-error') return consentErrorRef.current;
    if (target === 'deleted') return deletedRef.current;
    return viewButtonsRef.current.get(target) ?? null;
  });

  useEffect(() => {
    setLoadedRevisions((prev) => ({ ...prev, [current.revision]: current }));
  }, [current]);

  const loadVersions = useCallback(async () => {
    const reply = await port.listRevisions({ studyId });
    if (reply.status !== 'revisions') {
      setUnread(reply.status);
      return;
    }
    setUnread(null);
    setRevisions(reply.revisions);
    setExtraPeople((prev) => [...prev, ...reply.people]);

    const toPreload = filterConsentRevisions(reply.revisions)
      .slice(0, PRELOAD_VERSIONS_LIMIT)
      .filter((summary) => summary.revision !== current.revision);
    if (toPreload.length === 0) return;

    const results = await Promise.all(
      toPreload.map((summary) => port.readRevision({ studyId, revision: summary.revision })),
    );
    const fetched: Record<number, StudyRevision> = {};
    const fetchedPeople: Person[] = [];
    for (const res of results) {
      if (res.status === 'found') {
        fetched[res.revision.revision] = res.revision;
        fetchedPeople.push(...res.people);
      }
    }
    if (Object.keys(fetched).length > 0) {
      setLoadedRevisions((prev) => ({ ...fetched, ...prev }));
    }
    if (fetchedPeople.length > 0) {
      setExtraPeople((prev) => [...prev, ...fetchedPeople]);
    }
  }, [port, studyId, current.revision]);

  useEffect(() => {
    void loadVersions();
  }, [loadVersions]);

  const peopleById = mergePeople([found.people, extraPeople]);

  const runDownload = async (key: string, label: string, target: DownloadTarget) => {
    if (busyKey !== null) return;
    setBusyKey(key);
    setDownloadOutcome({ words: S.download.preparing(label), failed: false });
    try {
      const result = await download(target);
      focusNext('download-outcome');
      if (result.status === 'downloaded') {
        setDownloadOutcome({ words: S.download.saved(result.filename), failed: false });
      } else {
        const message =
          result.status === 'changed'
            ? S.download.changed
            : result.status === 'unauthorized'
              ? S.download.unauthorized
              : result.status === 'forbidden'
                ? S.download.forbidden
                : result.status === 'not-found'
                  ? S.download.notFound
                  : S.download.unavailable;
        setDownloadOutcome({ words: message, failed: true });
      }
    } finally {
      setBusyKey(null);
    }
  };

  const ensureRevisionLoaded = async (
    versionNumber: number,
    options: { focusFirstLanguage?: boolean } = {},
  ): Promise<StudyRevision | null> => {
    const existing = loadedRevisions[versionNumber];
    if (existing) {
      if (options.focusFirstLanguage && existing.protocol.languages.length > 0) {
        viewButtonsRef.current.get(`view-${versionNumber}-${existing.protocol.languages[0]}`)?.focus({ preventScroll: true });
      }
      return existing;
    }
    const reply = await port.readRevision({ studyId, revision: versionNumber });
    if (reply.status !== 'found') {
      const nextMessage = S.load[reply.status];
      if (consentError === nextMessage && consentErrorRef.current) {
        consentErrorRef.current.focus({ preventScroll: true });
      } else {
        focusNext('consent-error');
        setConsentError(nextMessage);
      }
      return null;
    }
    setConsentError(null);
    if (options.focusFirstLanguage && reply.revision.protocol.languages.length > 0) {
      focusNext(`view-${versionNumber}-${reply.revision.protocol.languages[0]}`);
    }
    setLoadedRevisions((prev) => ({ ...prev, [versionNumber]: reply.revision }));
    if (reply.people.length > 0) {
      setExtraPeople((prev) => [...prev, ...reply.people]);
    }
    return reply.revision;
  };

  const openConsentPreview = async (versionNumber: number, language: InterviewLanguage) => {
    const key = `view-${versionNumber}-${language}`;
    if (viewedConsent?.revision === versionNumber && viewedConsent.language === language) {
      focusNext(key);
      setViewedConsent(null);
      return;
    }
    const rev = await ensureRevisionLoaded(versionNumber);
    if (!rev) return;
    setConsentError(null);
    focusNext('consent-preview');
    setViewedConsent({ revision: versionNumber, language });
  };

  const handleDeleteStudy = async (): Promise<string | void> => {
    const reply = await port.deleteStudy({ studyId });
    if (reply.status === 'deleted') {
      focusNext('deleted');
      setDeleted(true);
      return;
    }
    return S.refused[reply.status];
  };

  if (deleted) {
    return (
      <div className="max-w-measure space-y-6 py-8 font-sans">
        <PageHeading title={S.deleteStudy.deletedHeading} />
        <Outcome ref={deletedRef}>
          {S.deleteStudy.deletedMessage(frame.studyName)}
        </Outcome>
        <div>
          <TextLink href={frame.project.href}>{S.deleteStudy.backToProject(project.name)}</TextLink>
        </div>
      </div>
    );
  }

  const notice = unread ? (
    <Notice
      tone="error"
      actions={
        <Button type="button" onClick={() => void loadVersions()}>
          {S.load.retry}
        </Button>
      }
    >
      {S.load[unread]}
      {revisions ? ` ${S.load.stale}` : null}
    </Notice>
  ) : null;

  const shownRevisions: RevisionSummary[] = revisions
    ? filterConsentRevisions(revisions)
    : [
        {
          revision: current.revision,
          createdAt: current.createdAt,
          createdBy: current.createdBy,
          interviews: 0,
          inProgress: 0,
        },
      ];

  const totalInterviews = revisions
    ? revisions.reduce((sum, rev) => sum + rev.interviews, 0)
    : 0;

  const viewedRevision = viewedConsent ? loadedRevisions[viewedConsent.revision] : undefined;
  const viewedPage = viewedConsent && viewedRevision
    ? renderConsentPage(viewedRevision.protocol, viewedConsent.language)
    : null;

  // The pressed download runs; every other waits, not now, until it answers.
  const downloadState = (key: string) => ({ pending: busyKey === key, disabled: busyKey !== null && busyKey !== key });

  return (
    <StudyFrame {...frame}>
      <div className="max-w-[44rem] space-y-12 font-sans">
        {notice}

        <Section id="study-files" title={S.studyFiles.title} intro={S.studyFiles.intro}>
          <div className="space-y-8">
            <Ground tone="wash" className="space-y-4 p-6 sm:p-8">
              <p className="text-heading text-ink-900 sm:text-title">{S.studyFiles.archiveTitle}</p>
              <p className="max-w-measure text-body text-ink-900">{S.studyFiles.archiveDetail}</p>
              <div className="pt-2">
                <Button
                  type="button"
                  variant="primary"
                  {...downloadState('study-zip')}
                  onClick={() =>
                    void runDownload('study-zip', S.studyFiles.archiveAction, {
                      scope: 'study',
                      studyId,
                      format: 'zip',
                    })
                  }
                >
                  {S.studyFiles.archiveAction}
                </Button>
              </div>
            </Ground>

            {downloadOutcome ? (
              <Outcome ref={downloadOutcomeRef} failed={downloadOutcome.failed}>
                {downloadOutcome.words}
              </Outcome>
            ) : null}

            <div className="space-y-3">
              <div className="space-y-0.5">
                <h3 className="font-sans text-body font-bold text-ink-900">{S.studyFiles.protocolsTitle}</h3>
                <p className="max-w-measure text-meta text-ink-500">{S.studyFiles.protocolsDetail}</p>
              </div>
              <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2">
                <Button
                  type="button"
                  variant="quiet"
                  {...downloadState('study-interview-protocol')}
                  onClick={() =>
                    void runDownload('study-interview-protocol', S.studyFiles.interviewProtocolAction, {
                      scope: 'study',
                      studyId,
                      format: 'interview-protocol',
                    })
                  }
                >
                  {S.studyFiles.interviewProtocolAction}
                </Button>
                <Button
                  type="button"
                  variant="quiet"
                  {...downloadState('study-analysis-protocol')}
                  onClick={() =>
                    void runDownload('study-analysis-protocol', S.studyFiles.analysisProtocolAction, {
                      scope: 'study',
                      studyId,
                      format: 'analysis-protocol',
                    })
                  }
                >
                  {S.studyFiles.analysisProtocolAction}
                </Button>
              </div>
            </div>

            <div className="space-y-6">
              <h3 className="font-sans text-body font-bold text-ink-900">{S.studyFiles.formatsLabel}</h3>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
                <div className="space-y-0.5">
                  <p className="text-body font-bold text-ink-900">{S.studyFiles.transcriptsTitle}</p>
                  <p className="max-w-measure text-meta text-ink-500">{S.studyFiles.transcriptsDetail}</p>
                </div>
                <div className="shrink-0">
                  <Button
                    type="button"
                    variant="text"
                    {...downloadState('study-transcripts')}
                    onClick={() =>
                      void runDownload('study-transcripts', S.studyFiles.transcriptsAction, {
                        scope: 'study',
                        studyId,
                        format: 'transcripts',
                      })
                    }
                  >
                    {S.studyFiles.transcriptsAction}
                  </Button>
                </div>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
                <div className="space-y-0.5">
                  <p className="text-body font-bold text-ink-900">{S.studyFiles.tablesTitle}</p>
                  <p className="max-w-measure text-meta text-ink-500">{S.studyFiles.tablesDetail}</p>
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 shrink-0">
                  <Button
                    type="button"
                    variant="text"
                    {...downloadState('study-interviews-csv')}
                    onClick={() =>
                      void runDownload('study-interviews-csv', S.studyFiles.interviewsCsvAction, {
                        scope: 'study',
                        studyId,
                        format: 'interviews-csv',
                      })
                    }
                  >
                    {S.studyFiles.interviewsCsvAction}
                  </Button>
                  <Button
                    type="button"
                    variant="text"
                    {...downloadState('study-turns-csv')}
                    onClick={() =>
                      void runDownload('study-turns-csv', S.studyFiles.turnsCsvAction, {
                        scope: 'study',
                        studyId,
                        format: 'turns-csv',
                      })
                    }
                  >
                    {S.studyFiles.turnsCsvAction}
                  </Button>
                </div>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
                <div className="space-y-0.5">
                  <p className="text-body font-bold text-ink-900">{S.studyFiles.analysisTablesTitle}</p>
                  <p className="max-w-measure text-meta text-ink-500">{S.studyFiles.analysisTablesDetail}</p>
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 shrink-0">
                  <Button
                    type="button"
                    variant="text"
                    {...downloadState('study-readings-csv')}
                    onClick={() =>
                      void runDownload('study-readings-csv', S.studyFiles.readingsCsvAction, {
                        scope: 'study',
                        studyId,
                        format: 'readings-csv',
                      })
                    }
                  >
                    {S.studyFiles.readingsCsvAction}
                  </Button>
                  <Button
                    type="button"
                    variant="text"
                    {...downloadState('study-passages-csv')}
                    onClick={() =>
                      void runDownload('study-passages-csv', S.studyFiles.passagesCsvAction, {
                        scope: 'study',
                        studyId,
                        format: 'passages-csv',
                      })
                    }
                  >
                    {S.studyFiles.passagesCsvAction}
                  </Button>
                  <Button
                    type="button"
                    variant="text"
                    {...downloadState('study-codes-csv')}
                    onClick={() =>
                      void runDownload('study-codes-csv', S.studyFiles.codesCsvAction, {
                        scope: 'study',
                        studyId,
                        format: 'codes-csv',
                      })
                    }
                  >
                    {S.studyFiles.codesCsvAction}
                  </Button>
                  <Button
                    type="button"
                    variant="text"
                    {...downloadState('study-memos-csv')}
                    onClick={() =>
                      void runDownload('study-memos-csv', S.studyFiles.memosCsvAction, {
                        scope: 'study',
                        studyId,
                        format: 'memos-csv',
                      })
                    }
                  >
                    {S.studyFiles.memosCsvAction}
                  </Button>
                </div>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
                <div className="space-y-0.5">
                  <p className="text-body font-bold text-ink-900">{S.studyFiles.recordsTitle}</p>
                  <p className="max-w-measure text-meta text-ink-500">{S.studyFiles.recordsDetail}</p>
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 shrink-0">
                  <Button
                    type="button"
                    variant="text"
                    {...downloadState('study-jsonl')}
                    onClick={() =>
                      void runDownload('study-jsonl', S.studyFiles.jsonlAction, {
                        scope: 'study',
                        studyId,
                        format: 'jsonl',
                      })
                    }
                  >
                    {S.studyFiles.jsonlAction}
                  </Button>
                  <Button
                    type="button"
                    variant="text"
                    {...downloadState('study-json')}
                    onClick={() =>
                      void runDownload('study-json', S.studyFiles.jsonAction, {
                        scope: 'study',
                        studyId,
                        format: 'json',
                      })
                    }
                  >
                    {S.studyFiles.jsonAction}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </Section>

        <Section
          id="project-files"
          title={S.projectFiles.title}
          intro={S.projectFiles.intro(project.name)}
          actions={<TextLink href={frame.project.href}>{S.projectFiles.openProject(project.name)}</TextLink>}
        >
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="quiet"
              {...downloadState('project-zip')}
              onClick={() =>
                void runDownload('project-zip', S.projectFiles.downloadZip, {
                  scope: 'project',
                  projectId: project.id,
                  format: 'zip',
                })
              }
            >
              {S.projectFiles.downloadZip}
            </Button>
            <Button
              type="button"
              variant="text"
              {...downloadState('project-transcripts')}
              onClick={() =>
                void runDownload('project-transcripts', S.projectFiles.downloadTranscripts, {
                  scope: 'project',
                  projectId: project.id,
                  format: 'transcripts',
                })
              }
            >
              {S.projectFiles.downloadTranscripts}
            </Button>
          </div>
        </Section>

        <Section
          id="consent-pages"
          title={S.consent.title}
          intro={S.consent.intro}
          fold={
            revisions !== null && shownRevisions.length > 0
              ? {
                  open: consentOpen,
                  onToggle: () => setConsentOpen((was) => !was),
                  summary: S.consent.summary(shownRevisions.length),
                }
              : undefined
          }
        >
          {consentError ? (
            <Outcome ref={consentErrorRef} failed>
              {consentError}
            </Outcome>
          ) : null}

          {shownRevisions.length === 0 ? (
            <Empty>{S.consent.empty}</Empty>
          ) : (
            <ul className="space-y-6">
              {shownRevisions.map((summary) => {
                const saver =
                  summary.createdBy === 'upgrade'
                    ? 'upgrade'
                    : (() => {
                        const p = peopleById.get(summary.createdBy.by);
                        return p ? p.name ?? p.email : 'unknown';
                      })();
                const loaded = loadedRevisions[summary.revision];
                const extraFacts = [
                  summary.interviews > 0 ? S.consent.interviewsCount(summary.interviews) : null,
                  summary.inProgress > 0 ? S.consent.inProgressCount(summary.inProgress) : null,
                ].filter(Boolean);

                return (
                  <li key={summary.revision} className="space-y-3">
                    <VersionLine version={summary.revision} by={saver} at={summary.createdAt}>
                      {extraFacts.length > 0 ? <Facts items={extraFacts} /> : null}
                    </VersionLine>

                    {loaded ? (
                      <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2">
                        {loaded.protocol.languages.map((language) => {
                          const key = `view-${summary.revision}-${language}`;
                          const isViewing =
                            viewedConsent?.revision === summary.revision && viewedConsent.language === language;
                          return (
                            <span key={language} className="inline-flex flex-wrap items-baseline gap-x-3">
                              <Button
                                ref={(el) => {
                                  if (el) viewButtonsRef.current.set(key, el);
                                  else viewButtonsRef.current.delete(key);
                                }}
                                type="button"
                                variant="text"
                                aria-expanded={isViewing}
                                aria-label={`${(isViewing ? S.consent.viewing : S.consent.view)(language)}, version ${summary.revision}`}
                                onClick={() => void openConsentPreview(summary.revision, language)}
                              >
                                {(isViewing ? S.consent.viewing : S.consent.view)(language)}
                              </Button>
                              <Button
                                type="button"
                                variant="text"
                                {...downloadState(`consent-${summary.revision}-${language}`)}
                                aria-label={`${S.consent.download(language)}, version ${summary.revision}`}
                                onClick={() =>
                                  void runDownload(
                                    `consent-${summary.revision}-${language}`,
                                    `${S.consent.download(language)} (version ${summary.revision})`,
                                    {
                                      scope: 'consent',
                                      studyId,
                                      version: summary.revision,
                                      language,
                                    },
                                  )
                                }
                              >
                                {S.consent.download(language)}
                              </Button>
                            </span>
                          );
                        })}
                      </div>
                    ) : (
                      <div>
                        <Button
                          type="button"
                          variant="text"
                          aria-label={`${S.consent.loadLanguages}, version ${summary.revision}`}
                          onClick={() => void ensureRevisionLoaded(summary.revision, { focusFirstLanguage: true })}
                        >
                          {S.consent.loadLanguages}
                        </Button>
                      </div>
                    )}

                    {viewedConsent?.revision === summary.revision && viewedPage ? (
                      <div ref={consentPreviewRef} tabIndex={-1} className="pt-2 motion-safe:animate-settle">
                        <div className="mb-2 flex justify-end">
                          <Button
                            type="button"
                            variant="text"
                            onClick={() => {
                              const key = `view-${viewedConsent.revision}-${viewedConsent.language}`;
                              focusNext(key);
                              setViewedConsent(null);
                            }}
                          >
                            {S.consent.hidePreview}
                          </Button>
                        </div>
                        <Preview title={S.consent.previewFrameLabel(viewedConsent.revision)} language={viewedConsent.language}>
                          <ConsentPage page={viewedPage} heading="h2" />
                        </Preview>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </Section>

        {isOwner ? (
          <Section id="delete-study" title={S.deleteStudy.title}>
            <ConfirmInPlace
              trigger={S.deleteStudy.trigger}
              question={S.deleteStudy.question(frame.studyName, totalInterviews)}
              confirm={S.deleteStudy.confirm}
              cancel={S.deleteStudy.cancel}
              tone="destructive"
              onConfirm={handleDeleteStudy}
            >
              <p>{S.deleteStudy.consequence}</p>
            </ConfirmInPlace>
          </Section>
        ) : null}
      </div>
    </StudyFrame>
  );
}
