import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Button, Facts, LinkLine, LinkMade, PageHeading, SearchField } from '@/components/ui';

describe('PageHeading', () => {
  it('is the page’s one h1, takes focus when it arrives, and keeps its actions beside it', () => {
    render(<PageHeading title="Studies" actions={<Button>New study</Button>} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Studies' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'New study' })).toBeInTheDocument();
  });
});

describe('Facts', () => {
  it('joins short facts with a middle dot and skips the ones that are not there', () => {
    const { container } = render(<Facts items={['Made 20 Nov', null, 'no expiry', false, '31 interviews']} />);
    expect(container).toHaveTextContent(/^Made 20 Nov · no expiry · 31 interviews$/);
  });
});

describe('SearchField', () => {
  it('is a named search landmark that submits its words and announces what matched', () => {
    const onSearch = vi.fn();
    render(<SearchField label="Search interviews" onSearch={onSearch} status="2 interviews match P-7Q4" />);
    const search = screen.getByRole('search', { name: 'Search interviews' });
    fireEvent.change(within(search).getByRole('searchbox', { name: 'Search interviews' }), { target: { value: 'P-7Q4' } });
    fireEvent.submit(search);
    expect(onSearch).toHaveBeenCalledWith('P-7Q4');
    expect(screen.getByRole('status')).toHaveTextContent('2 interviews match P-7Q4');
  });
});

describe('LinkLine and LinkMade', () => {
  it('shows a participant link by its name and facts, with the owner’s controls', () => {
    render(
      <ul>
        <LinkLine name="Panel A" facts={['Made 20 Nov', 'no expiry', '31 interviews']} controls={<Button variant="text">Revoke</Button>} />
      </ul>
    );
    const row = screen.getByRole('listitem');
    expect(row).toHaveTextContent(/^Panel AMade 20 Nov · no expiry · 31 interviewsRevoke$/);
  });

  it('shows a new link’s address once, copies it, and says so', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<LinkMade name="Panel B" url="https://interviews.example/p/abc123" />);
    expect(screen.getByText('Copy this participant link now; its address won’t be shown again.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Address of Panel B' })).toHaveAttribute('readonly');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    });
    expect(writeText).toHaveBeenCalledWith('https://interviews.example/p/abc123');
    expect(screen.getByRole('status')).toHaveTextContent('Copied.');
  });
});
