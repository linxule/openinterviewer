'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Label, TEXT_LINK, Verbatim } from '@/components/ui';
import { cn } from '@/lib/cn';
import { LANGUAGE_TAGS, type InterviewLanguage } from '@/lib/i18n/languages';
import { messagesFor } from '@/lib/i18n/messages';
import type { ProtocolStimulus } from '@/lib/protocol/types';
import {
  injectStimulusBootstrap,
  isSafeExternalStimulusUrl,
  isStimulusPickCancelled,
  parseStimulusImagePostMessage,
  parseStimulusPostMessage,
  type StimulusMilestoneEvent,
} from '@/lib/stimulus/bridge';
import type { StimulusImage } from '@/lib/stimulus/image';

export interface StimulusWords {
  prototype: string;
  viewLabel: string;
  openNewTab: string;
  loading: string;
  loadFailed: string;
  tryAgain: string;
  unsafeUrl: string;
}

export const STIMULUS_VIEW_WORDS: Record<InterviewLanguage, StimulusWords> = {
  en: {
    prototype: 'Prototype',
    viewLabel: 'Interview view',
    openNewTab: 'Open prototype in a new tab',
    loading: 'Loading the prototype…',
    loadFailed: 'The prototype could not be loaded just now.',
    tryAgain: 'Try again',
    unsafeUrl: 'This prototype address cannot be displayed here.',
  },
  zh: {
    prototype: '原型',
    viewLabel: '访谈视图',
    openNewTab: '在新标签页中打开原型',
    loading: '正在加载原型…',
    loadFailed: '暂时无法加载该原型。',
    tryAgain: '重试',
    unsafeUrl: '无法在此处显示该原型地址。',
  },
  fr: {
    prototype: 'Prototype',
    viewLabel: 'Vue de l’entretien',
    openNewTab: 'Ouvrir le prototype dans un nouvel onglet',
    loading: 'Chargement du prototype…',
    loadFailed: 'Le prototype n’a pas pu être chargé pour le moment.',
    tryAgain: 'Réessayer',
    unsafeUrl: 'Cette adresse de prototype ne peut pas être affichée ici.',
  },
  ja: {
    prototype: 'プロトタイプ',
    viewLabel: 'インタビュー表示',
    openNewTab: '新しいタブでプロトタイプを開く',
    loading: 'プロトタイプを読み込んでいます…',
    loadFailed: '現在プロトタイプを読み込めませんでした。',
    tryAgain: 'もう一度試す',
    unsafeUrl: 'このプロトタイプのアドレスはここに表示できません。',
  },
  ko: {
    prototype: '프로토타입',
    viewLabel: '인터뷰 보기',
    openNewTab: '새 탭에서 프로토타입 열기',
    loading: '프로토타입을 불러오는 중…',
    loadFailed: '지금은 프로토타입을 불러올 수 없습니다.',
    tryAgain: '다시 시도',
    unsafeUrl: '이 프로토타입 주소는 여기에 표시할 수 없습니다.',
  },
  es: {
    prototype: 'Prototipo',
    viewLabel: 'Vista de la entrevista',
    openNewTab: 'Abrir el prototipo en una pestaña nueva',
    loading: 'Cargando el prototipo…',
    loadFailed: 'No se pudo cargar el prototipo en este momento.',
    tryAgain: 'Intentar de nuevo',
    unsafeUrl: 'Esta dirección del prototipo no se puede mostrar aquí.',
  },
};

export type LoadedStimulusHtml =
  | { status: 'found'; html: string; sha256: string }
  | { status: string };

export interface StimulusFrameProps {
  stimulus: ProtocolStimulus;
  language: InterviewLanguage;
  /** Pre-loaded HTML (such as an unsaved draft in "Try it"); skips network load when present. */
  inlineHtml?: string | null;
  /** Fetches stored HTML by stimulusId with the tab's session or researcher authority. */
  loadHtml?: (stimulusId: string) => Promise<LoadedStimulusHtml>;
  /** Receives validated milestone events emitted by this iframe's contentWindow only. */
  onMilestone?: (event: StimulusMilestoneEvent) => void;
  /** Overrides `stimulus.source.observeInteractions` when set (HTML prototypes only). */
  observeInteractions?: boolean;
  /**
   * Receives a redacted view of the prototype when the participant points at part of it.
   * Offered only for an HTML prototype, and only when this is given.
   */
  onStimulusImage?: (image: StimulusImage) => void;
  /** A pointed view is waiting to travel with the participant's next answer. */
  pointedAttached?: boolean;
  className?: string;
}

