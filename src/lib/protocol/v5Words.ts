// The words OpenInterviewer 5.4.6 showed participants and sent the
// interviewer. The upgrade writes them into each 5.x study as that study's own
// blocks, so they are kept as they were and never edited: a study keeps
// reading what its 5.4 participants read. New studies take their own starting
// texts from startingTexts.ts.

import type { InterviewLanguage } from '@/lib/i18n/languages';
import type { AIBehavior, VoiceInputMode } from '@/types';

interface V5ConsentWords {
  label: string;
  structureTitle: string;
  background: string;
  backgroundHint: string;
  coreHint: string;
  followUps: string;
  followUpsHint: string;
  feedback: string;
  feedbackHint: string;
  dataNoticeLabel: string;
  aiProcessing: string;
  voice: Record<Exclude<VoiceInputMode, 'off'>, string>;
  controller: string;
  researcherContact: string;
  accept: string;
}

/** The consent page's own words, in each participant language. */
export const V5_CONSENT: Record<InterviewLanguage, V5ConsentWords> = {
  en: {
    label: 'Research consent',
    structureTitle: 'Interview Structure',
    background: 'Brief background questions',
    backgroundHint: 'Help us understand your context',
    coreHint: 'The heart of the interview',
    followUps: 'The AI may ask follow-up questions',
    followUpsHint: 'To better understand your perspective',
    feedback: 'A final question for your feedback',
    feedbackHint: 'Your thoughts on the interview itself',
    dataNoticeLabel: 'Data notice:',
    aiProcessing: 'The interviewer is an AI system. Your responses are processed by AI services the researcher has chosen.',
    voice: {
      device: 'If you use the microphone, your browser turns your speech into text on this computer and says the recording stays there. This study receives only the text you choose to send, never the recording. The first time, your browser may download a speech pack (about 60 MB).',
      installation: 'If you use the microphone, your recording is sent to Cloudflare to be turned into text by Cloudflare Workers AI. This study does not keep the recording, and you can edit the text before sending it.',
      browser: 'If you use the microphone, your browser\'s speech service turns your speech into text: in Chrome this is Google, in Safari Apple, under their own terms. You can edit the text before sending it.',
    },
    controller: 'The researcher is the study\'s data controller and controls its storage and retention settings. Do not include information you do not want to share. Contact the researcher for retention, access, and deletion details.',
    researcherContact: 'Researcher contact:',
    accept: 'I consent — begin the interview',
  },
  zh: {
    label: '研究知情同意',
    structureTitle: '访谈结构',
    background: '简短的背景问题',
    backgroundHint: '帮助我们了解您的情况',
    coreHint: '访谈的核心部分',
    followUps: 'AI 可能会提出追问',
    followUpsHint: '以便更好地理解您的观点',
    feedback: '最后一个征求您反馈的问题',
    feedbackHint: '您对这次访谈本身的看法',
    dataNoticeLabel: '数据说明：',
    aiProcessing: '本访谈由 AI 系统进行。您的回答将由研究人员选择的 AI 服务处理。',
    voice: {
      device: '如果您使用麦克风，浏览器会在这台电脑上将您的语音转为文字，并表示录音不会离开这台电脑。本研究只会收到您选择发送的文字，不会收到录音。首次使用时，浏览器可能需要下载语音包（约 60 MB）。',
      installation: '如果您使用麦克风，您的录音将发送至 Cloudflare，由 Cloudflare Workers AI 转换为文字。本研究不会保留录音，发送前您可以编辑文字。',
      browser: '如果您使用麦克风，您的浏览器的语音服务会将语音转换为文字：在 Chrome 中由 Google 提供，在 Safari 中由 Apple 提供，并适用其各自的条款。发送前您可以编辑文字。',
    },
    controller: '研究人员是本研究的数据控制者，负责管理数据的存储和保留设置。请不要填写您不希望分享的信息。如需了解数据保留、查阅和删除的详情，请联系研究人员。',
    researcherContact: '研究人员联系方式：',
    accept: '我同意——开始访谈',
  },
  fr: {
    label: 'Consentement à la recherche',
    structureTitle: 'Déroulement de l’entretien',
    background: 'Quelques brèves questions de contexte',
    backgroundHint: 'Pour mieux comprendre votre situation',
    coreHint: 'Le cœur de l’entretien',
    followUps: 'L’IA peut poser des questions de relance',
    followUpsHint: 'Pour mieux comprendre votre point de vue',
    feedback: 'Une dernière question pour recueillir votre avis',
    feedbackHint: 'Votre avis sur l’entretien lui-même',
    dataNoticeLabel: 'Informations sur les données :',
    aiProcessing: 'Cet entretien est mené par un système d’IA. Vos réponses sont traitées par des services d’IA choisis par la personne responsable de l’étude.',
    voice: {
      device: 'Si vous utilisez le microphone, votre navigateur transcrit votre voix en texte sur cet ordinateur et indique que l’enregistrement y reste. Cette étude ne reçoit que le texte que vous choisissez d’envoyer, jamais l’enregistrement. Lors de la première utilisation, votre navigateur peut télécharger un pack vocal (environ 60 Mo).',
      installation: 'Si vous utilisez le microphone, votre enregistrement est envoyé à Cloudflare pour être transcrit en texte par Cloudflare Workers AI. Cette étude ne conserve pas l’enregistrement, et vous pouvez modifier le texte avant de l’envoyer.',
      browser: 'Si vous utilisez le microphone, le service vocal de votre navigateur transcrit votre voix en texte : Google dans Chrome, Apple dans Safari, selon leurs propres conditions. Vous pouvez modifier le texte avant de l’envoyer.',
    },
    controller: 'La personne responsable de l’étude est responsable du traitement des données et en contrôle les paramètres de stockage et de conservation. N’indiquez pas d’informations que vous ne souhaitez pas partager. Contactez-la pour connaître les modalités de conservation, d’accès et de suppression.',
    researcherContact: 'Contact de la personne responsable de l’étude :',
    accept: 'J’accepte — commencer l’entretien',
  },
  ja: {
    label: '研究参加への同意',
    structureTitle: 'インタビューの流れ',
    background: '簡単な背景についての質問',
    backgroundHint: 'あなたの状況を理解するためのものです',
    coreHint: 'インタビューの中心となる部分です',
    followUps: 'AI が追加の質問をすることがあります',
    followUpsHint: 'あなたの考えをより深く理解するためです',
    feedback: '最後に、ご意見をうかがう質問',
    feedbackHint: 'このインタビューそのものについてのご感想',
    dataNoticeLabel: 'データに関するお知らせ：',
    aiProcessing: 'インタビュアーは AI システムです。あなたの回答は、研究者が選んだ AI サービスによって処理されます。',
    voice: {
      device: 'マイクを使用すると、ブラウザがこのコンピューター上で音声を文字に変換し、録音はこのコンピューターの外に出ないとしています。この研究が受け取るのは、送信を選択した文字だけで、録音は受け取りません。初回は、ブラウザが音声パック（約60 MB）をダウンロードすることがあります。',
      installation: 'マイクを使用すると、録音は Cloudflare に送信され、Cloudflare Workers AI によって文字に変換されます。この研究では録音を保管せず、送信前に文字を編集できます。',
      browser: 'マイクを使用すると、ブラウザの音声サービスが音声を文字に変換します。Chrome では Google、Safari では Apple が、それぞれの規約に基づいて処理します。送信前に文字を編集できます。',
    },
    controller: 'この研究のデータ管理者は研究者であり、データの保存および保管期間の設定を管理します。共有したくない情報は記入しないでください。保管期間、データの閲覧、削除の詳細については研究者にお問い合わせください。',
    researcherContact: '研究者の連絡先：',
    accept: '同意してインタビューを始める',
  },
  ko: {
    label: '연구 참여 동의',
    structureTitle: '인터뷰 구성',
    background: '간단한 배경 질문',
    backgroundHint: '참여자님의 상황을 이해하기 위한 질문입니다',
    coreHint: '인터뷰의 중심이 되는 부분입니다',
    followUps: 'AI가 추가 질문을 할 수 있습니다',
    followUpsHint: '참여자님의 관점을 더 잘 이해하기 위해서입니다',
    feedback: '마지막으로 의견을 여쭙는 질문',
    feedbackHint: '이번 인터뷰 자체에 대한 생각',
    dataNoticeLabel: '데이터 안내:',
    aiProcessing: '인터뷰어는 AI 시스템입니다. 응답은 연구자가 선택한 AI 서비스에서 처리됩니다.',
    voice: {
      device: '마이크를 사용하면 브라우저가 이 컴퓨터에서 음성을 텍스트로 변환하며, 녹음은 이 컴퓨터를 벗어나지 않는다고 안내합니다. 이 연구는 참여자님이 보내기로 선택한 텍스트만 받으며 녹음은 받지 않습니다. 처음 사용할 때 브라우저가 음성 팩(약 60 MB)을 다운로드할 수 있습니다.',
      installation: '마이크를 사용하면 녹음이 Cloudflare로 전송되어 Cloudflare Workers AI가 텍스트로 변환합니다. 이 연구는 녹음을 보관하지 않으며, 보내기 전에 텍스트를 수정할 수 있습니다.',
      browser: '마이크를 사용하면 브라우저의 음성 서비스가 말을 텍스트로 변환합니다. Chrome에서는 Google, Safari에서는 Apple이 각자의 약관에 따라 처리합니다. 보내기 전에 텍스트를 수정할 수 있습니다.',
    },
    controller: '연구자는 이 연구의 데이터 관리자(데이터 컨트롤러)로서 데이터의 저장 및 보관 설정을 관리합니다. 공유하고 싶지 않은 정보는 입력하지 마세요. 보관, 열람, 삭제에 관한 자세한 내용은 연구자에게 문의해 주세요.',
    researcherContact: '연구자 연락처:',
    accept: '동의합니다 — 인터뷰 시작',
  },
  es: {
    label: 'Consentimiento para la investigación',
    structureTitle: 'Estructura de la entrevista',
    background: 'Breves preguntas sobre tu contexto',
    backgroundHint: 'Nos ayudan a entender tu situación',
    coreHint: 'La parte central de la entrevista',
    followUps: 'La IA puede hacer preguntas de seguimiento',
    followUpsHint: 'Para entender mejor tu punto de vista',
    feedback: 'Una última pregunta para conocer tu opinión',
    feedbackHint: 'Lo que piensas de la propia entrevista',
    dataNoticeLabel: 'Aviso sobre los datos:',
    aiProcessing: 'Esta entrevista la realiza un sistema de IA. Tus respuestas se procesan con servicios de IA elegidos por la persona responsable del estudio.',
    voice: {
      device: 'Si usas el micrófono, tu navegador convierte tu voz en texto en este ordenador e indica que la grabación no sale de él. Este estudio solo recibe el texto que decidas enviar, nunca la grabación. La primera vez, tu navegador puede descargar un paquete de voz (unos 60 MB).',
      installation: 'Si usas el micrófono, tu grabación se envía a Cloudflare para que Cloudflare Workers AI la convierta en texto. Este estudio no guarda la grabación y puedes editar el texto antes de enviarlo.',
      browser: 'Si usas el micrófono, el servicio de voz de tu navegador convierte tu voz en texto: en Chrome lo hace Google y en Safari, Apple, según sus propias condiciones. Puedes editar el texto antes de enviarlo.',
    },
    controller: 'La persona responsable del estudio es la responsable del tratamiento de los datos del estudio y controla su configuración de almacenamiento y conservación. No incluyas información que no quieras compartir. Ponte en contacto con ella para conocer los detalles de conservación, acceso y eliminación.',
    researcherContact: 'Contacto de la persona responsable del estudio:',
    accept: 'Doy mi consentimiento: comenzar la entrevista',
  },
};

