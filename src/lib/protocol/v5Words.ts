// The words the released OpenInterviewer 5.4.8 consent page showed
// participants (tag v5.4.8: Consent.tsx and its message tables). The upgrade
// writes them into each 5.x study as that study's own blocks, so they are kept
// as they were and never edited. tests/unit/protocol/v548 checks them against
// the tag. New studies take their own starting texts from startingTexts.ts.

import type { InterviewLanguage } from '@/lib/i18n/languages';
import type { AIProviderType, VoiceInputMode } from '@/types';

interface V5ConsentWords {
  /** Not on the released page: the starting text "About the AI interviewer" reads it from here. */
  aiProcessing: string;
  label: string;
  structureTitle: string;
  background: string;
  backgroundHint: string;
  coreQuestions: (count: number) => string;
  coreHint: string;
  followUps: string;
  followUpsHint: string;
  feedback: string;
  feedbackHint: string;
  dataNoticeLabel: string;
  /** How responses reach the provider, by the installation's transport. */
  transport: {
    cloudflareGatewayOpenRouter: string;
    cloudflareGateway: (provider: string) => string;
    vercelGateway: (provider: string) => string;
    directOpenRouter: string;
    direct: (provider: string) => string;
  };
  /** The study's promise about its provider and model, when it made one. */
  commitment: {
    fixedOpenRouter: (model: string) => string;
    fixed: (model: string, provider: string) => string;
    mayChange: string;
  };
  voice: Record<Exclude<VoiceInputMode, 'off'>, string>;
  controller: string;
  researcherContact: string;
  accept: string;
}