function resolveSafeExternalUrl(rawUrl: string, appOrigin: string | undefined): string | null {
  if (!appOrigin || !isSafeExternalStimulusUrl(rawUrl, appOrigin)) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    const app = new URL(appOrigin);
    if (parsed.protocol !== 'https:' || parsed.origin === 'null' || app.origin === 'null') return null;
    if (parsed.origin === app.origin) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

type HtmlLoadState =
  | { kind: 'loading'; forId: string }
  | { kind: 'ready'; forId: string; html: string }
  | { kind: 'failed'; forId: string };

/**
 * Renders a study's interactive prototype or artifact on Paper inside a strict
 * sandboxed iframe (never `allow-same-origin` on `srcdoc`, and dynamically
 * refusing any non-HTTPS or same-origin URL), listening for `postMessage`
 * events exclusively from `iframeRef.current?.contentWindow` and only from
 * the origin that frame can have. An HTML prototype also offers the
 * participant a way to point at part of it, which shares a redacted view of it.
 */
export function StimulusFrame({
  stimulus,
  language,
  inlineHtml,
  loadHtml,
  onMilestone,
  observeInteractions,
  onStimulusImage,
  pointedAttached = false,
  className,
}: StimulusFrameProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const pointTrigger = useRef<HTMLButtonElement>(null);
  const live = useRef({ onMilestone, onStimulusImage, origin: null as string | null, picking: false });

  const words = STIMULUS_VIEW_WORDS[language];
  const pointingWords = messagesFor(language).interview.pointing;
  const frameTitle = stimulus.title.trim() || words.prototype;
  const task = stimulus.task.trim();

  const htmlSourceId = stimulus.source.kind === 'html' ? stimulus.source.stimulusId : null;
  const htmlExpectedSha = stimulus.source.kind === 'html' ? stimulus.source.sha256 : null;
  const hasInlineHtml = typeof inlineHtml === 'string' && inlineHtml.trim() !== '';
  const observe = stimulus.source.kind === 'html'
    ? Boolean(observeInteractions ?? stimulus.source.observeInteractions)
    : false;
  // Only an HTML prototype has a document of ours to point at: a URL's page is another site's.
  const pointing = stimulus.source.kind === 'html' && onStimulusImage !== undefined;

  const [htmlState, setHtmlState] = useState<HtmlLoadState | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  /** The document the participant is choosing a part of; a frame that reloaded is no longer being pointed at. */
  const [pickingIn, setPickingIn] = useState<string | null>(null);

  const retryLoad = useCallback(() => {
    setReloadToken((n) => n + 1);
  }, []);

  useEffect(() => {
    if (htmlSourceId === null || hasInlineHtml) return;
    if (!loadHtml) {
      setHtmlState({ kind: 'failed', forId: htmlSourceId });
      return;
    }
    let active = true;
    setHtmlState({ kind: 'loading', forId: htmlSourceId });
    void (async () => {
      try {
        const reply = await loadHtml(htmlSourceId);
        if (!active) return;
        if (reply.status !== 'found' || !('html' in reply) || typeof reply.html !== 'string') {
          setHtmlState({ kind: 'failed', forId: htmlSourceId });
          return;
        }
        if (htmlExpectedSha && reply.sha256 !== htmlExpectedSha) {
          setHtmlState({ kind: 'failed', forId: htmlSourceId });
          return;
        }
        setHtmlState({ kind: 'ready', forId: htmlSourceId, html: reply.html });
      } catch {
        if (active) setHtmlState({ kind: 'failed', forId: htmlSourceId });
      }
    })();
    return () => {
      active = false;
    };
  }, [hasInlineHtml, htmlExpectedSha, htmlSourceId, loadHtml, reloadToken]);

  const appOrigin = typeof window !== 'undefined' ? window.location.origin : undefined;
  const safeUrl = stimulus.source.kind === 'url'
    ? resolveSafeExternalUrl(stimulus.source.url, appOrigin)
    : null;

  const activeHtmlState = htmlSourceId !== null && htmlState?.forId === htmlSourceId
    ? htmlState
    : htmlSourceId !== null
      ? { kind: 'loading' as const, forId: htmlSourceId }
      : null;

  const rawHtml = stimulus.source.kind !== 'html'
    ? null
    : hasInlineHtml
      ? inlineHtml
      : activeHtmlState?.kind === 'ready'
        ? activeHtmlState.html
        : null;
  const resolvedSrcDoc = useMemo(
    () => (rawHtml === null ? null : injectStimulusBootstrap(rawHtml, { observeInteractions: observe, pointing })),
    [rawHtml, observe, pointing],
  );
  const picking = pointing && pickingIn !== null && pickingIn === resolvedSrcDoc;

  // Both `srcdoc` and external URL frames render inside `sandbox="allow-scripts allow-forms"`
  // without `allow-same-origin`, so their unique opaque origin always reports
  // `event.origin === 'null'`. Checking `event.source === frameWindow && event.origin === 'null'`
  // verifies the message came from our sandboxed frame window and not an arbitrary external
  // opener/popup origin.
  const frameOrigin = stimulus.source.kind === 'html'
    ? 'null'
    : safeUrl !== null ? 'null' : null;
  useLayoutEffect(() => {
    live.current = { onMilestone, onStimulusImage, origin: frameOrigin, picking };
  }, [onMilestone, onStimulusImage, frameOrigin, picking]);

  const stopPicking = useCallback((tellFrame: boolean) => {
    live.current.picking = false;
    setPickingIn(null);
    if (tellFrame) iframeRef.current?.contentWindow?.postMessage({ openinterviewer: 'stimulus-pick', active: false }, '*');
    pointTrigger.current?.focus();
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frameWindow = iframeRef.current?.contentWindow;
      if (!frameWindow || event.source !== frameWindow) return;
      if (live.current.origin === null || event.origin !== live.current.origin) return;
      const image = parseStimulusImagePostMessage(event.data);
      if (image) {
        if (!live.current.picking) return;
        stopPicking(false);
        live.current.onStimulusImage?.(image);
        return;
      }
      if (isStimulusPickCancelled(event.data)) {
        if (!live.current.picking) return;
        stopPicking(false);
        return;
      }
      const parsed = parseStimulusPostMessage(event.data, Date.now());
      if (parsed) live.current.onMilestone?.(parsed);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [stopPicking]);

  // Escape ends pointing from the page too; inside the frame the frame sends it.
  useEffect(() => {
    if (!picking) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') stopPicking(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [picking, stopPicking]);

  const startPicking = () => {
    const frame = iframeRef.current;
    if (!frame || !pointing || resolvedSrcDoc === null) return;
    live.current.picking = true;
    setPickingIn(resolvedSrcDoc);
    frame.contentWindow?.postMessage({ openinterviewer: 'stimulus-pick', active: true }, '*');
    frame.focus();
  };

  return (
    <div
      lang={LANGUAGE_TAGS[language]}
      className={cn('flex min-h-full flex-1 flex-col bg-paper-0 text-ink-700', className)}
    >
      <div className="space-y-2 bg-paper-1 px-5 py-4 sm:px-8">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <div className="space-y-0.5">
            <Label>{words.prototype}</Label>
            <h2 className="font-sans text-heading text-ink-900">{frameTitle}</h2>
          </div>
          {stimulus.source.kind === 'url' && safeUrl !== null ? (
            <a
              href={safeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={TEXT_LINK}
            >
              {words.openNewTab}
            </a>
          ) : null}
        </div>
        {task ? (
          <Verbatim size="prose" className="max-w-measure whitespace-pre-wrap text-ink-700">
            {task}
          </Verbatim>
        ) : null}
        {pointing && resolvedSrcDoc !== null ? (
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-x-5">
              <Button ref={pointTrigger} type="button" variant="text" aria-disabled={picking || undefined} onClick={startPicking}>
                {pointingWords.pointToPrototype}
              </Button>
              {picking ? (
                <Button type="button" variant="text" onClick={() => stopPicking(true)}>{pointingWords.cancelPointing}</Button>
              ) : null}
            </div>
            <p role="status" className="max-w-measure font-sans text-meta text-ink-500">
              {picking ? pointingWords.pointingHelp : pointedAttached ? pointingWords.pointedNote : null}
            </p>
          </div>
        ) : null}
      </div>

      {stimulus.source.kind === 'url' ? (
        safeUrl !== null ? (
          <iframe
            ref={iframeRef}
            src={safeUrl}
            title={frameTitle}
            sandbox="allow-scripts allow-forms"
            referrerPolicy="no-referrer"
            className="min-h-[26rem] w-full flex-1 border-0 bg-paper-0"
          />
        ) : (
          <div className="px-5 py-8 sm:px-8">
            <p role="status" className="font-sans text-body text-ink-700">{words.unsafeUrl}</p>
          </div>
        )
      ) : resolvedSrcDoc !== null ? (
        <iframe
          ref={iframeRef}
          srcDoc={resolvedSrcDoc}
          title={frameTitle}
          sandbox="allow-scripts allow-forms"
          referrerPolicy="no-referrer"
          className="min-h-[26rem] w-full flex-1 border-0 bg-paper-0"
        />
      ) : activeHtmlState?.kind === 'failed' ? (
        <div className="space-y-3 px-5 py-8 sm:px-8">
          <p role="status" className="font-sans text-body text-ink-700">{words.loadFailed}</p>
          {loadHtml ? (
            <Button type="button" onClick={retryLoad}>{words.tryAgain}</Button>
          ) : null}
        </div>
      ) : (
        <div className="px-5 py-8 sm:px-8">
          <p role="status" className="font-sans text-meta text-ink-500">{words.loading}</p>
        </div>
      )}
    </div>
  );
}