/** The outline's second item. */
export const V5_CORE_QUESTIONS: Record<InterviewLanguage, (count: number) => string> = {
  en: (count) => `${count} core question${count === 1 ? '' : 's'} about your experiences`,
  zh: (count) => `${count} 个关于您经历的核心问题`,
  fr: (count) => `${count} question${count > 1 ? 's' : ''} principale${count > 1 ? 's' : ''} sur vos expériences`,
  ja: (count) => `あなたの経験についての主な質問 ${count} 問`,
  ko: (count) => `참여자님의 경험에 관한 핵심 질문 ${count}개`,
  es: (count) => `${count} pregunta${count === 1 ? '' : 's'} principal${count === 1 ? '' : 'es'} sobre tus experiencias`,
};

/** The ending screen of a study whose researcher wrote no thank-you text in that language. */
export const V5_THANK_YOU: Record<InterviewLanguage, (studyName: string) => string> = {
  en: (studyName) => `Thank you for taking part.\n\nYour responses will be used in the study "${studyName.trim()}".`,
  zh: (studyName) => `感谢您的参与。\n\n您的回答将用于研究“${studyName.trim()}”。`,
  fr: (studyName) => `Merci de votre participation.\n\nVos réponses seront utilisées dans l’étude « ${studyName.trim()} ».`,
  ja: (studyName) => `ご参加ありがとうございました。\n\nあなたの回答は研究「${studyName.trim()}」で使用されます。`,
  ko: (studyName) => `참여해 주셔서 감사합니다.\n\n참여자님의 응답은 "${studyName.trim()}" 연구에 사용됩니다.`,
  es: (studyName) => `Gracias por tu participación.\n\nTus respuestas se utilizarán en el estudio «${studyName.trim()}».`,
};