/** The consent page's own words, in each participant language. */
export const V5_CONSENT: Record<InterviewLanguage, V5ConsentWords> = {
  en: {
    aiProcessing: 'The interviewer is an AI system. Your responses are processed by AI services the researcher has chosen.',
    label: 'Research consent',
    structureTitle: 'Interview Structure',
    background: 'Brief background questions',
    backgroundHint: 'Help us understand your context',
    coreQuestions: (count) => `${count} core question${count === 1 ? '' : 's'} about your experiences`,
    coreHint: 'The heart of the interview',
    followUps: 'The AI may ask follow-up questions',
    followUpsHint: 'To better understand your perspective',
    feedback: 'A final question for your feedback',
    feedbackHint: 'Your thoughts on the interview itself',
    dataNoticeLabel: 'Data notice:',
    transport: {
      cloudflareGatewayOpenRouter: 'Your responses are sent through Cloudflare AI Gateway, a relay operated by Cloudflare (which also hosts this study), to OpenRouter and a ZDR-compatible upstream inference provider selected for that model. The relay is configured not to log or cache your responses. Cloudflare may process them outside the EU.',
      cloudflareGateway: (provider) => `Your responses are sent to ${provider} through Cloudflare AI Gateway, a relay operated by Cloudflare, which also hosts this study. The relay is configured not to log or cache your responses and does not send them to any other provider. Cloudflare may process them outside the EU.`,
      vercelGateway: (provider) => `Your responses are sent through Vercel AI Gateway to ${provider}. Routing is pinned to that provider and model fallback is disabled.`,
      directOpenRouter: 'Your responses are sent to OpenRouter and a ZDR-compatible upstream inference provider selected for that model.',
      direct: (provider) => `Your responses are sent to ${provider}.`,
    },
    commitment: {
      fixedOpenRouter: (model) => `The interview and any later analysis of your responses use ${model} through OpenRouter; the study does not switch them to another AI service or model. OpenRouter may use a different ZDR-compatible upstream provider for each request.`,
      fixed: (model, provider) => `The interview and any later analysis of your responses use ${model} (${provider}); the study does not switch them to another AI provider or model.`,
      mayChange: 'The researcher may later analyze your responses with a different AI provider or model.',
    },
    voice: {
      device: 'If you use the microphone, your browser turns your speech into text on this computer and says the recording stays there. This study receives only the text you choose to send, never the recording. The first time, your browser may download a speech pack (about 60 MB).',
      installation: 'If you use the microphone, your recording is sent to Cloudflare to be turned into text by Cloudflare Workers AI. This study does not keep the recording, and you can edit the text before sending it.',
      provider: 'If you use the microphone, your audio recording is sent to the AI provider chosen for this study to turn it into text in the answer box. It is not stored as audio, and you can edit the text before sending it.',
      browser: 'If you use the microphone, your browser\'s speech service turns your speech into text: in Chrome this is Google, in Safari Apple, under their own terms. You can edit the text before sending it.',
    },
    controller: 'The researcher is the study\'s data controller and controls its storage and retention settings. Do not include information you do not want to share. Contact the researcher for retention, access, and deletion details.',
    researcherContact: 'Researcher contact:',
    accept: 'I consent — begin the interview',
  },
  zh: {
    aiProcessing: '本访谈由 AI 系统进行。您的回答将由研究人员选择的 AI 服务处理。',
    label: '研究知情同意',
    structureTitle: '访谈结构',
    background: '简短的背景问题',
    backgroundHint: '帮助我们了解您的情况',
    coreQuestions: (count) => `${count} 个关于您经历的核心问题`,
    coreHint: '访谈的核心部分',
    followUps: 'AI 可能会提出追问',
    followUpsHint: '以便更好地理解您的观点',
    feedback: '最后一个征求您反馈的问题',
    feedbackHint: '您对这次访谈本身的看法',
    dataNoticeLabel: '数据说明：',
    transport: {
      cloudflareGatewayOpenRouter: '您的回答将通过 Cloudflare AI Gateway 发送至 OpenRouter，以及为该模型选定的一家兼容零数据保留（ZDR）的上游推理服务商。Cloudflare AI Gateway 是由 Cloudflare 运营的中转服务（本研究也由 Cloudflare 托管），已设置为不记录、不缓存您的回答。Cloudflare 可能在欧盟以外处理这些回答。',
      cloudflareGateway: (provider) => `您的回答将通过 Cloudflare AI Gateway 发送至 ${provider}。Cloudflare AI Gateway 是由 Cloudflare 运营的中转服务，本研究也由 Cloudflare 托管。该中转服务已设置为不记录、不缓存您的回答，也不会将其发送给任何其他服务商。Cloudflare 可能在欧盟以外处理这些回答。`,
      vercelGateway: (provider) => `您的回答将通过 Vercel AI Gateway 发送至 ${provider}。路由固定指向该服务商，并已关闭模型备用切换。`,
      directOpenRouter: '您的回答将发送至 OpenRouter，以及为该模型选定的一家兼容零数据保留（ZDR）的上游推理服务商。',
      direct: (provider) => `您的回答将发送至 ${provider}。`,
    },
    commitment: {
      fixedOpenRouter: (model) => `访谈及之后对您回答的任何分析都通过 OpenRouter 使用 ${model}；本研究不会改用其他 AI 服务或模型。OpenRouter 可能会为每次请求选用不同的、兼容零数据保留（ZDR）的上游服务商。`,
      fixed: (model, provider) => `访谈及之后对您回答的任何分析都使用 ${model}（${provider}）；本研究不会改用其他 AI 服务商或模型。`,
      mayChange: '研究人员之后可能会使用其他 AI 服务商或模型分析您的回答。',
    },
    voice: {
      device: '如果您使用麦克风，浏览器会在这台电脑上将您的语音转为文字，并表示录音不会离开这台电脑。本研究只会收到您选择发送的文字，不会收到录音。首次使用时，浏览器可能需要下载语音包（约 60 MB）。',
      installation: '如果您使用麦克风，您的录音将发送至 Cloudflare，由 Cloudflare Workers AI 转换为文字。本研究不会保留录音，发送前您可以编辑文字。',
      provider: '如果您使用麦克风，您的语音录音将发送至本研究选择的 AI 服务商，转换为回答框中的文字。录音不会被保存为音频，发送前您可以编辑文字。',
      browser: '如果您使用麦克风，您的浏览器的语音服务会将语音转换为文字：在 Chrome 中由 Google 提供，在 Safari 中由 Apple 提供，并适用其各自的条款。发送前您可以编辑文字。',
    },
    controller: '研究人员是本研究的数据控制者，负责管理数据的存储和保留设置。请不要填写您不希望分享的信息。如需了解数据保留、查阅和删除的详情，请联系研究人员。',
    researcherContact: '研究人员联系方式：',
    accept: '我同意——开始访谈',
  },
  fr: {
    aiProcessing: 'Cet entretien est mené par un système d’IA. Vos réponses sont traitées par des services d’IA choisis par la personne responsable de l’étude.',
    label: 'Consentement à la recherche',
    structureTitle: 'Déroulement de l’entretien',
    background: 'Quelques brèves questions de contexte',
    backgroundHint: 'Pour mieux comprendre votre situation',
    coreQuestions: (count) => `${count} question${count > 1 ? 's' : ''} principale${count > 1 ? 's' : ''} sur vos expériences`,
    coreHint: 'Le cœur de l’entretien',
    followUps: 'L’IA peut poser des questions de relance',
    followUpsHint: 'Pour mieux comprendre votre point de vue',
    feedback: 'Une dernière question pour recueillir votre avis',
    feedbackHint: 'Votre avis sur l’entretien lui-même',
    dataNoticeLabel: 'Informations sur les données :',
    transport: {
      cloudflareGatewayOpenRouter: 'Vos réponses sont transmises via Cloudflare AI Gateway, un relais exploité par Cloudflare (qui héberge également cette étude), à OpenRouter et à un fournisseur d’inférence en amont compatible ZDR (zéro conservation des données) sélectionné pour ce modèle. Le relais est configuré pour ne pas journaliser ni mettre en cache vos réponses. Cloudflare peut les traiter en dehors de l’UE.',
      cloudflareGateway: (provider) => `Vos réponses sont transmises à ${provider} via Cloudflare AI Gateway, un relais exploité par Cloudflare, qui héberge également cette étude. Le relais est configuré pour ne pas journaliser ni mettre en cache vos réponses et ne les transmet à aucun autre fournisseur. Cloudflare peut les traiter en dehors de l’UE.`,
      vercelGateway: (provider) => `Vos réponses sont transmises via Vercel AI Gateway à ${provider}. Le routage est fixé sur ce fournisseur et le basculement vers un autre modèle est désactivé.`,
      directOpenRouter: 'Vos réponses sont transmises à OpenRouter et à un fournisseur d’inférence en amont compatible ZDR (zéro conservation des données) sélectionné pour ce modèle.',
      direct: (provider) => `Vos réponses sont transmises à ${provider}.`,
    },
    commitment: {
      fixedOpenRouter: (model) => `L’entretien et toute analyse ultérieure de vos réponses utilisent ${model} via OpenRouter ; l’étude ne les fait pas passer à un autre service ou modèle d’IA. OpenRouter peut utiliser un fournisseur en amont compatible ZDR différent pour chaque requête.`,
      fixed: (model, provider) => `L’entretien et toute analyse ultérieure de vos réponses utilisent ${model} (${provider}) ; l’étude ne les fait pas passer à un autre fournisseur ou modèle d’IA.`,
      mayChange: 'La personne responsable de l’étude peut analyser ultérieurement vos réponses avec un autre fournisseur ou modèle d’IA.',
    },
    voice: {
      device: 'Si vous utilisez le microphone, votre navigateur transcrit votre voix en texte sur cet ordinateur et indique que l’enregistrement y reste. Cette étude ne reçoit que le texte que vous choisissez d’envoyer, jamais l’enregistrement. Lors de la première utilisation, votre navigateur peut télécharger un pack vocal (environ 60 Mo).',
      installation: 'Si vous utilisez le microphone, votre enregistrement est envoyé à Cloudflare pour être transcrit en texte par Cloudflare Workers AI. Cette étude ne conserve pas l’enregistrement, et vous pouvez modifier le texte avant de l’envoyer.',
      provider: 'Si vous utilisez le microphone, votre enregistrement audio est envoyé au fournisseur d’IA choisi pour cette étude afin d’être transcrit en texte dans la zone de réponse. Il n’est pas conservé sous forme audio, et vous pouvez modifier le texte avant de l’envoyer.',
      browser: 'Si vous utilisez le microphone, le service vocal de votre navigateur transcrit votre voix en texte : Google dans Chrome, Apple dans Safari, selon leurs propres conditions. Vous pouvez modifier le texte avant de l’envoyer.',
    },
    controller: 'La personne responsable de l’étude est responsable du traitement des données et en contrôle les paramètres de stockage et de conservation. N’indiquez pas d’informations que vous ne souhaitez pas partager. Contactez-la pour connaître les modalités de conservation, d’accès et de suppression.',
    researcherContact: 'Contact de la personne responsable de l’étude :',
    accept: 'J’accepte — commencer l’entretien',
  },
  ja: {
    aiProcessing: 'インタビュアーは AI システムです。あなたの回答は、研究者が選んだ AI サービスによって処理されます。',
    label: '研究参加への同意',
    structureTitle: 'インタビューの流れ',
    background: '簡単な背景についての質問',
    backgroundHint: 'あなたの状況を理解するためのものです',
    coreQuestions: (count) => `あなたの経験についての主な質問 ${count} 問`,
    coreHint: 'インタビューの中心となる部分です',
    followUps: 'AI が追加の質問をすることがあります',
    followUpsHint: 'あなたの考えをより深く理解するためです',
    feedback: '最後に、ご意見をうかがう質問',
    feedbackHint: 'このインタビューそのものについてのご感想',
    dataNoticeLabel: 'データに関するお知らせ：',
    transport: {
      cloudflareGatewayOpenRouter: 'あなたの回答は、Cloudflare AI Gateway を経由して OpenRouter と、そのモデル用に選ばれたゼロデータ保持（ZDR）対応の上流推論プロバイダーに送信されます。Cloudflare AI Gateway は Cloudflare（この研究のホスティングも担当）が運営する中継サービスで、回答を記録・キャッシュしないよう設定されています。Cloudflare は回答を EU 域外で処理する場合があります。',
      cloudflareGateway: (provider) => `あなたの回答は、Cloudflare AI Gateway を経由して ${provider} に送信されます。Cloudflare AI Gateway は Cloudflare が運営する中継サービスで、この研究のホスティングも Cloudflare が担当しています。この中継サービスは回答を記録・キャッシュしないよう設定されており、ほかのプロバイダーには送信しません。Cloudflare は回答を EU 域外で処理する場合があります。`,
      vercelGateway: (provider) => `あなたの回答は、Vercel AI Gateway を経由して ${provider} に送信されます。経路はこのプロバイダーに固定されており、別モデルへの自動切り替えは無効になっています。`,
      directOpenRouter: 'あなたの回答は、OpenRouter と、そのモデル用に選ばれたゼロデータ保持（ZDR）対応の上流推論プロバイダーに送信されます。',
      direct: (provider) => `あなたの回答は ${provider} に送信されます。`,
    },
    commitment: {
      fixedOpenRouter: (model) => `インタビューおよびその後の回答の分析には、OpenRouter 経由で ${model} を使用します。この研究で別の AI サービスやモデルに切り替えることはありません。OpenRouter は、リクエストごとに異なるゼロデータ保持（ZDR）対応の上流プロバイダーを使用する場合があります。`,
      fixed: (model, provider) => `インタビューおよびその後の回答の分析には ${model}（${provider}）を使用します。この研究で別の AI プロバイダーやモデルに切り替えることはありません。`,
      mayChange: '研究者は今後、別の AI プロバイダーやモデルを使ってあなたの回答を分析する場合があります。',
    },
    voice: {
      device: 'マイクを使用すると、ブラウザがこのコンピューター上で音声を文字に変換し、録音はこのコンピューターの外に出ないとしています。この研究が受け取るのは、送信を選択した文字だけで、録音は受け取りません。初回は、ブラウザが音声パック（約60 MB）をダウンロードすることがあります。',
      installation: 'マイクを使用すると、録音は Cloudflare に送信され、Cloudflare Workers AI によって文字に変換されます。この研究では録音を保管せず、送信前に文字を編集できます。',
      provider: 'マイクを使用すると、音声録音はこの研究で選ばれた AI プロバイダーに送信され、回答欄のテキストに変換されます。音声として保管されることはなく、送信前に文字を編集できます。',
      browser: 'マイクを使用すると、ブラウザの音声サービスが音声を文字に変換します。Chrome では Google、Safari では Apple が、それぞれの規約に基づいて処理します。送信前に文字を編集できます。',
    },
    controller: 'この研究のデータ管理者は研究者であり、データの保存および保管期間の設定を管理します。共有したくない情報は記入しないでください。保管期間、データの閲覧、削除の詳細については研究者にお問い合わせください。',
    researcherContact: '研究者の連絡先：',
    accept: '同意してインタビューを始める',
  },
  ko: {
    aiProcessing: '인터뷰어는 AI 시스템입니다. 응답은 연구자가 선택한 AI 서비스에서 처리됩니다.',
    label: '연구 참여 동의',
    structureTitle: '인터뷰 구성',
    background: '간단한 배경 질문',
    backgroundHint: '참여자님의 상황을 이해하기 위한 질문입니다',
    coreQuestions: (count) => `참여자님의 경험에 관한 핵심 질문 ${count}개`,
    coreHint: '인터뷰의 중심이 되는 부분입니다',
    followUps: 'AI가 추가 질문을 할 수 있습니다',
    followUpsHint: '참여자님의 관점을 더 잘 이해하기 위해서입니다',
    feedback: '마지막으로 의견을 여쭙는 질문',
    feedbackHint: '이번 인터뷰 자체에 대한 생각',
    dataNoticeLabel: '데이터 안내:',
    transport: {
      cloudflareGatewayOpenRouter: '응답은 Cloudflare AI Gateway를 거쳐 OpenRouter와, 해당 모델용으로 선택된 데이터 무보존(ZDR) 호환 업스트림 추론 제공업체로 전송됩니다. Cloudflare AI Gateway는 Cloudflare(이 연구의 호스팅도 담당)가 운영하는 중계 서비스이며, 응답을 기록하거나 캐시하지 않도록 설정되어 있습니다. Cloudflare는 응답을 EU 밖에서 처리할 수 있습니다.',
      cloudflareGateway: (provider) => `응답은 Cloudflare AI Gateway를 거쳐 ${provider}(으)로 전송됩니다. Cloudflare AI Gateway는 Cloudflare가 운영하는 중계 서비스이며, 이 연구의 호스팅도 Cloudflare가 담당합니다. 이 중계 서비스는 응답을 기록하거나 캐시하지 않도록 설정되어 있으며, 다른 제공업체로 전송하지 않습니다. Cloudflare는 응답을 EU 밖에서 처리할 수 있습니다.`,
      vercelGateway: (provider) => `응답은 Vercel AI Gateway를 거쳐 ${provider}(으)로 전송됩니다. 경로는 해당 제공업체로 고정되어 있으며 다른 모델로의 자동 전환은 비활성화되어 있습니다.`,
      directOpenRouter: '응답은 OpenRouter와, 해당 모델용으로 선택된 데이터 무보존(ZDR) 호환 업스트림 추론 제공업체로 전송됩니다.',
      direct: (provider) => `응답은 ${provider}(으)로 전송됩니다.`,
    },
    commitment: {
      fixedOpenRouter: (model) => `인터뷰와 이후의 응답 분석에는 OpenRouter를 통해 ${model}을(를) 사용하며, 이 연구는 다른 AI 서비스나 모델로 바꾸지 않습니다. OpenRouter는 요청마다 다른 데이터 무보존(ZDR) 호환 업스트림 제공업체를 사용할 수 있습니다.`,
      fixed: (model, provider) => `인터뷰와 이후의 응답 분석에는 ${model}(${provider})을(를) 사용하며, 이 연구는 다른 AI 제공업체나 모델로 바꾸지 않습니다.`,
      mayChange: '연구자는 나중에 다른 AI 제공업체나 모델로 응답을 분석할 수 있습니다.',
    },
    voice: {
      device: '마이크를 사용하면 브라우저가 이 컴퓨터에서 음성을 텍스트로 변환하며, 녹음은 이 컴퓨터를 벗어나지 않는다고 안내합니다. 이 연구는 참여자님이 보내기로 선택한 텍스트만 받으며 녹음은 받지 않습니다. 처음 사용할 때 브라우저가 음성 팩(약 60 MB)을 다운로드할 수 있습니다.',
      installation: '마이크를 사용하면 녹음이 Cloudflare로 전송되어 Cloudflare Workers AI가 텍스트로 변환합니다. 이 연구는 녹음을 보관하지 않으며, 보내기 전에 텍스트를 수정할 수 있습니다.',
      provider: '마이크를 사용하면 음성 녹음이 이 연구에서 선택한 AI 제공업체로 전송되어 답변 입력란의 텍스트로 변환됩니다. 오디오로 보관되지 않으며, 보내기 전에 텍스트를 수정할 수 있습니다.',
      browser: '마이크를 사용하면 브라우저의 음성 서비스가 말을 텍스트로 변환합니다. Chrome에서는 Google, Safari에서는 Apple이 각자의 약관에 따라 처리합니다. 보내기 전에 텍스트를 수정할 수 있습니다.',
    },
    controller: '연구자는 이 연구의 데이터 관리자(데이터 컨트롤러)로서 데이터의 저장 및 보관 설정을 관리합니다. 공유하고 싶지 않은 정보는 입력하지 마세요. 보관, 열람, 삭제에 관한 자세한 내용은 연구자에게 문의해 주세요.',
    researcherContact: '연구자 연락처:',
    accept: '동의합니다 — 인터뷰 시작',
  },
  es: {
    aiProcessing: 'Esta entrevista la realiza un sistema de IA. Tus respuestas se procesan con servicios de IA elegidos por la persona responsable del estudio.',
    label: 'Consentimiento para la investigación',
    structureTitle: 'Estructura de la entrevista',
    background: 'Breves preguntas sobre tu contexto',
    backgroundHint: 'Nos ayudan a entender tu situación',
    coreQuestions: (count) => `${count} pregunta${count === 1 ? '' : 's'} principal${count === 1 ? '' : 'es'} sobre tus experiencias`,
    coreHint: 'La parte central de la entrevista',
    followUps: 'La IA puede hacer preguntas de seguimiento',
    followUpsHint: 'Para entender mejor tu punto de vista',
    feedback: 'Una última pregunta para conocer tu opinión',
    feedbackHint: 'Lo que piensas de la propia entrevista',
    dataNoticeLabel: 'Aviso sobre los datos:',
    transport: {
      cloudflareGatewayOpenRouter: 'Tus respuestas se envían a través de Cloudflare AI Gateway, un servicio intermediario gestionado por Cloudflare (que también aloja este estudio), a OpenRouter y a un proveedor de inferencia upstream compatible con ZDR (retención cero de datos) seleccionado para ese modelo. El servicio intermediario está configurado para no registrar ni almacenar en caché tus respuestas. Cloudflare puede tratarlas fuera de la UE.',
      cloudflareGateway: (provider) => `Tus respuestas se envían a ${provider} a través de Cloudflare AI Gateway, un servicio intermediario gestionado por Cloudflare, que también aloja este estudio. El servicio intermediario está configurado para no registrar ni almacenar en caché tus respuestas y no las envía a ningún otro proveedor. Cloudflare puede tratarlas fuera de la UE.`,
      vercelGateway: (provider) => `Tus respuestas se envían a ${provider} a través de Vercel AI Gateway. El enrutamiento está fijado a ese proveedor y el cambio automático a otro modelo está desactivado.`,
      directOpenRouter: 'Tus respuestas se envían a OpenRouter y a un proveedor de inferencia upstream compatible con ZDR (retención cero de datos) seleccionado para ese modelo.',
      direct: (provider) => `Tus respuestas se envían a ${provider}.`,
    },
    commitment: {
      fixedOpenRouter: (model) => `La entrevista y cualquier análisis posterior de tus respuestas utilizan ${model} a través de OpenRouter; el estudio no los cambia a otro servicio o modelo de IA. OpenRouter puede usar un proveedor upstream compatible con ZDR distinto en cada solicitud.`,
      fixed: (model, provider) => `La entrevista y cualquier análisis posterior de tus respuestas utilizan ${model} (${provider}); el estudio no los cambia a otro proveedor o modelo de IA.`,
      mayChange: 'La persona responsable del estudio puede analizar más adelante tus respuestas con otro proveedor o modelo de IA.',
    },
    voice: {
      device: 'Si usas el micrófono, tu navegador convierte tu voz en texto en este ordenador e indica que la grabación no sale de él. Este estudio solo recibe el texto que decidas enviar, nunca la grabación. La primera vez, tu navegador puede descargar un paquete de voz (unos 60 MB).',
      installation: 'Si usas el micrófono, tu grabación se envía a Cloudflare para que Cloudflare Workers AI la convierta en texto. Este estudio no guarda la grabación y puedes editar el texto antes de enviarlo.',
      provider: 'Si usas el micrófono, tu grabación de audio se envía al proveedor de IA elegido para este estudio para convertirla en texto en el cuadro de respuesta. No se guarda como audio y puedes editar el texto antes de enviarlo.',
      browser: 'Si usas el micrófono, el servicio de voz de tu navegador convierte tu voz en texto: en Chrome lo hace Google y en Safari, Apple, según sus propias condiciones. Puedes editar el texto antes de enviarlo.',
    },
    controller: 'La persona responsable del estudio es la responsable del tratamiento de los datos del estudio y controla su configuración de almacenamiento y conservación. No incluyas información que no quieras compartir. Ponte en contacto con ella para conocer los detalles de conservación, acceso y eliminación.',
    researcherContact: 'Contacto de la persona responsable del estudio:',
    accept: 'Doy mi consentimiento: comenzar la entrevista',
  },
};

