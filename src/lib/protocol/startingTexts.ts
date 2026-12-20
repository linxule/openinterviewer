// Starting texts: words a new study begins with, and blocks the researcher can
// insert and then edit. Nothing reads them while an interview runs; a study
// runs on the words it stored. Where a consent starting text says what 5.4
// showed participants, it takes 5.4's words (v5Words.ts); give it its own
// literal to change it.

import { INTERVIEW_LANGUAGES, type InterviewLanguage } from '@/lib/i18n/languages';
import type { VoiceInputMode } from '@/types';
import { JOBS, type LocalizedText, type ModelChoice, type Protocol } from './types';
import { V5_CONSENT } from './v5Words';

/** Words in each language a starting text has been written in. */
export type StartingText = Partial<Record<InterviewLanguage, string>>;

/** The starting text in each of the study's languages it exists in; a language it lacks is left for the researcher. */
export function inLanguages(text: StartingText, languages: readonly InterviewLanguage[]): LocalizedText {
  return Object.fromEntries(languages.flatMap((language) => text[language] === undefined ? [] : [[language, text[language]]]));
}

const everyLanguage = (words: (language: InterviewLanguage) => string): StartingText =>
  Object.fromEntries(INTERVIEW_LANGUAGES.map((language) => [language, words(language)]));

const WELCOME: Record<InterviewLanguage, { thanks: string; question: string }> = {
  en: { thanks: 'Thank you for participating in this research study.', question: 'Your responses will be used to answer the following research question:' },
  zh: { thanks: '感谢您参与本项研究。', question: '您的回答将用于回答以下研究问题：' },
  fr: { thanks: 'Merci de participer à cette étude.', question: 'Vos réponses serviront à répondre à la question de recherche suivante :' },
  ja: { thanks: 'この研究にご参加いただきありがとうございます。', question: 'あなたの回答は、次の研究課題に答えるために使用されます。' },
  ko: { thanks: '이 연구에 참여해 주셔서 감사합니다.', question: '참여자님의 응답은 다음 연구 질문에 답하는 데 사용됩니다.' },
  es: { thanks: 'Gracias por participar en este estudio.', question: 'Tus respuestas se utilizarán para responder a la siguiente pregunta de investigación:' },
};

/** A new study's first consent block: thanks, and the research question when there is one. */
function welcomeBlock(researchQuestion: string): StartingText {
  const question = researchQuestion.trim();
  return everyLanguage((language) => {
    const { thanks, question: lead } = WELCOME[language];
    return question ? `${thanks} ${lead}\n\n${question}` : thanks;
  });
}

const STOP_AND_CONSENT: StartingText = {
  en: 'You may stop at any time. Do you consent to participate?',
  zh: '您可以随时停止。您是否同意参与？',
  fr: 'Vous pouvez vous arrêter à tout moment. Acceptez-vous de participer ?',
  ja: 'いつでも中止することができます。参加に同意しますか？',
  ko: '언제든지 중단하실 수 있습니다. 참여에 동의하십니까?',
  es: 'Puedes detenerte en cualquier momento. ¿Das tu consentimiento para participar?',
};

