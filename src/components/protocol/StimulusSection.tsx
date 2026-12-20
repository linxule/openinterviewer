'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type ReactNode, type Ref } from 'react';
import {
  Choice,
  Coordinate,
  Facts,
  Field,
  Label,
  Outcome,
  Stage,
  Verbatim,
  useOutcome,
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

type HtmlSource = Extract<ProtocolStimulusSource, { kind: 'html' }>;

/**
 * The source a newly attached HTML file gives a draft. The file is new; what
 * the researcher chose about the prototype it replaces (observing
 * interactions) stays as they left it.
 */
export function htmlSourceAfterUpload(previous: HtmlSource, stored: { stimulusId: string; sha256: string }): HtmlSource {
  return {
    kind: 'html',
    stimulusId: stored.stimulusId,
    sha256: stored.sha256,
    ...(previous.observeInteractions ? { observeInteractions: true } : {}),
  };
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
  /** Bumped whenever the parent replaces the draft (Discard or Use saved version) so in-flight uploads are invalidated. */
  draftResetEpoch: number;
  draft: Protocol;
  change: Change;
  canEdit: boolean;
  dirty?: boolean;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onContinue: () => void;
  headingRef?: Ref<HTMLHeadingElement>;
  uploadStimulus: UploadStudyStimulus;
  onInlineHtml: (stimulusId: string, html: string) => void;
  usedOffers: readonly SentenceOffer[];
  onUseOffer: (offer: SentenceOffer, text: StartingText) => void;
  addedOffer: { offer: SentenceOffer; index: number } | null;
}

export function StimulusSection({
  studyId,
  studyStored,
  draftResetEpoch,
  draft,
  change,
  canEdit,
  dirty = false,
  open,
  onOpen,
  onClose,
  onContinue,
  headingRef,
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
  // Monotonic sequence for in-flight HTML file reads and uploads: switching mode,
  // choosing another file, discarding the draft, or unmounting invalidates earlier attempts.
  const uploadSeq = useRef(0);
  const mode: StimulusMode = !draft.stimulus ? 'off' : draft.stimulus.source.kind;
  const previousMode = useRef<StimulusMode>(mode);
  const previousResetEpoch = useRef(draftResetEpoch);
  const remembered = useRef<{
    title: string;
    task: string;
    url: string;
    html: HtmlSource;
  }>({
    title: draft.stimulus?.title ?? '',
    task: draft.stimulus?.task ?? '',
    url: draft.stimulus?.source.kind === 'url' ? draft.stimulus.source.url : '',
    html: draft.stimulus?.source.kind === 'html'
      ? draft.stimulus.source
      : { kind: 'html', stimulusId: '', sha256: '' },
  });

  useEffect(() => () => {
    uploadSeq.current += 1;
  }, []);

  useLayoutEffect(() => {
    if (previousMode.current !== mode) {
      previousMode.current = mode;
      if (mode !== 'html') {
        uploadSeq.current += 1;
        setUploading(false);
      }
    }
  }, [mode]);

  useLayoutEffect(() => {
    if (previousResetEpoch.current !== draftResetEpoch) {
      previousResetEpoch.current = draftResetEpoch;
      uploadSeq.current += 1;
      setUploading(false);
      setAttachedFileName(null);
      clearOutcome();
    }
  }, [clearOutcome, draftResetEpoch]);

  useEffect(() => {
    if (!draft.stimulus) return;
    remembered.current.title = draft.stimulus.title;
    remembered.current.task = draft.stimulus.task;
    if (draft.stimulus.source.kind === 'url') remembered.current.url = draft.stimulus.source.url;
    if (draft.stimulus.source.kind === 'html') remembered.current.html = draft.stimulus.source;
  }, [draft.stimulus]);

  const summary = stimulusSummary(draft);

  if (!canEdit) {
    const stimulus = draft.stimulus;
    return (
      <Stage
        id="stimulus"
        step={2}
        title={s.title}
        open={open}
        canEdit={false}
        headingRef={headingRef}
        summary={summary}
      >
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
            {stimulus.source.kind === 'html' ? (
              <>
                <dt><Label>{s.observeLabel}</Label></dt>
                <dd className={body}>
                  {stimulus.source.observeInteractions ? s.observeState.on : s.observeState.off}
                  {stimulus.source.observeInteractions ? <span className={`block ${muted}`}>{s.observeHint}</span> : null}
                </dd>
              </>
            ) : null}
          </dl>
        )}
      </Stage>
    );
  }

  const appOrigin = typeof window !== 'undefined' ? window.location.origin : undefined;

  const setStimulus = (updater: (current: ProtocolStimulus) => ProtocolStimulus) => {
    change((d) => {
      if (!d.stimulus) return d;
      return { ...d, stimulus: updater(d.stimulus) };
    });
  };

  const selectMode = (nextMode: StimulusMode) => {
    uploadSeq.current += 1;
    setUploading(false);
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

    const seq = ++uploadSeq.current;
    setUploading(false);

    if (file.size > MAX_STIMULUS_HTML_BYTES) {
      input.value = '';
      sayOutcome({ words: s.uploadTooLarge, failed: true });
      return;
    }

    let html: string;
    try {
      html = typeof file.text === 'function' ? await file.text() : await new Response(file).text();
    } catch {
      if (uploadSeq.current !== seq) return;
      input.value = '';
      sayOutcome({ words: s.uploadFailed, failed: true });
      return;
    }
    if (uploadSeq.current !== seq) return;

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
    // The draft as it stands when the file lands: a choice made while it uploaded is kept,
    // and an upload never re-attaches HTML if the researcher turned stimulus off or chose a URL.
    const attach = (stored: { stimulusId: string; sha256: string }) => {
      setAttachedFileName(file.name);
      change((d) => {
        if (d.stimulus?.source.kind !== 'html') return d;
        return {
          ...d,
          stimulus: {
            title: d.stimulus.title.trim() === '' ? defaultTitle : d.stimulus.title,
            task: d.stimulus.task,
            source: htmlSourceAfterUpload(d.stimulus.source, stored),
          },
        };
      });
      sayOutcome({ words: s.attached(file.name), failed: false });
    };

    if (!studyStored) {
      const sha256 = await sha256Hex(html);
      if (uploadSeq.current !== seq) return;
      const localId = `stim-${sha256.slice(0, 32)}`;
      onInlineHtml(localId, html);
      attach({ stimulusId: localId, sha256 });
      return;
    }

    setUploading(true);
    let reply: UploadStudyStimulusReply;
    try {
      reply = await uploadStimulus(studyId, html);
    } finally {
      if (uploadSeq.current === seq) setUploading(false);
    }
    if (uploadSeq.current !== seq) return;

    if (reply.status !== 'stored') {
      input.value = '';
      sayOutcome({ words: stimulusUploadErrorWords(reply.status), failed: true });
      return;
    }

    onInlineHtml(reply.stimulusId, html);
    attach(reply);
  };

  const stimulus = draft.stimulus;
  const urlError = stimulus?.source.kind === 'url'
    ? urlValidationMessage(stimulus.source.url, appOrigin)
    : undefined;

  return (
    <Stage
      id="stimulus"
      step={2}
      title={s.title}
      intro={s.intro}
      open={open}
      onOpen={onOpen}
      onClose={onClose}
      onContinue={onContinue}
      continueLabel={S.actions.continue}
      headingRef={headingRef}
      summary={summary}
      dirty={dirty}
      canEdit
    >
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
            value={stimulus.title}
            onChange={(title) => setStimulus((current) => ({ ...current, title }))}
          />
          <TextArea
            id="stimulus-task"
            label={s.taskField}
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
              <div>
                <label className={`flex min-h-11 items-center gap-2 md:min-h-9 ${body}`}>
                  <input
                    type="checkbox"
                    checked={Boolean(stimulus.source.observeInteractions)}
                    aria-describedby="stimulus-observe-hint"
                    onChange={(event) => {
                      const observe = event.target.checked;
                      setStimulus((current) => {
                        if (current.source.kind !== 'html') return current;
                        // Off is the absence of the setting, as a stored version reads it.
                        const { observeInteractions: _previous, ...source } = current.source;
                        return { ...current, source: observe ? { ...source, observeInteractions: true } : source };
                      });
                    }}
                    className="size-4 accent-action"
                  />
                  {s.observeLabel}
                </label>
                <p id="stimulus-observe-hint" className="font-sans text-meta text-ink-500">{s.observeHint}</p>
                <SentenceOfferLine
                  draft={draft}
                  setting="observeInteractions"
                  used={usedOffers}
                  onUse={onUseOffer}
                  added={addedOffer}
                />
              </div>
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
    </Stage>
  );
}