/** How the released page named each provider. */
export const V5_PROVIDER_NAMES: Record<AIProviderType, string> = {
  gemini: 'Google Gemini',
  claude: 'Anthropic Claude',
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
};

/** How the released page named a model it listed; any other model by its id. */
export const V5_MODEL_NAMES: Record<AIProviderType, Record<string, string>> = {
  gemini: {
    'gemini-3.8-flash': 'Gemini 3.8 Flash',
    'gemini-4-hydrogen': 'Gemini 4 Hydrogen',
    'gemini-4-neon': 'Gemini 4 Neon',
    'gemini-4-carbon': 'Gemini 4 Carbon',
    'gemini-4-argon': 'Gemini 4 Argon',
  },
  claude: {
    'claude-sonnet-5-5': 'Claude Sonnet 5.5',
    'claude-haiku-4-5': 'Claude Haiku 4.5',
    'claude-sonnet-5': 'Claude Sonnet 5',
    'claude-opus-5': 'Claude Opus 5',
    'claude-fable-5': 'Claude Fable 5',
  },
  openai: {
    'gpt-6.2-sol': 'GPT-6.2 Sol',
    'gpt-6.1-sol': 'GPT-6.1 Sol',
    'gpt-6-sol': 'GPT-6 Sol',
    'gpt-6-luna': 'GPT-6 Luna',
  },
  openrouter: {
    'openai/gpt-6.2-sol': 'GPT-6.2 Sol',
    'openai/gpt-6.1-sol': 'GPT-6.1 Sol',
    'openai/gpt-6-luna': 'GPT-6 Luna',
    'anthropic/claude-sonnet-5.5': 'Claude Sonnet 5.5',
    'anthropic/claude-sonnet-5': 'Claude Sonnet 5',
    'anthropic/claude-opus-5': 'Claude Opus 5',
    'google/gemini-3.8-flash': 'Gemini 3.8 Flash',
  },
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