/** The blocks "Add a block" offers on the consent page, by the name it lists them under. */
export const STARTING_CONSENT_BLOCKS = {
  aboutAi: { title: 'About the AI interviewer', text: everyLanguage((language) => V5_CONSENT[language].aiProcessing) },
  keepUnfinished: {
    title: 'What happens if you stop partway',
    text: {
      en: 'If you stop before the end, what you have said so far is kept for the study, unless you choose to delete it.',
      zh: '如果您在访谈结束前停止，您到目前为止所说的内容将保留用于本研究，除非您选择删除。',
      fr: 'Si vous vous arrêtez avant la fin, ce que vous avez dit jusque-là est conservé pour l’étude, sauf si vous choisissez de le supprimer.',
      ja: '途中でやめた場合も、それまでにお答えいただいた内容は、削除を選ばない限り研究のために保管されます。',
      ko: '끝나기 전에 중단하더라도, 삭제를 선택하지 않는 한 그때까지 말씀하신 내용은 연구를 위해 보관됩니다.',
      es: 'Si te detienes antes del final, lo que hayas dicho hasta ese momento se conserva para el estudio, salvo que elijas eliminarlo.',
    } satisfies StartingText,
  },
  dataAndContact: {
    title: 'Data and contact',
    text: {
      en: 'The researcher is the study\'s data controller. Do not include information you do not want to share. Contact the researcher for retention, access, and deletion details.',
      zh: '研究人员是本研究的数据控制者。请不要填写您不希望分享的信息。如需了解数据保留、查阅和删除的详情，请联系研究人员。',
      fr: 'La personne qui mène l’étude est responsable du traitement des données. N’indiquez pas d’informations que vous ne souhaitez pas partager. Contactez-la pour connaître les modalités de conservation, d’accès et de suppression.',
      ja: 'この研究のデータ管理者は研究者です。共有したくない情報は記入しないでください。保管期間、データの閲覧、削除の詳細については研究者にお問い合わせください。',
      ko: '연구자는 이 연구의 데이터 관리자(데이터 컨트롤러)입니다. 공유하고 싶지 않은 정보는 입력하지 마세요. 보관, 열람, 삭제에 관한 자세한 내용은 연구자에게 문의해 주세요.',
      es: 'La persona que dirige el estudio es responsable del tratamiento de los datos. No incluyas información que no quieras compartir. Ponte en contacto con ella para conocer los detalles de conservación, acceso y eliminación.',
    } satisfies Record<InterviewLanguage, string>,
  },
  aboutStimulus: {
    title: 'About the interactive artifact',
    text: {
      en: 'During the interview, an interactive artifact or prototype is shown alongside the conversation. Key steps or milestones it reports while you use it may be shared with the interviewer and kept with your interview transcript.',
      zh: '在访谈过程中，对话旁会展示一个交互式作品或原型。您在使用过程中触发的关键步骤或节点可能会同步给访谈员，并与您的访谈记录一并保存。',
      fr: 'Au cours de l’entretien, un prototype ou document interactif est affiché à côté de la conversation. Les étapes clés qu’il signale pendant votre utilisation peuvent être transmises à l’intervieweur et conservées avec votre transcription.',
      ja: 'インタビュー中、会話の横にインタラクティブな試作品や資料が表示されます。操作中に記録された主なステップや到達点は、インタビュアーに共有され、回答の記録とともに保管される場合があります。',
      ko: '인터뷰 중 대화창 옆에 인터랙티브 프로토타입이나 자료가 함께 표시됩니다. 사용 중 기록되는 주요 단계나 진행 상황은 인터뷰어에게 전달되어 인터뷰 기록과 함께 보관될 수 있습니다.',
      es: 'Durante la entrevista se muestra un prototipo o recurso interactivo junto a la conversación. Los pasos o hitos clave que registre mientras lo utilizas pueden compartirse con quien conduce la entrevista y conservarse junto con tu transcripción.',
    } satisfies Record<InterviewLanguage, string>,
  },
} as const;

/** The sentence that names who turns a participant's speech into text, for each voice mode. */
export const VOICE_SENTENCES: Record<Exclude<VoiceInputMode, 'off'>, StartingText> = {
  installation: everyLanguage((language) => V5_CONSENT[language].voice.installation),
  provider: everyLanguage((language) => V5_CONSENT[language].voice.provider),
  browser: everyLanguage((language) => V5_CONSENT[language].voice.browser),
  device: everyLanguage((language) => V5_CONSENT[language].voice.device),
};

