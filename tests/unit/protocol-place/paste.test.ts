import { describe, expect, it } from 'vitest';
import { splitGuide, splitConsent } from '@/lib/protocol/paste';

// One pasted document per study language, with the layouts people paste:
// numbered lines, lettered probes, blank-line paragraphs, Windows line ends,
// indentation and a heading that is not a question.
const DOCUMENTS: Record<string, string> = {
  en: '1. Participation is voluntary\nYou may stop at any time.\r\n\r\nYour answers are kept for five years.\n\n\n  Contact: a.silva@uni.edu  ',
  zh: '参与是自愿的。\n\n您可以随时停止。\n您的回答将保存五年。',
  fr: 'La participation est volontaire.\n\n   \nVous pouvez arrêter à tout moment.',
  ja: '参加は任意です。\n\nいつでも中止できます。',
  ko: '참여는 자발적입니다.\n\n언제든지 중단할 수 있습니다.',
  es: 'La participación es voluntaria.\n\nPuedes detenerte en cualquier momento.',
};

const GUIDES: Record<string, string> = {
  en: 'Opening\n1. How did you first use AI in a lesson?\n   a) What did you ask it?\n\nTell me about yesterday\n',
  zh: '您第一次在课堂上使用人工智能是什么时候？\n  - 当时您问了什么？',
  fr: 'Comment avez-vous utilisé l’IA pour la première fois ?\r\nRacontez-moi hier.',
  ja: '最初に授業でAIを使ったのはいつですか？\n昨日のことを教えてください。',
  ko: '처음 수업에서 AI를 사용한 것은 언제입니까?\n어제 이야기를 해 주세요.',
  es: '¿Cuándo usaste la IA por primera vez en clase?\nCuéntame sobre ayer.',
};

/** The non-blank lines of a text, in order, without surrounding spaces. */
const lines = (text: string) => text.split(/\r\n|\r|\n/).map((line) => line.trim()).filter(Boolean);

describe('pasting consent text', () => {
  it.each(Object.entries(DOCUMENTS))('keeps every line of the %s document in source order, unchanged', (_language, document) => {
    const blocks = splitConsent(document);
    expect(blocks.flatMap(lines)).toEqual(lines(document));
  });

  it('makes one block per paragraph and keeps a numbered line where it was pasted', () => {
    expect(splitConsent(DOCUMENTS.en)).toEqual([
      '1. Participation is voluntary\nYou may stop at any time.',
      'Your answers are kept for five years.',
      'Contact: a.silva@uni.edu',
    ]);
  });

  it('gives nothing for blank text', () => {
    expect(splitConsent(' \n\n \r\n')).toEqual([]);
  });
});

describe('pasting an interview guide', () => {
  it.each(Object.entries(GUIDES))('makes one item per line of the %s guide, in source order, unchanged', (_language, guide) => {
    expect(splitGuide(guide)).toEqual(lines(guide));
  });

  it('does not decide which lines are questions: a heading and a probe stay lines like any other', () => {
    expect(splitGuide(GUIDES.en)).toEqual([
      'Opening',
      '1. How did you first use AI in a lesson?',
      'a) What did you ask it?',
      'Tell me about yesterday',
    ]);
  });
});