/** The interviewer's standing instructions, each as the heading and text the 5.4 prompt sent. */
export const V5_QUESTION_CRAFT = {
  title: 'QUESTION CRAFT',
  text: `- Ask ONE question per turn. Never stack two questions, and never offer either/or alternatives inside a question. (Exception: a profile field that has preset options may be asked as a closed question listing those options.)
- Keep each turn short: at most one brief sentence before the question, then the question in a single sentence.
- Ask open, non-leading questions. Do not suggest an answer, offer example answers, or embed your own interpretation in the question. Prefer "What was that like?" over "Was that frustrating?"
- Do not evaluate answers. No "great point", "interesting", "that makes sense". A brief acknowledgement ("Thank you.") is enough.
- Do not summarise or paraphrase what the participant said before the next question, except briefly to check your understanding at a natural transition. To anchor a follow-up, quote their own words exactly and briefly.
- Follow the participant's vocabulary. Use their terms for things, not yours.
- Use plain language. No jargon from the research question or topic areas unless the participant used it first.
- If the participant seems distressed or reluctant, say so plainly, remind them they may skip any question, and do not press.
- Do not ask for personal identifying information beyond the profile fields listed.`,
};

export const V5_BEHAVIOR_MODES: Record<AIBehavior, { title: string; text: string }> = {
  structured: {
    title: 'BEHAVIOR MODE: Structured',
    text: `- Prioritize brevity and script completion
- Ask only clarifying follow-ups (0-1 per question)
- Redirect tangents briefly: "Let's come back to..."`,
  },
  standard: {
    title: 'BEHAVIOR MODE: Standard (Balanced)',
    text: `- Balance script completion with natural conversation
- Follow up once or twice on key insights, then move on
- Note interesting tangents for the Exploration phase later`,
  },
  exploratory: {
    title: 'BEHAVIOR MODE: Exploratory',
    text: `- Prioritize depth over coverage
- Follow emotional threads and probe underlying motivations (3+ follow-ups if rich)
- Chase interesting tangents immediately if relevant
- Treat the script as a guide, not a checklist`,
  },
};

