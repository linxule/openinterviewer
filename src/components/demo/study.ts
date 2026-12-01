import { LANGUAGE_NATIVE_NAMES, LANGUAGE_TAGS } from '@/lib/i18n/languages';
import type { Ground } from '@/lib/protocol/ground';

export const DEMO_STUDY_ID = 'demo-study-reading-lists';
export const DEMO_RESEARCHER = 'Ana Silva';
export const DEMO_PROJECT = 'Reading habits project';
export const DEMO_DATE = Date.UTC(2026, 11, 1, 10, 30);

const LANGUAGES = ['en', 'es', 'zh'] as const;
export type DemoLanguage = (typeof LANGUAGES)[number];

export const LANGUAGE_CHOICES = LANGUAGES.map((language) => ({
  value: language,
  label: language === 'zh' ? '中文' : LANGUAGE_NATIVE_NAMES[language],
  lang: LANGUAGE_TAGS[language],
}));

export const CONSENT_LABELS = { en: 'Consent to take part', es: 'Consentimiento', zh: '参与同意' };
export const THANK_YOU_HEADINGS = { en: 'Thank you', es: 'Gracias', zh: '谢谢' };

export const TOPIC_GUIDE = [
  'Think about the last article you saved but did not finish. What made you save it?',
  'When you came back, what got in the way?',
  'What would help you decide whether to read it?',
] as const;

interface ConsentWords {
  clauses: readonly string[];
  acceptLabel: string;
}

interface ModelSetting {
  name: string;
  reasoning: 'low' | 'medium';
}

export interface DemoProtocol {
  name: string;
  ground: Ground;
  researchQuestion: string;
  languages: readonly DemoLanguage[];
  consent: Record<DemoLanguage, ConsentWords>;
  topicGuide: readonly string[];
  instructions: string;
  thankYou: Record<DemoLanguage, string>;
  codebook: readonly string[];
  models: { interview: ModelSetting; readingAndComparison: ModelSetting };
  voice: 'Off';
}

const MODEL = 'gemini-4-hydrogen';

export const INITIAL_PROTOCOL: DemoProtocol = {
  name: 'Reading lists people actually return to',
  ground: 'teal',
  researchQuestion: 'Why do people save articles they intend to read but rarely revisit?',
  languages: LANGUAGES,
  consent: {
    en: {
      clauses: [
        'This study asks why people save articles and what happens when they return to them.',
        'Taking part is your choice. You can finish at any time or leave and delete your answers.',
        'In this demo, your choices stay in this tab. The demo sends nothing and clears when you refresh.',
      ],
      acceptLabel: 'I agree — start interview',
    },
    es: {
      clauses: [
        'Este estudio pregunta por qué guardamos artículos y qué ocurre cuando volvemos a ellos.',
        'Participar es tu decisión. Puedes terminar en cualquier momento o salir y borrar tus respuestas.',
        'En esta demostración, tus elecciones se quedan en esta pestaña. No se envían y se borran al recargar la página.',
      ],
      acceptLabel: 'Acepto — iniciar la entrevista',
    },
    zh: {
      clauses: [
        '本研究想了解人们为什么收藏文章，以及再次打开文章时会发生什么。',
        '是否参加由你决定。你可以随时结束访谈，也可以退出并删除回答。',
        '在此演示中，你的选择只保留在当前标签页，不会发送给任何人。刷新页面后，选择将被清除。',
      ],
      acceptLabel: '我同意，开始访谈',
    },
  },
  topicGuide: TOPIC_GUIDE,
  instructions: 'Ask about one saved article. Follow what the participant says before moving on. Ask one question at a time.',
  thankYou: {
    en: 'Thank you for sharing how you decide what to read and what to leave behind.',
    es: 'Gracias por contarnos cómo decides qué leer y qué dejar para otro momento.',
    zh: '感谢你分享自己如何决定读哪些文章、放下哪些文章。',
  },
  codebook: [
    'Re-entry cost',
    'Borrowed obligation',
    'Backlog drift',
    'Context at save',
    'Permission to let go',
    'Quiet expiry',
  ],
  models: {
    interview: { name: MODEL, reasoning: 'low' },
    readingAndComparison: { name: MODEL, reasoning: 'medium' },
  },
  voice: 'Off',
};
