'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Button, Choice, Field } from '@/components/ui';
import type { InterviewLanguage } from '@/lib/i18n/languages';
import { S } from './strings';

/**
 * A one-line field. `words` is text a participant reads (a page label, an
 * accept button): it keeps the serif while it is edited.
 */
export function TextField({ id, label, value, onChange, hint, lang, voice = 'interface', mono = false }: {
  id?: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  lang?: string;
  voice?: 'interface' | 'words';
  /** A machine fact, such as a model identifier. */
  mono?: boolean;
}) {
  return (
    <Field label={label} htmlFor={id} hint={hint} voice={voice}>
      <input
        lang={lang}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={mono ? 'font-mono text-coord' : undefined}
      />
    </Field>
  );
}

/** A text area that grows with its words. */
export function TextArea({ id, label, hint, value, onChange, lang, voice = 'interface', rows = 2 }: {
  id?: string;
  label: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
  lang?: string;
  voice?: 'interface' | 'words';
  rows?: number;
}) {
  return (
    <Field label={label} htmlFor={id} hint={hint} voice={voice}>
      <textarea
        lang={lang}
        value={value}
        rows={rows}
        onChange={(event) => onChange(event.target.value)}
        className="field-sizing-content max-h-[36rem] resize-y"
      />
    </Field>
  );
}

export function Select<T extends string>({ id, label, value, options, onChange }: {
  id?: string;
  label: string;
  value: T | '';
  options: readonly { value: T | ''; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <Field label={label} htmlFor={id}>
      <select value={value} onChange={(event) => onChange(event.target.value as T)} className="min-h-11 md:min-h-9">
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </Field>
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

/** A button that opens a short list of things to add, in place. */
export function AddMenu({ label, options }: { label: string; options: readonly { label: string; onSelect: () => void }[] }) {
  const [open, setOpen] = useState(false);
  const menu = useId();
  if (options.length === 1) {
    return <Button variant="text" onClick={options[0].onSelect}>+ {label}</Button>;
  }
  return (
    <div>
      <Button variant="text" aria-expanded={open} aria-controls={menu} onClick={() => setOpen(!open)}>
        + {label}
      </Button>
      {open ? (
        <ul id={menu} className="mt-1 max-w-measure border-l border-ink-300 pl-3">
          {options.map((option) => (
            <li key={option.label}>
              <Button variant="text" className="text-body text-ink-900" onClick={() => { setOpen(false); option.onSelect(); }}>
                {option.label}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** A place to paste text that `split` turns into rows, added to the end of a section. */
export function PasteTarget({ label, hint, split, onAdd, voice = 'interface', lang }: {
  label: string;
  hint: string;
  split: (text: string) => string[];
  onAdd: (pieces: string[]) => void;
  voice?: 'interface' | 'words';
  lang?: string;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) box.current?.querySelector('textarea')?.focus(); }, [open]);
  if (!open) return <Button variant="text" onClick={() => setOpen(true)}>{label}</Button>;
  const pieces = split(text);
  return (
    <div ref={box} className="w-full space-y-2 border-l border-ink-300 pl-3">
      <Field label={label} hint={hint} voice={voice}>
        <textarea lang={lang} value={text} rows={6} onChange={(event) => setText(event.target.value)} className="field-sizing-content max-h-[36rem] resize-y" />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" disabled={pieces.length === 0} onClick={() => { onAdd(pieces); setText(''); setOpen(false); }}>
          {S.paste.add}
        </Button>
        <Button onClick={() => { setText(''); setOpen(false); }}>{S.paste.cancel}</Button>
      </div>
    </div>
  );
}
