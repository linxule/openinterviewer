'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Label, TEXT_LINK, Verbatim } from '@/components/ui';
import { cn } from '@/lib/cn';
import { LANGUAGE_TAGS, type InterviewLanguage } from '@/lib/i18n/languages';
import type { ProtocolStimulus } from '@/lib/protocol/types';
import {
  injectStimulusBootstrap,
  isSafeExternalStimulusUrl,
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
  /** Receives an ephemeral visual snapshot of the prototype when shared for the current turn. */
  onStimulusImage?: (image: StimulusImage) => void;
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
  | { kind: 'ready'; forId: string; srcDoc: string }
  | { kind: 'failed'; forId: string };

/**
 * Renders a study's interactive prototype or artifact on Paper inside a strict
 * sandboxed iframe (never `allow-same-origin` on `srcdoc`, and dynamically
 * refusing any non-HTTPS or same-origin URL), listening for `postMessage`
 * milestone events exclusively from `iframeRef.current?.contentWindow`.
 */
export function StimulusFrame({
  stimulus,
  language,
  inlineHtml,
  loadHtml,
  onMilestone,
  className,
}: StimulusFrameProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const onMilestoneRef = useRef(onMilestone);
  useEffect(() => {
    onMilestoneRef.current = onMilestone;
  }, [onMilestone]);

  const words = STIMULUS_VIEW_WORDS[language];
  const frameTitle = stimulus.title.trim() || words.prototype;
  const task = stimulus.task.trim();

  const htmlSourceId = stimulus.source.kind === 'html' ? stimulus.source.stimulusId : null;
  const htmlExpectedSha = stimulus.source.kind === 'html' ? stimulus.source.sha256 : null;
  const hasInlineHtml = typeof inlineHtml === 'string' && inlineHtml.trim() !== '';

  const [htmlState, setHtmlState] = useState<HtmlLoadState | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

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
        setHtmlState({
          kind: 'ready',
          forId: htmlSourceId,
          srcDoc: injectStimulusBootstrap(reply.html),
        });
      } catch {
        if (active) setHtmlState({ kind: 'failed', forId: htmlSourceId });
      }
    })();
    return () => {
      active = false;
    };
  }, [hasInlineHtml, htmlExpectedSha, htmlSourceId, loadHtml, reloadToken]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!onMilestoneRef.current) return;
      const frameWindow = iframeRef.current?.contentWindow;
      if (!frameWindow || event.source !== frameWindow) return;
      const parsed = parseStimulusPostMessage(event.data, Date.now());
      if (parsed) onMilestoneRef.current(parsed);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const appOrigin = typeof window !== 'undefined' ? window.location.origin : undefined;
  const safeUrl = stimulus.source.kind === 'url'
    ? resolveSafeExternalUrl(stimulus.source.url, appOrigin)
    : null;

  const activeHtmlState = htmlSourceId !== null && htmlState?.forId === htmlSourceId
    ? htmlState
    : htmlSourceId !== null
      ? { kind: 'loading' as const, forId: htmlSourceId }
      : null;

  const resolvedSrcDoc = stimulus.source.kind === 'html'
    ? hasInlineHtml
      ? injectStimulusBootstrap(inlineHtml)
      : activeHtmlState?.kind === 'ready'
        ? activeHtmlState.srcDoc
        : null
    : null;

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
