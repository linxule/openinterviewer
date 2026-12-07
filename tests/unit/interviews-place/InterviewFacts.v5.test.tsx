import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { InterviewFacts } from '@/components/interviews/InterviewFacts';
import type { InterviewListItem } from '@/lib/storage/methods';
import { makeStoredInterview } from '../../fixtures/models';

const interview = { completedAt: Date.UTC(2026, 3, 2) } as InterviewListItem;

describe('a 5.x interview’s consent line', () => {
  it('says what the stored record says the consent notice named', () => {
    const record = makeStoredInterview({
      providerCommitment: 'fixed',
      conductedByProvider: 'gemini',
      conductedByModel: 'gemini-3.8-flash',
    });
    render(<InterviewFacts interview={interview} transcript={{ kind: 'v5', record }} guide={[]} />);
    expect(screen.getByText(/^Consent notice named gemini-3.8-flash \(gemini\)/)).toBeInTheDocument();
    expect(screen.queryByText(/^Consent page shown: unknown/)).toBeNull();
  });

  it('says unknown when the record stored nothing about it', () => {
    render(<InterviewFacts interview={interview} transcript={{ kind: 'v5', record: makeStoredInterview() }} guide={[]} />);
    expect(screen.getByText(/^Consent page shown: unknown/)).toBeInTheDocument();
  });

  it('names a model only when the record stores both it and its provider', () => {
    const { rerender } = render(
      <InterviewFacts interview={interview} transcript={{ kind: 'v5', record: makeStoredInterview({ providerCommitment: 'fixed' }) }} guide={[]} />,
    );
    expect(screen.getByText(/^Consent page shown: unknown/)).toBeInTheDocument();
    rerender(
      <InterviewFacts
        interview={interview}
        transcript={{ kind: 'v5', record: makeStoredInterview({ providerCommitment: 'fixed', consentTransport: 'cloudflare-gateway' }) }}
        guide={[]}
      />,
    );
    expect(screen.getByText(/^Consent notice named the Cloudflare AI Gateway route/)).toBeInTheDocument();
    expect(screen.queryByText(/undefined/)).toBeNull();
  });
});
