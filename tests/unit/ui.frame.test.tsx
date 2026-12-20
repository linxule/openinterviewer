import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Button, PLACES, PageHeading, StudyFrame } from '@/components/ui';

function frame(props: Partial<Parameters<typeof StudyFrame>[0]> = {}) {
  return (
    <StudyFrame
      studyId="s1"
      studyName="Classroom AI, spring"
      project={{ name: 'Teachers and AI', href: '/projects/p1' }}
      place="interviews"
      heading="Interview 12"
      role="write"
      {...props}
    >
      <p>Body</p>
    </StudyFrame>
  );
}

describe('StudyFrame', () => {
  it('defines the six study places in frame order', () => {
    expect(PLACES).toEqual([
      { id: 'overview', label: 'Overview', segment: '' },
      { id: 'interview-protocol', label: 'Interview protocol', segment: '/interview-protocol' },
      { id: 'interviews', label: 'Interviews', segment: '/interviews' },
      { id: 'analysis-protocol', label: 'Analysis protocol', segment: '/analysis-protocol' },
      { id: 'analysis', label: 'Analysis', segment: '/analysis' },
      { id: 'files', label: 'Files', segment: '/files' },
    ]);
  });

  it('offers only the Interview protocol for a study not saved yet, and says so', () => {
    render(frame({ place: 'interview-protocol', heading: 'Interview protocol', unsaved: true }));
    const nav = screen.getByRole('navigation', { name: 'Study' });
    expect(within(nav).getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Interview protocol', '/studies/s1/interview-protocol'],
    ]);
    expect(screen.getByText('Not saved yet')).toBeInTheDocument();
  });

  it('links the six places, marks the current one, and lands focus on the heading', () => {
    render(frame());
    const nav = screen.getByRole('navigation', { name: 'Study' });
    const links = within(nav).getAllByRole('link');
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Overview', '/studies/s1'],
      ['Interview protocol', '/studies/s1/interview-protocol'],
      ['Interviews', '/studies/s1/interviews'],
      ['Analysis protocol', '/studies/s1/analysis-protocol'],
      ['Analysis', '/studies/s1/analysis'],
      ['Files', '/studies/s1/files'],
    ]);
    expect(within(nav).getByRole('link', { name: 'Interviews' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('heading', { level: 1, name: 'Interview 12' })).toHaveFocus();
    expect(screen.getByRole('link', { name: 'Teachers and AI' })).toHaveAttribute('href', '/projects/p1');
  });

  it('moves focus to the new heading when the place changes', () => {
    const { rerender } = render(frame());
    screen.getByRole('link', { name: 'Teachers and AI' }).focus();
    rerender(frame({ place: 'analysis', heading: 'Analysis' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Analysis' })).toHaveFocus();
  });

  it('selects places and a project without rendering route links', () => {
    const onSelectPlace = vi.fn();
    const onSelect = vi.fn();
    const { rerender } = render(frame({ project: { name: 'Reading habits project', onSelect }, onSelectPlace }));
    const nav = screen.getByRole('navigation', { name: 'Study' });
    expect(within(nav).queryByRole('link')).not.toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: 'Interviews' })).toHaveAttribute('aria-current', 'page');
    fireEvent.click(within(nav).getByRole('button', { name: 'Analysis' }));
    expect(onSelectPlace).toHaveBeenCalledWith('analysis');
    fireEvent.click(screen.getByRole('button', { name: 'Reading habits project' }));
    expect(onSelect).toHaveBeenCalledOnce();

    rerender(frame({ project: { name: 'Reading habits project' }, onSelectPlace }));
    expect(screen.getByText('Reading habits project').tagName).toBe('SPAN');
  });

  it('says once that a reader can read, and says nothing to an editor', () => {
    const { rerender } = render(frame({ role: 'read' }));
    expect(screen.getByText('You can read this project')).toBeInTheDocument();
    rerender(frame({ role: 'write' }));
    expect(screen.queryByText(/You can read/)).not.toBeInTheDocument();
  });

  it('collapses a place echo heading to sr-only without extra top gap, while keeping focus', () => {
    const { rerender } = render(frame({ place: 'interview-protocol', heading: 'Interview protocol' }));
    const echoHeading = screen.getByRole('heading', { level: 1, name: 'Interview protocol' });
    expect(echoHeading).toHaveClass('sr-only');
    expect(echoHeading).toHaveFocus();
    expect(screen.getByText('Body').parentElement).not.toHaveClass('mt-8');

    // Keep focus on the same h1 DOM node when actions arrive asynchronously for the same place title.
    rerender(frame({ place: 'overview', heading: 'Overview' }));
    const loadingHeading = screen.getByRole('heading', { level: 1, name: 'Overview' });
    expect(loadingHeading).toHaveClass('sr-only');
    expect(loadingHeading).toHaveFocus();
    rerender(frame({ place: 'overview', heading: 'Overview', actions: <Button>Pause</Button> }));
    const withActions = screen.getByRole('heading', { level: 1, name: 'Overview' });
    expect(withActions).toBe(loadingHeading);
    expect(withActions).not.toHaveClass('sr-only');
    expect(withActions).toHaveFocus();
    expect(screen.getByText('Body').parentElement).toHaveClass('mt-8');

    // Keep visible whenever heading differs from the active place label.
    rerender(frame({ place: 'interviews', heading: 'Interview 12' }));
    const distinctHeading = screen.getByRole('heading', { level: 1, name: 'Interview 12' });
    expect(distinctHeading).not.toHaveClass('sr-only');
    expect(screen.getByText('Body').parentElement).toHaveClass('mt-8');
  });

  it('keeps clickable project links styled with text-action', () => {
    render(frame());
    expect(screen.getByRole('link', { name: 'Teachers and AI' })).toHaveClass('text-action');
  });

  it('renders PageHeading as an sr-only focused h1 when srOnly is true', () => {
    render(<PageHeading title="Files" srOnly />);
    const h1 = screen.getByRole('heading', { level: 1, name: 'Files' });
    expect(h1).toHaveClass('sr-only');
    expect(h1).toHaveFocus();
  });
});
