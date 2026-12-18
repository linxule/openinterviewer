'use client';

import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import {
  Choice,
  Coordinate,
  Facts,
  Field,
  Label,
  Outcome,
  Section,
  Verbatim,
  useOutcome,
  type SectionFold,
} from '@/components/ui';
import { utf8Bytes } from '@/lib/byteSize';
import { sha256Hex } from '@/lib/digest';
import type { StartingText } from '@/lib/protocol/startingTexts';
import {
  MAX_STIMULUS_HTML_BYTES,
  type Protocol,
  type ProtocolStimulus,
  type ProtocolStimulusSource,
} from '@/lib/protocol/types';
import { isSafeExternalStimulusUrl } from '@/lib/stimulus/bridge';
import { TextArea, TextField } from './controls';
import type { SentenceOffer } from './draftStore';
import { SentenceOfferLine, type Change } from './sections';
import type { UploadStudyStimulus, UploadStudyStimulusReply } from './stimulusApi';
import { S } from './strings';

type StimulusMode = 'off' | 'url' | 'html';

const STIMULUS_MODES: readonly StimulusMode[] = ['off', 'url', 'html'];
const muted = 'font-sans text-body text-ink-500';
const body = 'font-sans text-body text-ink-900';

export function stimulusUploadErrorWords(status: Exclude<UploadStudyStimulusReply['status'], 'stored'>): string {
  switch (status) {
    case 'too-large':
      return S.stimulus.uploadTooLarge;
    case 'forbidden':
      return S.stimulus.uploadForbidden;
    case 'not-found':
      return S.save.notFound;
    case 'held':
      return S.stimulus.uploadHeld;
    case 'invalid':
      return S.stimulus.uploadEmpty;
    case 'signed-out':
    case 'unavailable':
      return S.stimulus.uploadFailed;
  }
}

export function stimulusSummary(draft: Protocol): ReactNode {
  const stimulus = draft.stimulus;
  if (!stimulus) return S.stimulus.none;
  return (
    <Facts
      className="text-body"
      items={[
        stimulus.title.trim() || S.stimulus.untitled,
        stimulus.source.kind === 'url' ? S.stimulus.sourceShort.url : S.stimulus.sourceShort.html,
      ]}
    />
  );
}

function urlValidationMessage(rawUrl: string, appOrigin: string | undefined): string | undefined {
  const trimmed = rawUrl.trim();
  if (trimmed === '') return undefined;
  if (isSafeExternalStimulusUrl(trimmed, appOrigin)) return undefined;
  if (appOrigin !== undefined) {
    try {
      const parsed = new URL(trimmed);
      const app = new URL(appOrigin);
      if (parsed.protocol === 'https:' && parsed.origin !== 'null' && parsed.origin === app.origin) {
        return S.stimulus.sameOriginError;
      }
    } catch {
      // Fall through to generic URL message.
    }
  }
  return S.stimulus.urlError;
}

export interface StimulusSectionProps {
  studyId: string;
  /** True once at least one version of the study is saved on the server. */
  studyStored: boolean;
  draft: Protocol;
  change: Change;
  canEdit: boolean;
  fold: SectionFold;
  uploadStimulus: UploadStudyStimulus;
  onInlineHtml: (stimulusId: string, html: string) => void;
  usedOffers: readonly SentenceOffer[];
  onUseOffer: (offer: SentenceOffer, text: StartingText) => void;
  addedOffer: { offer: SentenceOffer; index: number } | null;
}

