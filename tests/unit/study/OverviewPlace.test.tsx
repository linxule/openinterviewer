import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { OverviewPlace } from '@/components/study/OverviewPlace';
import { FIXTURES, FRAME, PROJECT_ROLE, ROLES, STUDY_ID, fixtureStudy, type Fixture, type FixtureRole } from '@/app/dev/overview/fixtures';
import { memoryStudy, useShell } from '@/app/dev/overview/memoryStudy';

const NOW = Date.UTC(2026, 11, 2, 15, 20);

type Study = ReturnType<typeof memoryStudy>;
const shellRefreshed = vi.fn();

/** The place as the shell renders it: the study read once, handed down, read again on refresh. */
function Opened({ study, as }: { study: Study; as: FixtureRole }) {
  const { found, refresh } = useShell(study);
  const [port] = useState(() => study.port(PROJECT_ROLE[as]));
  return (
    <OverviewPlace
      frame={{ ...FRAME, role: PROJECT_ROLE[as] }}
      found={found}
      refresh={() => { shellRefreshed(); refresh(); }}
      port={port}
      memos={<p>Memos go here</p>}
    />
  );
}

/** Opens the place on a study and waits for its first read. */
async function open(fixture: Fixture, as: FixtureRole = 'owner') {
  const study = memoryStudy(fixtureStudy(fixture, NOW).start);
  render(<Opened study={study} as={as} />);
  await screen.findByRole('region', { name: 'Participant links' });
  return study;
}

const links = () => screen.getByRole('region', { name: 'Participant links' });

beforeEach(() => {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockResolvedValue(undefined) } });
});

