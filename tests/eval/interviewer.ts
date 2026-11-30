// The interviewer under test: the application's own adapter and prompt
// builders, called with what /api/greeting and /api/interview pass them and
// with the conversation state InterviewChat keeps between turns. This is the
// one file to change when the turn seam changes.

import type { AIProvider } from '@/lib/ai';
import { validateProfile, validateTranscript } from '@/lib/interviewSubmission';
import { ClaudeProvider, GeminiProvider, OpenAIProvider, OpenRouterProvider } from '@/lib/providers';
import type { ProviderEndpoint } from '@/lib/providers/endpoint';
import type {
  AIInterviewResponse,
  AIProviderType,
  InterviewMessage,
  ParticipantProfile,
  QuestionProgress,
  StudyConfig,
} from '@/types';
import { directEndpoint } from '../unit/directEndpoint';
import type { ModelChoice } from './types';

const ADAPTERS: Record<AIProviderType, new (model: string, apiKey: string, endpoint: ProviderEndpoint) => AIProvider> = {
  gemini: GeminiProvider,
  claude: ClaudeProvider,
  openai: OpenAIProvider,
  openrouter: OpenRouterProvider,
};

export const KEY_ENV: Record<AIProviderType, string> = {
  gemini: 'GEMINI_API_KEY',
  claude: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
};

/** The study's adapter on the provider's own API, as the paid smoke builds it; never a gateway. */
export function interviewerAdapter(choice: ModelChoice, apiKey: string): AIProvider {
  return new ADAPTERS[choice.provider](choice.model, apiKey, directEndpoint(choice.provider));
}

/** What the browser holds between turns (src/store.ts). */
export class InterviewState {
  readonly history: InterviewMessage[] = [];
  profile: ParticipantProfile;
  progress: QuestionProgress = { questionsAsked: [], total: 0, currentPhase: 'background', isComplete: false };
  private readonly context: string[] = [];

  constructor(study: StudyConfig, private readonly clock: number) {
    this.profile = {
      id: 'p-eval',
      fields: study.profileSchema.map((field) => ({ fieldId: field.id, value: null, status: 'pending' })),
      rawContext: '',
      timestamp: clock,
    };
  }

  add(role: InterviewMessage['role'], content: string): void {
    this.history.push({ id: `m${this.history.length + 1}`, role, content, timestamp: this.clock + this.history.length * 1_000 });
    if (role === 'user') this.context.push(content);
  }

  /** The body InterviewChat sends, after the route's own validation. */
  turnArguments(): [InterviewMessage[], ParticipantProfile | null, QuestionProgress, string] {
    return [validateTranscript(this.history), validateProfile(this.profile), this.progress, this.context.join('\n')];
  }

  /** InterviewChat.handleSend's handling of a reply, in its order. */
  apply(response: AIInterviewResponse, answer: string): void {
    if (response.profileUpdates.length > 0) {
      for (const update of response.profileUpdates) {
        this.profile = {
          ...this.profile,
          fields: this.profile.fields.map((field) => (field.fieldId === update.fieldId
            ? { ...field, value: update.value, status: update.status, extractedAt: this.clock }
            : field)),
        };
      }
      if (this.progress.currentPhase === 'background') {
        const { rawContext } = this.profile;
        this.profile = { ...this.profile, rawContext: rawContext ? `${rawContext}\n${answer}` : answer };
      }
    }
    if (response.phaseTransition) this.progress = { ...this.progress, currentPhase: response.phaseTransition };
    if (response.questionAddressed !== null && !this.progress.questionsAsked.includes(response.questionAddressed)) {
      this.progress = { ...this.progress, questionsAsked: [...this.progress.questionsAsked, response.questionAddressed] };
    }
    this.add('ai', response.message);
  }
}

export async function greet(adapter: AIProvider, study: StudyConfig, state: InterviewState): Promise<string> {
  const greeting = await adapter.getInterviewGreeting(study);
  state.add('ai', greeting);
  return greeting;
}

/** One turn: the participant's answer, then the interviewer's reply to it. */
export async function interviewerTurn(adapter: AIProvider, study: StudyConfig, state: InterviewState, answer: string): Promise<AIInterviewResponse> {
  state.add('user', answer);
  const [history, profile, progress, context] = state.turnArguments();
  const response = await adapter.generateInterviewResponse(history, study, profile, progress, context);
  state.apply(response, answer);
  return response;
}