export function StimulusSection({
  studyId,
  studyStored,
  draft,
  change,
  canEdit,
  fold,
  uploadStimulus,
  onInlineHtml,
  usedOffers,
  onUseOffer,
  addedOffer,
}: StimulusSectionProps) {
  const s = S.stimulus;
  const { said, say: sayOutcome, clear: clearOutcome, ref: outcomeRef } = useOutcome();
  const [uploading, setUploading] = useState(false);
  const [attachedFileName, setAttachedFileName] = useState<string | null>(null);
  const remembered = useRef<{
    title: string;
    task: string;
    url: string;
    html: Extract<ProtocolStimulusSource, { kind: 'html' }>;
  }>({
    title: draft.stimulus?.title ?? '',
    task: draft.stimulus?.task ?? '',
    url: draft.stimulus?.source.kind === 'url' ? draft.stimulus.source.url : '',
    html: draft.stimulus?.source.kind === 'html'
      ? draft.stimulus.source
      : { kind: 'html', stimulusId: '', sha256: '' },
  });

  useEffect(() => {
    if (!draft.stimulus) return;
    remembered.current.title = draft.stimulus.title;
    remembered.current.task = draft.stimulus.task;
    if (draft.stimulus.source.kind === 'url') remembered.current.url = draft.stimulus.source.url;
    if (draft.stimulus.source.kind === 'html') remembered.current.html = draft.stimulus.source;
  }, [draft.stimulus]);

  if (!canEdit) {
    const stimulus = draft.stimulus;
    return (
      <Section id="stimulus" title={s.title} fold={fold}>
        {!stimulus ? (
          <p className={muted}>{s.none}</p>
        ) : (
          <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-[14rem_minmax(0,1fr)]">
            <dt><Label>{s.titleField}</Label></dt>
            <dd className={body}>{stimulus.title.trim() || s.untitled}</dd>
            {stimulus.task.trim() !== '' ? (
              <>
                <dt><Label>{s.taskField}</Label></dt>
                <dd><Verbatim size="prose" className="whitespace-pre-wrap text-ink-900">{stimulus.task}</Verbatim></dd>
              </>
            ) : null}
            <dt><Label>{s.mode}</Label></dt>
            <dd className={body}>
              {stimulus.source.kind === 'url' ? (
                <Coordinate>{stimulus.source.url}</Coordinate>
              ) : (
                <Facts
                  className="text-body"
                  items={[
                    s.modeOption.html,
                    <Coordinate key="sha">{s.storedFact(stimulus.source.sha256)}</Coordinate>,
                  ]}
                />
              )}
            </dd>
          </dl>
        )}
      </Section>
    );
  }

  const mode: StimulusMode = !draft.stimulus ? 'off' : draft.stimulus.source.kind;
  const appOrigin = typeof window !== 'undefined' ? window.location.origin : undefined;

  const setStimulus = (updater: (current: ProtocolStimulus) => ProtocolStimulus) => {
    change((d) => {
      if (!d.stimulus) return d;
      return { ...d, stimulus: updater(d.stimulus) };
    });
  };

  const selectMode = (nextMode: StimulusMode) => {
    clearOutcome();
    if (nextMode === 'off') {
      change((d) => {
        const { stimulus: _removed, ...rest } = d;
        return rest;
      });
      return;
    }
    const source: ProtocolStimulusSource = nextMode === 'url'
      ? { kind: 'url', url: remembered.current.url }
      : remembered.current.html;
    change((d) => ({
      ...d,
      stimulus: {
        title: d.stimulus?.title ?? remembered.current.title,
        task: d.stimulus?.task ?? remembered.current.task,
        source,
      },
    }));
  };

  const onFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;

    if (file.size > MAX_STIMULUS_HTML_BYTES) {
      input.value = '';
      sayOutcome({ words: s.uploadTooLarge, failed: true });
      return;
    }

    let html: string;
    try {
      html = typeof file.text === 'function' ? await file.text() : await new Response(file).text();
    } catch {
      input.value = '';
      sayOutcome({ words: s.uploadFailed, failed: true });
      return;
    }

    if (html.trim() === '') {
      input.value = '';
      sayOutcome({ words: s.uploadEmpty, failed: true });
      return;
    }
    if (utf8Bytes(html) > MAX_STIMULUS_HTML_BYTES) {
      input.value = '';
      sayOutcome({ words: s.uploadTooLarge, failed: true });
      return;
    }

    const defaultTitle = file.name.replace(/\.html?$/i, '').trim();

    if (!studyStored) {
      const sha256 = await sha256Hex(html);
      const localId = `stim-${sha256.slice(0, 32)}`;
      const nextSource = { kind: 'html' as const, stimulusId: localId, sha256 };
      remembered.current.html = nextSource;
      onInlineHtml(localId, html);
      setAttachedFileName(file.name);
      change((d) => ({
        ...d,
        stimulus: {
          title: (d.stimulus?.title ?? remembered.current.title).trim() === ''
            ? defaultTitle
            : (d.stimulus?.title ?? remembered.current.title),
          task: d.stimulus?.task ?? remembered.current.task,
          source: nextSource,
        },
      }));
      sayOutcome({ words: s.attached(file.name), failed: false });
      return;
    }

    setUploading(true);
    const reply = await uploadStimulus(studyId, html);
    setUploading(false);

    if (reply.status !== 'stored') {
      input.value = '';
      sayOutcome({ words: stimulusUploadErrorWords(reply.status), failed: true });
      return;
    }

    const nextSource = { kind: 'html' as const, stimulusId: reply.stimulusId, sha256: reply.sha256 };
    remembered.current.html = nextSource;
    onInlineHtml(reply.stimulusId, html);
    setAttachedFileName(file.name);
    change((d) => ({
      ...d,
      stimulus: {
        title: (d.stimulus?.title ?? remembered.current.title).trim() === ''
          ? defaultTitle
          : (d.stimulus?.title ?? remembered.current.title),
        task: d.stimulus?.task ?? remembered.current.task,
        source: nextSource,
      },
    }));
    sayOutcome({ words: s.attached(file.name), failed: false });
  };

  const stimulus = draft.stimulus;
  const urlError = stimulus?.source.kind === 'url'
    ? urlValidationMessage(stimulus.source.url, appOrigin)
    : undefined;

  return (
    <Section id="stimulus" title={s.title} intro={s.intro} fold={fold}>
      <Choice
        legend={s.mode}
        value={mode}
        options={STIMULUS_MODES.map((option) => ({ value: option, label: s.modeOption[option] }))}
        onChange={selectMode}
      />

      {stimulus ? (
        <div className="space-y-4">
          <TextField
            id="stimulus-title"
            label={s.titleField}
            hint={s.titleHint}
            value={stimulus.title}
            onChange={(title) => setStimulus((current) => ({ ...current, title }))}
          />
          <TextArea
            id="stimulus-task"
            label={s.taskField}
            hint={s.taskHint}
            voice="words"
            rows={2}
            value={stimulus.task}
            onChange={(task) => setStimulus((current) => ({ ...current, task }))}
          />

          {stimulus.source.kind === 'url' ? (
            <Field label={s.urlField} htmlFor="stimulus-url" hint={s.urlHint} error={urlError}>
              <input
                type="url"
                value={stimulus.source.url}
                onChange={(event) => {
                  const url = event.target.value;
                  remembered.current.url = url;
                  setStimulus((current) => ({ ...current, source: { kind: 'url', url } }));
                }}
                className="font-mono text-coord"
              />
            </Field>
          ) : (
            <div className="space-y-2">
              <Field label={s.fileField} htmlFor="stimulus-file" hint={s.fileHint}>
                <input
                  type="file"
                  accept=".html,.htm,text/html"
                  disabled={uploading}
                  onChange={(event) => { void onFileChange(event); }}
                />
              </Field>
              {uploading ? (
                <p role="status" className="font-sans text-meta text-ink-500">{s.uploading}</p>
              ) : null}
              {stimulus.source.sha256 ? (
                <p>
                  <Facts
                    items={[
                      attachedFileName ?? s.modeOption.html,
                      <Coordinate key="id">{stimulus.source.stimulusId}</Coordinate>,
                      <Coordinate key="sha">{s.storedFact(stimulus.source.sha256)}</Coordinate>,
                    ]}
                  />
                </p>
              ) : (
                <p className="font-sans text-meta text-ink-500">{s.noFileYet}</p>
              )}
              {said ? (
                <Outcome ref={outcomeRef} failed={said.failed}>
                  {said.words}
                </Outcome>
              ) : null}
            </div>
          )}

          <SentenceOfferLine
            draft={draft}
            setting="stimulus"
            used={usedOffers}
            onUse={onUseOffer}
            added={addedOffer}
          />
        </div>
      ) : null}
    </Section>
  );
}
