// The page of a participant link over a scripted store: what each answer of
// the link shows, the choice to continue, and the consent page being accepted.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Entry } from '@/components/participant/Entry';
import { HANDLE, offered, PROTOCOL, scriptedApi, scriptedLink, ScriptedSession, sessionPage } from '@/app/dev/participant/fixtures';
import { renderConsentPage } from '@/lib/protocol/consentPage';
import type { ConsentBody, EnterBody, Unreachable } from '@/services/participantApi';

const STARTED: ConsentBody = { status: 'started', handle: HANDLE, endsBy: Date.UTC(2026, 11, 9) };
const OTHER = '11111111-2222-4333-8444-555555555555';

function enter(entered: EnterBody | Unreachable, consents?: Array<ConsentBody | Unreachable>) {
  const link = scriptedLink(entered, consents);
  const open = vi.fn();
  render(<Entry api={scriptedApi(link, new ScriptedSession(sessionPage('en')))} code="a-link-code" open={open} />);
  return { link, open };
}

const accept = (name: string) => screen.findByRole('button', { name });

beforeEach(() => {
  vi.stubGlobal('navigator', { languages: ['fr-CA', 'en'] });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a participant link\'s page', () => {
  it('shows the consent page in the browser\'s language when the study has it, and starts the session in the language chosen', async () => {
    const { link, open } = enter(offered());

    expect(await screen.findByRole('heading', { level: 1, name: PROTOCOL.name })).toBeInTheDocument();
    expect(screen.getByText(PROTOCOL.consent.blocks[1].text.fr!)).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('fr');

    fireEvent.click(screen.getByRole('radio', { name: 'English' }));
    expect(screen.getByText(PROTOCOL.consent.blocks[1].text.en!)).toBeInTheDocument();
    fireEvent.click(await accept(PROTOCOL.consent.acceptLabel.en!));

    await waitFor(() => expect(open).toHaveBeenCalledWith(HANDLE));
    expect(link.accepted).toEqual([{ offer: 'offer-1', language: 'en' }]);
  });

  it('offers to continue an interview begun in this browser or to start a new one, and shows no transcript', async () => {
    const { link, open } = enter(offered({ resumable: { handle: OTHER, startedAt: Date.UTC(2026, 11, 2, 12) } }));

    expect(await screen.findByText(/^Vous avez commencé cet entretien le 2 décembre 2026\. Vous pouvez le continuer ou en commencer un nouveau\.$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(open).toHaveBeenCalledWith(OTHER);
    expect(link.accepted).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'En commencer un nouveau' }));
    fireEvent.click(await accept(PROTOCOL.consent.acceptLabel.fr!));
    await waitFor(() => expect(open).toHaveBeenLastCalledWith(HANDLE));
  });

  it('offers only to continue when the link takes no new interview, and says why', async () => {
    enter(offered({ resumable: { handle: OTHER, startedAt: Date.UTC(2026, 11, 2, 12) }, closed: 'expired' }));

    expect(await screen.findByText('Ce lien a expiré.')).toBeInTheDocument();
    expect(screen.getByText(/Vous pouvez encore le continuer\.$/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continuer' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'En commencer un nouveau' })).not.toBeInTheDocument();
  });

  it.each([
    ['not-found', 'Ce lien ne fonctionne pas. Vérifiez que vous avez le lien complet, ou demandez-en un nouveau à la personne responsable de l’étude.'],
    ['expired', 'Ce lien a expiré.'],
    ['revoked', 'Ce lien ne fonctionne plus.'],
    ['paused', 'Cette étude n’accueille pas de nouveaux participants pour le moment.'],
  ] as const)('says in plain words that the link is %s', async (status, words) => {
    enter({ status });

    expect(await screen.findByRole('heading', { level: 1, name: words })).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('offers to try again when the study cannot be reached', async () => {
    enter({ status: 'unreachable' });

    expect(await screen.findByText('Cette étude est momentanément indisponible. Veuillez réessayer dans quelques minutes.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
  });

  it.each([
    [{ status: 'paused' }, 'Cette étude n’accueille pas de nouveaux participants pour le moment.'],
    [{ status: 'link-inactive' }, 'Ce lien ne fonctionne plus.'],
    [{ status: 'limited', retryAfterSeconds: 60 }, 'Trop d’entretiens ont été commencés d’ici en peu de temps. Veuillez réessayer plus tard.'],
    [{ status: 'unreachable' }, 'L’entretien n’a pas pu commencer. Veuillez réessayer.'],
  ] as Array<[ConsentBody | Unreachable, string]>)('says why the interview did not start: $status', async (reply, words) => {
    const { open } = enter(offered(), [reply]);

    fireEvent.click(await accept(PROTOCOL.consent.acceptLabel.fr!));

    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(open).not.toHaveBeenCalled();
  });

  it('fetches the page again when it was open too long to accept, asks for it to be read once more, and accepts the new offer', async () => {
    const { link, open } = enter(offered(), [{ status: 'offer-expired' }, STARTED]);

    fireEvent.click(await accept(PROTOCOL.consent.acceptLabel.fr!));
    expect(await screen.findByText('Cette page est restée ouverte longtemps et a été rechargée. Veuillez la relire.')).toBeInTheDocument();
    fireEvent.click(await accept(PROTOCOL.consent.acceptLabel.fr!));

    await waitFor(() => expect(open).toHaveBeenCalledWith(HANDLE));
    expect(link.accepted.map((accepted) => accepted.offer)).toEqual(['offer-1', 'offer-2']);
  });

  it('shows the page read again in a language it offers when the one chosen is no longer offered', async () => {
    const link = scriptedLink(offered(), [{ status: 'offer-expired' }, STARTED]);
    const replies = [offered(), offered({ languages: ['en'], page: [renderConsentPage(PROTOCOL, 'en')] })];
    const api = { ...scriptedApi(link, new ScriptedSession(sessionPage('en'))), enter: async () => replies.shift()! };
    const open = vi.fn();
    vi.stubGlobal('navigator', { languages: ['en'] });
    render(<Entry api={api} code="a-link-code" open={open} />);

    fireEvent.click(await screen.findByRole('radio', { name: 'Français' }));
    fireEvent.click(await accept(PROTOCOL.consent.acceptLabel.fr!));
    expect(await screen.findByText('This page was open for a long time and has been loaded again. Please read it once more.')).toBeInTheDocument();
    fireEvent.click(await accept(PROTOCOL.consent.acceptLabel.en!));

    await waitFor(() => expect(open).toHaveBeenCalledWith(HANDLE));
    expect(link.accepted.at(-1)).toEqual({ offer: 'offer-0', language: 'en' });
  });
});
