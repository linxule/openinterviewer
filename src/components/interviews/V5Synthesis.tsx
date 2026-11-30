import { Label, Section } from '@/components/ui';
import type { SynthesisResult } from '@/types';
import { S } from './strings';

function Points({ label, points }: { label: string; points: readonly string[] }) {
  if (points.length === 0) return null;
  return (
    <div>
      <Label>{label}</Label>
      <ul className="mt-1 list-disc space-y-1 pl-5 font-sans text-body text-ink-700">
        {points.map((point, index) => <li key={index}>{point}</li>)}
      </ul>
    </div>
  );
}

/** A 5.x interview's synthesis, as it was saved and labelled as what it is: the model's words, in the model's face. */
export function V5Synthesis({ synthesis, className }: { synthesis: SynthesisResult; className?: string }) {
  return (
    <Section id="synthesis" title={S.v5.synthesis} className={className}>
      {synthesis.bottomLine ? <p className="font-sans text-body text-ink-700">{synthesis.bottomLine}</p> : null}
      <Points label={S.v5.keyPoints} points={synthesis.keyInsights} />
      <Points label={S.v5.themes} points={synthesis.themes.map((theme) => theme.theme)} />
      <Points label={S.v5.stated} points={synthesis.statedPreferences} />
      <Points label={S.v5.revealed} points={synthesis.revealedPreferences} />
      <Points label={S.v5.contradictions} points={synthesis.contradictions} />
    </Section>
  );
}
