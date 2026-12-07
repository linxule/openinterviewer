// The system's own rules (docs/design/DIRECTION.md): the tool has no colour of
// its own; a study's colour is its frame's ground, and on the sheet the only
// colour is a person's mark, in that study's hue; the model's suggestion is
// open and uncoloured; the tool raises its voice by inverting.
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Button,
  Disclosure,
  GROUNDS,
  Mark,
  Notice,
  PaperFrame,
  ParticipantPage,
  StudyFrame,
  StudyRow,
  groundOf,
  nextGround,
  studyGround,
} from '@/components/ui';
import { GROUND_COLOURS, MARK_LUMINANCE, NIGHT_FIELD_LUMINANCE, contrast, deepOf, groundFrom, luminance, markOf, nightFieldOf, parseHex, quoteOn, washOf } from '@/components/ui/grounds';

function frame(props: Partial<Parameters<typeof StudyFrame>[0]> = {}) {
  return (
    <StudyFrame
      studyId="study-classroom"
      studyName="Classroom AI, spring"
      project={{ name: 'Teachers and AI', href: '/projects/p1' }}
      place="overview"
      heading="Overview"
      role="write"
      {...props}
    >
      <p>Body</p>
    </StudyFrame>
  );
}

describe('a study’s colour', () => {
  it('is assigned from the study’s id, the same every time, from the listed colours', () => {
    expect(GROUNDS).toContain(groundOf('study-classroom'));
    expect(groundOf('study-classroom')).toBe(groundOf('study-classroom'));
    expect(new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(groundOf)).size).toBeGreaterThan(1);
  });

  it('is the frame’s ground: assigned by id, or the study’s own when it holds one', () => {
    const { container, rerender } = render(frame());
    const root = container.querySelector('[data-study]')!;
    expect(root).toHaveAttribute('data-ground', groundOf('study-classroom'));
    rerender(frame({ ground: 'plum' }));
    expect(container.querySelector('[data-study]')).toHaveAttribute('data-ground', 'plum');
  });

  it('holds the study’s name on the field in the researcher’s serif, and the place on a sheet', () => {
    render(frame());
    const name = screen.getByText('Classroom AI, spring');
    expect(name).toHaveClass('font-serif');
    expect(name.closest('[data-surface]')).toHaveAttribute('data-surface', 'field');
    const heading = screen.getByRole('heading', { level: 1, name: 'Overview' });
    expect(heading).not.toHaveClass('font-serif');
    expect(heading.closest('[data-surface]')).toHaveAttribute('data-surface', 'sheet');
    expect(screen.getByText('Body').closest('[data-surface]')).toHaveAttribute('data-surface', 'sheet');
  });

  it('is one colour for one study in every part: the frame and its row in a list both ask studyGround', () => {
    expect(studyGround('study-classroom')).toBe(groundOf('study-classroom'));
    expect(studyGround('study-classroom', 'plum')).toBe('plum');
    const { container } = render(
      <>
        {frame()}
        <ul><StudyRow href="#" name="Classroom AI, spring" ground={studyGround('study-classroom')} /></ul>
      </>
    );
    const grounds = [...container.querySelectorAll('[data-ground]')].map((element) => element.getAttribute('data-ground'));
    expect(new Set(grounds).size).toBe(1);
  });

  it('is a study’s row in a list of studies: one link, on that study’s colour', () => {
    render(<ul><StudyRow href="/studies/s2" name="Staffroom talk" ground="marigold" facts={['Paused', '63 interviews']} /></ul>);
    const link = screen.getByRole('link', { name: /Staffroom talk/ });
    expect(link).toHaveAttribute('href', '/studies/s2');
    expect(link).toHaveTextContent('Paused · 63 interviews');
    expect(link.closest('[data-ground]')).toHaveAttribute('data-ground', 'marigold');
    expect(screen.getByText('Staffroom talk')).toHaveClass('font-serif');
  });
});

describe('the participant’s page', () => {
  it('is Paper inside a frame of the study’s colour, in a researcher’s screen', () => {
    render(<PaperFrame label="What a participant reads">Thank you.</PaperFrame>);
    const region = screen.getByRole('region', { name: 'What a participant reads' });
    expect(region).toHaveAttribute('data-theme', 'paper');
    expect(region).toHaveAttribute('data-surface', 'field');
    expect(screen.getByText('Thank you.')).toHaveAttribute('data-surface', 'sheet');
  });

  it('is Paper on the study’s colour when it is the participant’s own', () => {
    const { container } = render(<ParticipantPage ground="vermilion"><p>Welcome.</p></ParticipantPage>);
    const page = container.firstElementChild!;
    expect(page).toHaveAttribute('data-theme', 'paper');
    expect(page).toHaveAttribute('data-ground', 'vermilion');
    expect(screen.getByText('Welcome.').closest('[data-surface]')).toHaveAttribute('data-surface', 'sheet');
  });
});