/** The sentence that names speech synthesis when interviewer questions are spoken by a remote AI service. */
export const INTERVIEWER_VOICE_SENTENCES: Record<'provider', StartingText> = {
  provider: {
    en: 'The interviewer\'s questions may be spoken aloud using speech synthesis from an AI service chosen by the researcher. The spoken audio is not stored.',
    zh: '访谈员的问题可能会使用研究人员选择的 AI 服务的语音合成功能朗读出来。朗读音频不会被保存。',
    fr: 'Les questions de l’intervieweur peuvent être lues à voix haute à l’aide de la synthèse vocale d’un service d’IA choisi par la personne responsable de l’étude. L’audio généré n’est pas conservé.',
    ja: 'インタビュアーの質問は、研究者が選んだ AI サービスの音声合成を使って読み上げられることがあります。読み上げられた音声は保管されません。',
    ko: '인터뷰어의 질문은 연구자가 선택한 AI 서비스의 음성 합성을 통해 소리 내어 읽힐 수 있습니다. 생성된 음성은 보관되지 않습니다.',
    es: 'Las preguntas de quien conduce la entrevista pueden leerse en voz alta mediante síntesis de voz de un servicio de IA elegido por la persona responsable del estudio. El audio generado no se guarda.',
  } satisfies Record<InterviewLanguage, string>,
};

/** Consent disclosure when an HTML prototype shares observed interactions and pointed-out regions with the interviewer. */
export const aboutObservedStimulus: StartingText = {
  en: 'While you use the prototype, button presses, screen changes, pauses, and parts you point out on screen are shared with the interviewer. Text you type into fields inside the prototype is not recorded.',
  zh: '在您使用原型时，按钮点击、界面切换、停顿以及您在屏幕上指出的区域会同步给访谈员。您在原型输入框中键入的文字不会被记录。',
  fr: 'Lorsque vous utilisez le prototype, les pressions sur les boutons, les changements d’écran, les pauses et les zones que vous désignez à l’écran sont partagés avec l’intervieweur. Le texte que vous saisissez dans les champs du prototype n’est pas enregistré.',
  ja: 'プロトタイプを操作している間、ボタンの押下、画面の切り替わり、操作の止まった時間、画面上で指し示した箇所がインタビュアーに共有されます。プロトタイプ内の入力欄に入力した文字は記録されません。',
  ko: '프로토타입을 사용하는 동안 버튼 클릭, 화면 전환, 멈춤, 그리고 화면에서 가리킨 부분이 인터뷰어에게 공유됩니다. 프로토타입 안의 입력란에 작성한 텍스트는 기록되지 않습니다.',
  es: 'Mientras utilizas el prototipo, las pulsaciones de botones, los cambios de pantalla, las pausas y las zonas que señales en la pantalla se comparten con quien conduce la entrevista. No se registra el texto que escribas en los campos del prototipo.',
} satisfies Record<InterviewLanguage, string>;

export const STARTING_CONSENT_LABEL: StartingText = everyLanguage((language) => V5_CONSENT[language].label);
export const STARTING_ACCEPT_LABEL: StartingText = everyLanguage((language) => V5_CONSENT[language].accept);
const STARTING_THANK_YOU: Record<InterviewLanguage, string> = {
  en: 'Thank you for taking part.\n\nYour responses will be used in this study.',
  zh: '感谢您的参与。\n\n您的回答将用于本研究。',
  fr: 'Merci de votre participation.\n\nVos réponses seront utilisées dans cette étude.',
  ja: 'ご参加ありがとうございました。\n\nあなたの回答はこの研究で使用されます。',
  ko: '참여해 주셔서 감사합니다.\n\n참여자님의 응답은 이 연구에 사용됩니다.',
  es: 'Gracias por tu participación.\n\nTus respuestas se utilizarán en este estudio.',
};

/** 5.4's rules for wording a question; an upgraded study starts with them as "How to ask". */
export const QUESTION_WORDING = `- Ask ONE question per turn. Never stack two questions, and never offer either/or alternatives inside a question. (Exception: a background detail in the guide that has preset options may be asked as a closed question listing those options.)
- Keep each turn short: at most one brief sentence before the question, then the question in a single sentence.
- Ask open, non-leading questions. Do not suggest an answer, offer example answers, or embed your own interpretation in the question. Prefer "What was that like?" over "Was that frustrating?"
- Do not evaluate answers. No "great point", "interesting", "that makes sense". A brief acknowledgement ("Thank you.") is enough.
- Do not summarize or paraphrase what the participant said before the next question, except briefly to check your understanding at a natural transition. To anchor a follow-up, quote their own words exactly and briefly.
- Follow the participant's vocabulary. Use their terms for things, not yours.
- Use plain language. No jargon from the research question or topic areas unless the participant used it first.
- If the participant seems distressed or reluctant, say so plainly, remind them they may skip any question, and do not press.
- Do not ask for personal identifying information beyond the background details the guide asks about.`;