describe('the Overview place', () => {
  it('says where a study stands on day 10: its state, its interviews in words, those in progress by version, the latest as links', async () => {
    await open('day10');
    expect(screen.getByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument();
    expect(screen.getByText('Taking participants')).toBeInTheDocument();
    expect(screen.getByText('41 interviews: 37 complete, 4 kept unfinished.')).toBeInTheDocument();
    expect(screen.getByText('3 in progress (2 on version 5, 1 on version 4).')).toBeInTheDocument();
    expect(screen.getByText(/saved by Ana Silva/)).toBeInTheDocument();

    const latest = within(screen.getByRole('list', { name: 'Latest interviews' })).getAllByRole('link');
    expect(latest).toHaveLength(5);
    expect(latest[0]).toHaveAccessibleName(/^Interview 41/);
    expect(latest[0]).toHaveAttribute('href', `/studies/${STUDY_ID}/interviews/41`);
    expect(latest[3]).toHaveTextContent('Time limit reached');
    expect(screen.getByText('Memos go here')).toBeInTheDocument();
  });

  it('opens on day 1 with no interview and no participant link, and says so', async () => {
    await open('day1');
    expect(screen.getByText('No interviews yet.')).toBeInTheDocument();
    expect(screen.queryByText(/in progress/i)).not.toBeInTheDocument();
    expect(within(links()).getByText('No participant link yet.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Latest interviews' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'End all interviews now' })).not.toBeInTheDocument();
  });

  it('counts a 5.x interview as one whose ending is unknown', async () => {
    await open('paused');
    expect(screen.getByText('Paused')).toBeInTheDocument();
    expect(screen.getByText('23 interviews: 14 complete, 9 ending unknown.')).toBeInTheDocument();
    expect(screen.getByText(/written by the upgrade/)).toBeInTheDocument();
  });

  it('counts imported transcripts in their own imported bucket rather than ending unknown, both alone and mixed', async () => {
    const importedOnlyStart = fixtureStudy('day1', NOW).start;
    const importedOnly = memoryStudy({
      ...importedOnlyStart,
      interviews: Array.from({ length: 10 }, (_, index) => ({
        id: `imp-${index + 1}`,
        studyId: STUDY_ID,
        number: index + 1,
        ended: null,
        imported: {
          at: NOW - (10 - index) * 60_000,
          by: 'person-ana',
          conductedAt: null,
          sourceLabel: `Field note ${index + 1}`,
        },
        completedAt: NOW - (10 - index) * 60_000,
      })),
    });
    const first = render(<Opened study={importedOnly} as="owner" />);
    expect(await screen.findByText('10 interviews, all imported.')).toBeInTheDocument();
    const latestRows = within(screen.getByRole('list', { name: 'Latest interviews' })).getAllByRole('link');
    expect(latestRows[0]).toHaveTextContent('Imported');
    expect(latestRows[0]).not.toHaveTextContent('Ending unknown');
    first.unmount();

    const mixedStart = fixtureStudy('paused', NOW).start;
    const mixed = memoryStudy({
      ...mixedStart,
      interviews: [
        ...mixedStart.interviews,
        {
          id: 'imp-24',
          studyId: STUDY_ID,
          number: 24,
          ended: null,
          imported: {
            at: NOW - 10_000,
            by: 'person-ana',
            conductedAt: NOW - 86_400_000,
            sourceLabel: 'Field transcript',
          },
          completedAt: NOW - 86_400_000,
        },
      ],
    });
    render(<Opened study={mixed} as="owner" />);
    expect(await screen.findByText('24 interviews: 14 complete, 1 imported, 9 ending unknown.')).toBeInTheDocument();
  });

  it('names each version’s outcome before ending all interviews, then reports what the store actually ended', async () => {
    const study = await open('day10');
    fireEvent.click(screen.getByRole('button', { name: 'End all interviews now' }));
    const question = screen.getByRole('group', { name: 'End all interviews in progress now?' });
    expect(question).toHaveTextContent('On version 5, what was said is deleted.');
    expect(question).toHaveTextContent('On version 4, what was said is kept as an unfinished interview.');

    // Another participant starts between the question and the answer: the report is of what ended, not of what was shown.
    study.join(5, 'link-panel-a');
    fireEvent.click(within(question).getByRole('button', { name: 'End them now' }));

    const report = await screen.findByText('Ended 4: 1 kept as unfinished, 3 deleted.');
    await waitFor(() => expect(report).toHaveFocus());
    expect(screen.queryByText(/in progress/i)).not.toBeInTheDocument();
    expect(screen.getByText('42 interviews: 37 complete, 5 kept unfinished.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'End all interviews now' })).not.toBeInTheDocument();
  });

  it('pauses new interviews in one press and takes participants again, saying each once', async () => {
    await open('day10');
    fireEvent.click(screen.getByRole('button', { name: 'Pause new interviews' }));
    expect(await screen.findByText('Paused')).toBeInTheDocument();
    expect(screen.getByText('New interviews are paused; the 3 already in progress can finish.')).toHaveFocus();
    expect(shellRefreshed).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Take participants again' }));
    expect(await screen.findByText('Taking participants')).toBeInTheDocument();
    expect(screen.getByText('Taking participants again.')).toHaveFocus();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pause new interviews' })).toBeInTheDocument();
  });

  it('makes a named link, shows its address once to copy, and lists the link without it afterwards', async () => {
    await open('day1');
    fireEvent.click(within(links()).getByRole('button', { name: 'Make a link' }));
    const name = within(links()).getByRole('textbox', { name: 'Name' });
    expect(name).toHaveFocus();
    fireEvent.change(name, { target: { value: 'Panel A' } });
    fireEvent.click(within(links()).getByRole('radio', { name: 'After 30 days' }));
    fireEvent.click(within(links()).getByRole('button', { name: 'Make link' }));

    const made = await within(links()).findByRole('group', { name: 'Link “Panel A” made' });
    await waitFor(() => expect(made).toHaveFocus());
    expect(made).toHaveTextContent('Copy this participant link now; its address won’t be shown again.');
    const address = within(made).getByRole<HTMLInputElement>('textbox', { name: 'Address of Panel A' }).value;
    expect(address).toMatch(/^https:\/\/.+\/p\/.+/);
    fireEvent.click(within(made).getByRole('button', { name: 'Copy link' }));
    expect(await within(made).findByText('Copied.')).toBeInTheDocument();
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(address);

    const row = within(links()).getByRole('listitem');
    expect(row).toHaveTextContent('Panel A');
    expect(row).toHaveTextContent(/expires .+ · no interviews/);
    expect(row).not.toHaveTextContent(address);
    expect(within(links()).queryByText('No participant link yet.')).not.toBeInTheDocument();

    fireEvent.click(within(made).getByRole('button', { name: 'Done' }));
    expect(within(links()).queryByRole('group', { name: 'Link “Panel A” made' })).not.toBeInTheDocument();
    expect(within(links()).getByRole('button', { name: 'Make a link' })).toHaveFocus();
  });

  it('focuses the Name field rather than a stale Make trigger when dismissing LinkMade while the form is open', async () => {
    await open('day1');
    fireEvent.click(within(links()).getByRole('button', { name: 'Make a link' }));
    fireEvent.change(within(links()).getByRole('textbox', { name: 'Name' }), { target: { value: 'Panel A' } });
    fireEvent.click(within(links()).getByRole('button', { name: 'Make link' }));

    const made = await within(links()).findByRole('group', { name: 'Link “Panel A” made' });
    fireEvent.click(within(links()).getByRole('button', { name: 'Make a link' }));
    const nameInput = within(links()).getByRole('textbox', { name: 'Name' });

    fireEvent.click(within(made).getByRole('button', { name: 'Done' }));
    expect(nameInput).toHaveFocus();
  });

  it('names a link left unnamed by the day it was made', async () => {
    await open('day1');
    fireEvent.click(within(links()).getByRole('button', { name: 'Make a link' }));
    fireEvent.click(within(links()).getByRole('button', { name: 'Make link' }));
    expect(await within(links()).findByRole('listitem')).toHaveTextContent(/^Link made \d+ \w+ \d{4}/);
  });

  it('makes a link while new interviews are paused', async () => {
    await open('paused');
    fireEvent.click(within(links()).getByRole('button', { name: 'Make a link' }));
    fireEvent.change(within(links()).getByRole('textbox', { name: 'Name' }), { target: { value: 'Second wave' } });
    fireEvent.click(within(links()).getByRole('button', { name: 'Make link' }));
    expect(await within(links()).findByRole('group', { name: 'Link “Second wave” made' })).toBeInTheDocument();
    expect(within(links()).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('Paused')).toBeInTheDocument();
  });

  it('revokes a link where it is listed and reports the interviews that ended with it', async () => {
    await open('day10');
    const row = () => within(links()).getAllByRole('listitem').find((item) => item.textContent?.startsWith('Panel A'))!;
    expect(row()).toHaveTextContent(/no expiry · 31 interviews/);
    fireEvent.click(within(row()).getByRole('button', { name: 'Revoke Panel A' }));
    const question = within(row()).getByRole('group', { name: 'Revoke Panel A?' });
    expect(question).toHaveTextContent('Anyone opening it from now on is turned away.');
    fireEvent.click(within(question).getByRole('button', { name: 'Revoke Panel A' }));

    const report = await within(links()).findByText('Revoked Panel A. Ended 3 interviews in progress: 1 kept as unfinished, 2 deleted.');
    await waitFor(() => expect(report).toHaveFocus());
    // The one interview kept when the link was revoked came through it.
    expect(row()).toHaveTextContent(/revoked .+ · 32 interviews/);
    expect(within(row()).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByText(/^\d+ in progress/)).not.toBeInTheDocument();
    expect(screen.queryByText('None in progress.')).not.toBeInTheDocument();
  });

  it.each(FIXTURES.flatMap((fixture) => ROLES.map((role) => [fixture, role] as const)))(
    'reads cold on %s as %s, with no system words; a reader is offered no action',
    async (fixture, role) => {
      await open(fixture, role);
      const body = document.body.cloneNode(true) as HTMLElement;
      body.querySelectorAll('script').forEach((script) => script.remove());
      const page = body.textContent ?? '';
      expect(page).not.toMatch(/revision|session|synthesis|digest|undefined|NaN|\bnull\b|lapsed|concluded|discard/i);
      const actions = screen.queryAllByRole('button');
      if (role === 'reader') {
        expect(actions).toHaveLength(0);
        expect(screen.getByText(/You can read this project/)).toBeInTheDocument();
      } else {
        expect(actions.map((button) => button.textContent)).toContain(fixture === 'paused' ? 'Take participants again' : 'Pause new interviews');
        expect(within(links()).getByRole('button', { name: 'Make a link' })).toBeInTheDocument();
      }
    },
  );

  describe('when the store does not do what was asked', () => {
    it('says a pause was refused because the person’s role changed, and leaves the state as it is', async () => {
      const study = await open('day10');
      study.refuseNext('setCollecting', 'forbidden');
      fireEvent.click(screen.getByRole('button', { name: 'Pause new interviews' }));
      // Once, where focus lands.
      expect(await screen.findByText('Your role in this project no longer lets you change this study. Nothing was changed.')).toHaveFocus();
      expect(screen.getByText('Taking participants')).toBeInTheDocument();
    });

    it('shows the study as the shell reads it again when a pause may or may not have happened', async () => {
      const study = await open('day10');
      await study.port('write').setCollecting({ studyId: STUDY_ID, collecting: 'paused' });
      study.refuseNext('setCollecting', 'ambiguous');
      fireEvent.click(screen.getByRole('button', { name: 'Pause new interviews' }));
      expect(await screen.findByText('Paused')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Take participants again' })).toBeInTheDocument();
      expect(screen.getByText(/We couldn’t confirm whether that went through/)).toHaveFocus();
    });

    it('lets a newer read by the shell stand over what this page confirmed earlier', async () => {
      const study = await open('day10');
      fireEvent.click(screen.getByRole('button', { name: 'Pause new interviews' }));
      await screen.findByText('Paused');
      await study.port('write').setCollecting({ studyId: STUDY_ID, collecting: 'open' });
      study.refuseNext('setCollecting', 'ambiguous');
      fireEvent.click(screen.getByRole('button', { name: 'Take participants again' }));
      expect(await screen.findByText('Taking participants')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Pause new interviews' })).toBeInTheDocument();
    });

    it('reads the study again when ending may or may not have happened, and shows it as it is', async () => {
      const study = await open('day10');
      fireEvent.click(screen.getByRole('button', { name: 'End all interviews now' }));
      study.refuseNext('endInProgress', 'ambiguous');
      study.join(5, 'link-panel-a');
      fireEvent.click(screen.getByRole('button', { name: 'End them now' }));
      expect(await screen.findByText(/We couldn’t confirm whether that went through/)).toBeInTheDocument();
      expect(screen.getByText('4 in progress (3 on version 5, 1 on version 4).')).toBeInTheDocument();
      expect(screen.queryByText(/^Ended/)).not.toBeInTheDocument();
    });

    it('says the study could not be read when it opens, and reads it when asked again', async () => {
      const study = memoryStudy(fixtureStudy('day10', NOW).start);
      study.refuseNext('listLinks', 'held');
      render(<Opened study={study} as="owner" />);
      expect(await screen.findByText('The installation is not answering at the moment. Try again in a few minutes.')).toBeInTheDocument();
      const heading = screen.getByRole('heading', { level: 1, name: 'Overview' });
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByText('3 in progress (2 on version 5, 1 on version 4).')).toBeInTheDocument();
      // The frame stays as it was: its heading is not drawn again, so focus is not pulled back to it.
      expect(screen.getByRole('heading', { level: 1, name: 'Overview' })).toBe(heading);
    });

    it('keeps what was read and offers to try again when the study cannot be read after an action', async () => {
      const study = await open('day10');
      fireEvent.click(screen.getByRole('button', { name: 'End all interviews now' }));
      study.refuseNext('countInProgress', 'unavailable');
      fireEvent.click(screen.getByRole('button', { name: 'End them now' }));
      expect(await screen.findByText('Ended 3: 1 kept as unfinished, 2 deleted.')).toBeInTheDocument();
      expect(screen.getByText(/The study could not be read just now\. What is below is from the last time it could be read\./)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(screen.queryByText(/The study could not be read just now/)).not.toBeInTheDocument());
      expect(screen.queryByText(/^\d+ in progress/)).not.toBeInTheDocument();
      expect(screen.queryByText('None in progress.')).not.toBeInTheDocument();
    });

    it('collects continuation pages for interviews and links, and refuses a non-advancing cursor', async () => {
      const base = memoryStudy(fixtureStudy('day10', NOW).start);
      const found = base.found();
      const raw = base.port('owner');
      const allInterviews = (await raw.listInterviews({ studyId: STUDY_ID }) as { status: 'interviews'; interviews: import('@/lib/storage/methods').InterviewListItem[] }).interviews;
      const allLinks = (await raw.listLinks({ studyId: STUDY_ID }) as { status: 'links'; links: import('@/lib/storage/methods').LinkListItem[] }).links;
      const interviewCursors: Array<string | undefined> = [];
      const pagedPort = {
        ...raw,
        async listInterviews({ cursor }: { studyId: string; cursor?: string }) {
          interviewCursors.push(cursor);
          if (!cursor) return { status: 'interviews' as const, interviews: allInterviews.slice(0, 20), nextCursor: 'page-2' };
          return { status: 'interviews' as const, interviews: allInterviews.slice(20) };
        },
        async listLinks({ cursor }: { studyId: string; cursor?: string }) {
          if (!cursor) return { status: 'links' as const, links: allLinks.slice(0, 1), nextCursor: 'links-2' };
          return { status: 'links' as const, links: allLinks.slice(1) };
        },
      };

      const { unmount } = render(
        <OverviewPlace frame={{ ...FRAME, role: 'owner' }} found={found} refresh={() => {}} port={pagedPort} memos={null} />,
      );
      expect(await screen.findByText('41 interviews: 37 complete, 4 kept unfinished.')).toBeInTheDocument();
      expect(interviewCursors).toEqual([undefined, 'page-2']);
      unmount();

      const loopingPort = {
        ...raw,
        async listInterviews() {
          return { status: 'interviews' as const, interviews: allInterviews.slice(0, 1), nextCursor: 'stuck' };
        },
      };
      render(<OverviewPlace frame={{ ...FRAME, role: 'owner' }} found={found} refresh={() => {}} port={loopingPort} memos={null} />);
      expect(await screen.findByText('The study could not be read just now.')).toBeInTheDocument();
    });
  });
});
