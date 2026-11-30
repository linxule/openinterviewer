'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button, Label } from '@/components/ui';
import { cn } from '@/lib/cn';
import type { InterviewLanguage } from '@/lib/i18n/languages';
import { S } from './strings';

const control = 'w-full rounded-sm border border-ink-300 bg-paper-2 px-3 py-2 font-sans text-[15px] leading-[24px] text-ink-900';

/** Rows enough to show the words without a scroll bar, within reason. */
const rowsFor = (value: string, min: number) =>
  Math.min(16, Math.max(min, value.split('\n').reduce((rows, line) => rows + Math.max(1, Math.ceil(line.length / 64)), 0)));

export function TextField({ id, label, value, onChange, hint, className, lang }: {
  id?: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  className?: string;
  lang?: string;
}) {
  const own = useId();
  const hintId = `${id ?? own}-hint`;
  return (
    <div className={cn('space-y-1.5', className)}>
      <label htmlFor={id ?? own} className="block"><Label>{label}</Label></label>
      <input
        id={id ?? own}
        lang={lang}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-describedby={hint ? hintId : undefined}
        className={control}
      />
      {hint ? <p id={hintId} className="font-sans text-[13px] leading-[20px] text-ink-500">{hint}</p> : null}
    </div>
  );
}

export function TextArea({ id, label, value, onChange, minRows = 2, className, lang, hideLabel = false }: {
  id?: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  minRows?: number;
  className?: string;
  lang?: string;
  hideLabel?: boolean;
}) {
  const own = useId();
  return (
    <div className={cn('space-y-1.5', className)}>
      <label htmlFor={id ?? own} className={hideLabel ? 'sr-only' : 'block'}><Label>{label}</Label></label>
      <textarea
        id={id ?? own}
        lang={lang}
        value={value}
        rows={rowsFor(value, minRows)}
        onChange={(event) => onChange(event.target.value)}
        // Grows with its words where the browser can (field-sizing); `rows` is the estimate elsewhere.
        className={cn(control, 'resize-y field-sizing-content max-h-[36rem]')}
      />
    </div>
  );
}

/** A set of radio buttons drawn as segments; used for choices of two to six. */
export function Choice<T extends string>({ legend, value, options, onChange, hideLegend = false, className }: {
  legend: string;
  value: T;
  options: readonly { value: T; label: string; lang?: string }[];
  onChange: (value: T) => void;
  hideLegend?: boolean;
  className?: string;
}) {
  const name = useId();
  return (
    <fieldset className={cn('min-w-0', className)}>
      <legend className={hideLegend ? 'sr-only' : 'mb-1.5'}><Label>{legend}</Label></legend>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => (
          <label
            key={option.value}
            lang={option.lang}
            className={cn(
              'flex min-h-11 cursor-pointer items-center rounded-sm border px-3 font-sans text-[15px] leading-[22px] sm:min-h-9',
              'has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-action',
              option.value === value ? 'border-ink-900 bg-paper-2 text-ink-900' : 'border-ink-300 text-ink-700 hover:bg-paper-2',
            )}
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={option.value === value}
              onChange={() => onChange(option.value)}
              className="sr-only"
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** The language a participant text is shown and edited in; only when the study offers more than one. */
export function LanguageSwitch({ languages, value, onChange }: {
  languages: readonly InterviewLanguage[];
  value: InterviewLanguage;
  onChange: (language: InterviewLanguage) => void;
}) {
  if (languages.length < 2) return null;
  return (
    <Choice
      legend={S.showing}
      value={value}
      onChange={onChange}
      options={languages.map((language) => ({ value: language, label: S.languageName(language) }))}
    />
  );
}

/** A button that opens a short list of things to add. */
export function AddMenu({ label, options }: { label: string; options: readonly { label: string; onSelect: () => void }[] }) {
  const [open, setOpen] = useState(false);
  const menu = useId();
  const button = useRef<HTMLButtonElement>(null);
  return (
    <div className="pt-2">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={menu}
        onClick={() => setOpen(!open)}
        className="min-h-11 font-sans text-[15px] font-medium text-action underline-offset-2 hover:underline sm:min-h-8"
      >
        + {label}
      </button>
      {open ? (
        <ul id={menu} className="mt-1 max-w-measure border-l border-ink-300 pl-3">
          {options.map((option) => (
            <li key={option.label}>
              <button
                type="button"
                onClick={() => { setOpen(false); option.onSelect(); }}
                className="min-h-11 w-full py-1 text-left font-sans text-[15px] leading-[22px] text-ink-900 hover:text-action sm:min-h-8"
              >
                {option.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** A place to paste text that `split` turns into rows, added to the end of a section. */
export function PasteTarget({ label, hint, split, onAdd }: {
  label: string;
  hint: string;
  split: (text: string) => string[];
  onAdd: (pieces: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const field = useId();
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (open) area.current?.focus(); }, [open]);
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="min-h-11 font-sans text-[15px] font-medium text-action underline-offset-2 hover:underline sm:min-h-8"
      >
        {label}
      </button>
    );
  }
  const pieces = split(text);
  return (
    <div className="space-y-2 border-l border-ink-300 pl-3">
      <label htmlFor={field} className="block font-sans text-[15px] font-medium text-ink-900">{label}</label>
      <p className="font-sans text-[13px] leading-[20px] text-ink-500">{hint}</p>
      <textarea ref={area} id={field} value={text} rows={6} onChange={(event) => setText(event.target.value)} className={cn(control, 'resize-y')} />
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="primary"
          onClick={() => { if (pieces.length === 0) return; onAdd(pieces); setText(''); setOpen(false); }}
        >
          {S.paste.add}
        </Button>
        <Button type="button" onClick={() => { setText(''); setOpen(false); }}>{S.paste.cancel}</Button>
      </div>
    </div>
  );
}

export function Section({ id, title, intro, children, aside }: {
  id: string;
  title: string;
  intro?: string;
  children: ReactNode;
  /** The participant's page, beside the words on wide screens and after them on narrow ones. */
  aside?: ReactNode;
}) {
  return (
    <section aria-labelledby={`${id}-heading`} className="border-t border-ink-300 pt-7">
      <div className={cn(aside && 'lg:grid lg:grid-cols-[minmax(0,1fr)_25rem] lg:gap-12')}>
        <div className="min-w-0 space-y-4">
          <div>
            <h2 id={`${id}-heading`} className="font-sans text-[19px] font-semibold leading-[28px] text-ink-900">{title}</h2>
            {intro ? <p className="mt-1 max-w-measure font-sans text-[15px] leading-[24px] text-ink-500">{intro}</p> : null}
          </div>
          {children}
        </div>
        {aside ? <div className="mt-6 lg:sticky lg:top-6 lg:mt-0 lg:self-start">{aside}</div> : null}
      </div>
    </section>
  );
}