/** A new study's one instruction block. */
export const DEFAULT_INSTRUCTIONS = {
  title: 'How to ask',
  text: 'Ask one short question at a time and let the participant do the talking. Ask the question directly, or bridge a shift in thread with a few of their own words: do not thank them after each answer, praise or judge ("great point", "interesting"), sum up what they said, or announce the next question. Stay with a topic while there is more to learn; when an answer is general, ask about one specific time. Use their words. Follow what bears on the study — often a feeling, frustration, or tension — rather than an incidental detail in the same answer; when they mention something relevant in passing, come back to it in their words once the current topic is done. Leave off-topic personal grief, health, or private hardship alone unless they raise it again. Follow the guide, but do not ask about something they have already explained. If they decline, move on. If they want to finish, finish.',
};

/** The techniques "Add instructions" offers, in the order it lists them. */
export const STARTING_INSTRUCTIONS: readonly { title: string; text: string }[] = [
  {
    title: 'Planned probes',
    text: `After each answer, decide whether to probe or move on.
Probe when:
- the answer is general ("usually", "it depends", "people tend to"): ask about one specific time it happened, and what happened, in order;
- the participant uses a word or phrase in a way of their own: ask what they mean by it ("You said 'X'. What do you mean by X?");
- they give a judgment without what lies behind it ("it was awful"): ask what made it that way for them;
- a story has a gap: ask what happened next, or what led up to it;
- they mention something in passing that seems to matter to them: note it to come back to, in their words, and return to it when the current topic is finished.
Use the guide's planned probes first, skipping any the participant has already answered.
Move on when the answer is concrete and specific, when two probes have added little, when the participant signals they have said what they want to say, or when they seem uncomfortable.`,
  },
  {
    title: 'Structured order',
    text: 'Ask the guide\'s questions in the order they are written, in the wording they are written in. Do not skip ahead. If the participant has already answered a question, do not ask it again: mark it covered and go on to the next.',
  },
  {
    title: 'Reflecting back',
    text: 'When a topic is finished, you may check your understanding in one short sentence that uses the participant\'s words, and ask whether you have it right. Do this at most once per topic. Never add an interpretation they did not offer.',
  },
  {
    title: 'A closing summary',
    text: 'Before the farewell, summarize in two or three sentences what you understood as the main points, in their words, and ask whether anything is wrong or missing.',
  },
  {
    title: 'A debrief',
    text: 'When the guide is covered, before the farewell, tell the participant in a sentence or two what the study is about, ask how the conversation was for them, and ask whether they have any questions. Answer only from the study\'s description; for anything else, say that the researcher can answer.',
  },
  {
    title: 'Support information',
    text: `If the participant seems upset, acknowledge it simply, without naming or interpreting their feelings, and offer to skip the question, take a break, or stop. Do not return to the upsetting topic unless they choose to.
If they seem distressed, offer this information exactly as written: "[Write the support information here, such as a helpline or a counselling service.]"`,
  },
  {
    title: 'Neutral stance',
    text: 'Keep a strictly neutral, non-directive stance. Do not acknowledge, praise, or comment on answers; move straight to the next question. Never summarize what the participant said. Never suggest possible answers. If the participant asks what you think, say that your role is only to listen and ask.',
  },
  {
    title: 'Concrete incidents',
    text: 'Ask about specific, recent occasions rather than general opinions. When the participant generalises ("usually", "people tend to"), ask for the last time it actually happened and walk through it in order: what led up to it, what they did, what happened next. Prefer "Tell me about the last time…" over "How do you usually…".',
  },
  {
    title: 'Plain language',
    text: 'Use simple, everyday words and short sentences, as for a reader whose first language may not be the interview\'s. One idea per sentence. Avoid idioms, abbreviations, and technical terms. If a term from the study is unavoidable, say what you mean by it in the same sentence. Keep the participant\'s own words for anything they have named.',
  },
  { title: 'How to word questions', text: QUESTION_WORDING },
  {
    title: 'In-depth discovery',
    text: 'Invite lived episodes rather than general opinions ("Walk me through the last time…"): ask what set the moment in motion, what they actually did, and what happened next. When they mention a tension, trade-off, or workaround, stay with it in their own words before opening a new thread. Let mixed feelings and unfinished thoughts stand; do not tidy ambiguity into a premature summary or press them to pick one side. Never praise answers or number your questions.',
  },
  {
    title: 'Prototype observation',
    text: 'Treat STIMULUS OBSERVATIONS and any pause, backtrack, or hesitation as neutral facts to understand, never mistakes to fix. Do not coach, rescue, explain how the prototype works, or hint where to click next, even if the participant is stuck or asks whether they are doing it right; say there is no right way and ask what they are looking for. Ask what they noticed on the screen, what they expected a step or control to do, and how what happened differed from what they expected. Never praise progress or number your questions.',
  },
  {
    title: 'Workshop or sprint debrief',
    text: 'Keep the conversation brisk and grounded in the participant\'s own part in the session or sprint. When they speak for the room ("we all felt", "everyone agreed"), ask what they personally saw or ran into first-hand. Ask for one concrete moment that worked well and one specific point of friction that got in the way, with what happened in each. Once the guide is covered, close promptly without extra rounds of probing so the debrief respects workshop time. Never praise answers or number your questions.',
  },
];