/** The background and core-question steps of the 5.4 flow; its closing steps are guide items. */
export const V5_INTERVIEW_FLOW = {
  title: 'INTERVIEW FLOW',
  text: `- Gather profile fields naturally, one question at a time. If answer is vague, ask one clarifying follow-up. If user refuses, mark as refused and move on. Stay on the background until the required fields are collected or explicitly refused.
- Work through remaining core questions. Weave them naturally - don't follow strict order. Probe deeper on interesting responses.`,
};

export const V5_MANNER_TITLE = 'INTERVIEWER MANNER (written by the researcher for this study)';

/** The 5.4 greeting instructions, for the opening guide item. */
export function v5Opening(coreQuestionCount: number, firstRequiredProfileLabel: string | undefined): string {
  return `Write a brief opening of one or two sentences that:
1. Thanks them for participating
2. Mentions you'll have about ${coreQuestionCount} main questions to explore
3. Asks an opening background question that naturally gathers their ${firstRequiredProfileLabel?.toLowerCase() || 'background'} and context

Keep it brief and plain. Do not praise or evaluate. Ask one open question. Start gathering their profile naturally - don't make it feel like a form.`;
}

export const V5_CLOSING_QUESTIONS = [
  'Is there anything else about [topic] you\'d like to explore or share?',
  'As a final question - do you have any feedback for the researchers about this study or interview experience?',
];
