import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { fixturePorts } from '@/app/dev/shell/fixtures';
import { Entry } from '@/components/participant/Entry';
import ResearcherShell from '@/components/shell/ResearcherShell';
import { PortsProvider } from '@/components/shell/ports';
import { PaperFrame, ParticipantPage } from '@/components/ui';
import type { ParticipantApi } from '@/services/participantApi';
import { navigation } from './shell/navigation';

vi.mock('next/navigation', async () => (await import('./shell/navigation')).navigationMock());

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  document.body.removeAttribute('data-theme');
  navigation.pathname = '/studies';
});

afterEach(() => {
  localStorage.clear();
});

describe('Night theme isolation from /p/* participant pages (Slice 25)', () => {
  it('applies data-theme="night" only inside ResearcherScope and never affects /p participant pages', async () => {
    const researcher = render(
      <PortsProvider value={fixturePorts('one', 'owner')}>
        <ResearcherShell>
          <p>Researcher content</p>
          <PaperFrame label="What a participant reads">
            <p>Embedded participant preview</p>
          </PaperFrame>
        </ResearcherShell>
      </PortsProvider>,
    );

    const toggle = screen.getByRole('button', { name: 'Night' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem('oi-theme')).toBe('night');

    const scope = researcher.container.querySelector('[data-researcher-scope]');
    expect(scope).toHaveAttribute('data-theme', 'night');
    // Embedded participant preview stays Paper even inside a Night researcher page.
    expect(screen.getByRole('region', { name: 'What a participant reads' })).toHaveAttribute(
      'data-theme',
      'paper',
    );
    // Root html and body never receive data-theme="night".
    expect(document.documentElement).not.toHaveAttribute('data-theme');
    expect(document.body).not.toHaveAttribute('data-theme');
    researcher.unmount();

    // Navigate to /p/<code> in the same browser where localStorage still holds oi-theme="night".
    expect(localStorage.getItem('oi-theme')).toBe('night');
    const fakeParticipantApi: ParticipantApi = {
      enter: async () => ({
        status: 'offered',
        offer: 'signed-offer',
        ground: 'cobalt',
        languages: ['en'],
        page: [
          {
            language: 'en',
            name: 'English',
            label: 'Before we begin',
            blocks: ['Thank you for taking part in this research study.'],
            acceptLabel: 'I agree to take part',
          },
        ],
      }),
      consent: async () => ({ status: 'unreachable' }),
      turn: async () => ({ status: 'unreachable' }),
      finish: async () => ({ status: 'unreachable' }),
      leave: async () => ({ status: 'unreachable' }),
      state: async () => ({ status: 'unreachable' }),
    };

    const participantEntry = render(
      <Entry
        api={fakeParticipantApi}
        code={'a'.repeat(43)}
        open={() => undefined}
      />,
    );

    expect(await screen.findByText('Thank you for taking part in this research study.')).toBeInTheDocument();
    expect(participantEntry.container.querySelector('[data-theme="night"]')).toBeNull();
    expect(participantEntry.container.querySelector('[data-researcher-scope]')).toBeNull();
    expect(participantEntry.container.querySelector('[data-participant]')).toHaveAttribute(
      'data-theme',
      'paper',
    );
    expect(document.documentElement).not.toHaveAttribute('data-theme');
    participantEntry.unmount();

    // Standalone ParticipantPage wrapper also forces Paper regardless of localStorage.
    const standalone = render(
      <ParticipantPage ground="vermilion">
        <p>Participant interview turn</p>
      </ParticipantPage>,
    );
    expect(standalone.container.querySelector('[data-participant]')).toHaveAttribute('data-theme', 'paper');
    expect(standalone.container.querySelector('[data-theme="night"]')).toBeNull();
  });
});