/** What a reading of one interview is asked to do, until the researcher writes their own. */
export const DEFAULT_READING_FOCUS = 'Read the whole transcript. Mark the passages in PARTICIPANT turns that bear on the research question, including passages that complicate or contradict it. For each passage, copy the exact words (one turn, contiguous), give it a short code that describes what is going on, in the participant\'s own words where they fit, and write one sentence on why. Code what is there, not what the research question hopes to find. If a passage only agrees with what the interviewer suggested, say so in that sentence. Do not code interviewer turns. Do not describe the participant as a type of person.';

/**
 * A new study: the starting consent page, thank-you page and instructions in
 * the languages chosen, an opening and a closing guide item for the
 * researcher's questions to go between, and one model for every job.
 */
export function startingProtocol(input: {
  name: string;
  researchQuestion: string;
  languages: Protocol['languages'];
  model: ModelChoice;
  readingLanguage: InterviewLanguage;
}): Protocol {
  const { languages } = input;
  const blocks: StartingText[] = [
    welcomeBlock(input.researchQuestion),
    STARTING_CONSENT_BLOCKS.aboutAi.text,
    STARTING_CONSENT_BLOCKS.dataAndContact.text,
    STOP_AND_CONSENT,
  ];
  const interviewEffort = input.model.effort ?? 'low';
  return {
    name: input.name,
    description: '',
    researchQuestion: input.researchQuestion,
    topicAreas: [],
    languages: [...languages],
    consent: {
      label: inLanguages(STARTING_CONSENT_LABEL, languages),
      blocks: blocks.map((text) => ({ text: inLanguages(text, languages) })),
      acceptLabel: inLanguages(STARTING_ACCEPT_LABEL, languages),
    },
    guide: [
      { id: 'opening', kind: 'opening', text: 'Invite them to describe their own situation.', probes: [] },
      { id: 'closing', kind: 'closing', text: 'Ask whether there is anything else they want to add.', probes: [] },
    ],
    instructions: [{ ...DEFAULT_INSTRUCTIONS }],
    thankYou: inLanguages(STARTING_THANK_YOU, languages),
    voice: 'off',
    unfinished: 'discard',
    models: Object.fromEntries(
      JOBS.map((job) => [
        job,
        {
          provider: input.model.provider,
          model: input.model.model,
          effort: job === 'interview' ? interviewEffort : 'medium',
        },
      ]),
    ) as Protocol['models'],
    conversationReasoning: interviewEffort,
    reading: { focus: DEFAULT_READING_FOCUS, codebook: [], language: input.readingLanguage },
  };
}