describe('a person’s mark and a model’s suggestion, without colour', () => {
  const line = (text: string) => screen.getByText(text).closest('mark');

  it('fills a person’s mark with the marker, leaves a suggestion open, and fills a kept suggestion as a person’s', () => {
    render(
      <p>
        <Mark by={{ kind: 'person', name: 'Ana Silva' }}>hers</Mark>
        <Mark by={{ kind: 'model' }}>suggested</Mark>
        <Mark by={{ kind: 'model', decision: { kind: 'kept', name: 'Ben Okafor' } }}>kept</Mark>
        <Mark by={{ kind: 'model', decision: { kind: 'removed', name: 'Ben Okafor' } }}>removed</Mark>
      </p>
    );
    for (const firm of [line('hers'), line('kept')]) expect(firm).toHaveClass('mark-made');
    expect(line('suggested')).toHaveClass('mark-open');
    expect(line('suggested')).not.toHaveClass('mark-made');
    expect(line('removed')).toBeNull();
  });
});

describe('the rule a study’s colour goes through', () => {
  const INK = parseHex('#111111');
  const WHITE = parseHex('#FFFFFF');
  const NIGHT = parseHex('#0D0D0D');

  it('gives each listed colour a marking ink and nocturnal cloth of its own hue that pass AA on either sheet', () => {
    const LIGHT_INK = parseHex('#F5F5F5');
    for (const hex of Object.values(GROUND_COLOURS)) {
      const mark = parseHex(markOf(hex));
      const cloth = parseHex(nightFieldOf(hex));
      expect(Math.abs(luminance(mark) - MARK_LUMINANCE)).toBeLessThan(0.005);
      expect(Math.abs(luminance(cloth) - NIGHT_FIELD_LUMINANCE)).toBeLessThan(0.003);
      expect(contrast(mark, WHITE)).toBeGreaterThanOrEqual(3);
      expect(contrast(mark, NIGHT)).toBeGreaterThanOrEqual(3);
      expect(contrast(mark, cloth)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(LIGHT_INK, cloth)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(mark, INK)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('makes any colour a researcher picks into a ground with readable type and a mark that passes, by construction', () => {
    let seed = 7;
    const next = () => (seed = (seed * 48271) % 2147483647) % 256;
    for (let index = 0; index < 400; index += 1) {
      const picked = `#${[next(), next(), next()].map((value) => value.toString(16).padStart(2, '0')).join('')}`;
      const { ground, type, mark } = groundFrom(picked);
      expect(contrast(type === 'ink' ? INK : WHITE, parseHex(ground))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(parseHex(mark), WHITE)).toBeGreaterThanOrEqual(3);
      expect(contrast(parseHex(mark), INK)).toBeGreaterThanOrEqual(4.5);
      // Its family: the quote reads on the field, and ink words and the quote read on the wash.
      expect(contrast(parseHex(quoteOn(ground)), parseHex(ground))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(INK, parseHex(washOf(ground)))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(parseHex(deepOf(ground)), parseHex(washOf(ground)))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('hands a project’s new studies every colour before it repeats one', () => {
    const taken: ReturnType<typeof nextGround>[] = [];
    for (let index = 0; index < GROUNDS.length; index += 1) taken.push(nextGround(taken));
    expect(new Set(taken).size).toBe(GROUNDS.length);
    expect(nextGround(taken)).toBe(GROUNDS[0]);
  });
});

describe('which study this is, once its head has scrolled away', () => {
  let observed: ((entries: { isIntersecting: boolean }[]) => void) | null = null;
  afterEach(() => {
    vi.unstubAllGlobals();
    observed = null;
  });

  it('is said in the bar that stays at the top of the window: the study’s name and the place', () => {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          observed = callback;
        }
        observe() {}
        disconnect() {}
      }
    );
    const { container } = render(frame({ place: 'interviews', heading: 'Interview 12' }));
    const bar = container.querySelector('[data-study-bar]')!;
    expect(bar).toHaveAttribute('aria-hidden', 'true');
    expect(bar).toHaveTextContent('');
    act(() => observed?.([{ isIntersecting: false }]));
    expect(bar).toHaveTextContent('Classroom AI, springInterviews');
    act(() => observed?.([{ isIntersecting: true }]));
    expect(bar).toHaveTextContent('');
  });
});

describe('the tool raising its voice', () => {
  it('sets the screen’s one notice as the opposite page, what failed with the error ink at its edge, and a disclosure open', () => {
    render(
      <>
        <Notice tone="error">We couldn’t confirm whether that was saved.</Notice>
        <Notice>Ben Okafor saved version 4.</Notice>
        <Disclosure>This is a practice interview.</Disclosure>
      </>
    );
    const failed = screen.getByText(/couldn’t confirm/);
    const neutral = screen.getByText(/saved version 4/);
    expect(failed).toHaveAttribute('data-surface', 'ink');
    expect(failed).toHaveClass('border-error');
    expect(neutral).toHaveAttribute('data-surface', 'ink');
    expect(neutral).not.toHaveClass('border-error');
    expect(screen.getByRole('note')).not.toHaveAttribute('data-surface');
    expect(screen.getByRole('note')).toHaveClass('border-dashed');
  });

  it('puts the warning sign before a destructive button’s words, and on no other button', () => {
    render(
      <>
        <Button variant="destructive">Delete interview 12</Button>
        <Button variant="primary">Save</Button>
      </>
    );
    expect(screen.getByRole('button', { name: 'Delete interview 12' }).querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Save' }).querySelector('svg')).toBeNull();
  });
});
