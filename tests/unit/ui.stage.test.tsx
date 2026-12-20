import { fireEvent, render, screen, within } from '@testing-library/react';
import { useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Button, Citation, InlineLink, Stage, useFocusNext } from '@/components/ui';

describe('Stage', () => {
  it('omits the Done close button by default when open and settles on Escape with synchronous focus handoff to Change', () => {
    function SingleStage() {
      const [open, setOpen] = useState(false);
      return (
        <Stage
          id="guide"
          step={1}
          title="Interview guide"
          intro="Given to the interviewer as what to ask, in this order."
          open={open}
          onOpen={() => setOpen(true)}
          onClose={() => setOpen(false)}
          summary="4 blocks · Opening, 2 questions, closing"
          aside={<p>Live protocol preview</p>}
        >
          <label htmlFor="guide-q1">Question 1</label>
          <input id="guide-q1" defaultValue="How did you first use it?" />
        </Stage>
      );
    }

    render(<SingleStage />);
    const region = screen.getByRole('region', { name: '1. Interview guide' });
    expect(region).toHaveAttribute('id', 'guide');
    expect(region).toHaveTextContent('4 blocks · Opening, 2 questions, closing');
    expect(screen.queryByLabelText('Question 1')).not.toBeInTheDocument();
    expect(screen.queryByText('Live protocol preview')).not.toBeInTheDocument();

    const changeButton = within(region).getByRole('button', { name: 'Change Interview guide' });
    expect(changeButton).toHaveAttribute('aria-expanded', 'false');
    expect(changeButton).not.toHaveAttribute('aria-controls');
    expect(changeButton).toHaveAttribute('data-stage-trigger', 'open');

    fireEvent.click(changeButton);
    const heading = within(region).getByRole('heading', { level: 2, name: '1. Interview guide' });
    expect(heading).toHaveFocus();
    expect(screen.getByText('Given to the interviewer as what to ask, in this order.')).toBeInTheDocument();
    expect(screen.getByLabelText('Question 1')).toBeInTheDocument();
    expect(screen.getByText('Live protocol preview')).toBeInTheDocument();
    expect(region).not.toHaveTextContent('4 blocks · Opening, 2 questions, closing');

    // No top-right Done button by default (Law 7).
    expect(within(region).queryByRole('button', { name: 'Done Interview guide' })).not.toBeInTheDocument();

    // Pressing Escape inside the open stage settles it and returns focus synchronously to Change.
    const input = screen.getByLabelText('Question 1');
    input.focus();
    fireEvent.keyDown(input, { key: 'Escape' });

    const restoredChange = within(region).getByRole('button', { name: 'Change Interview guide' });
    expect(restoredChange).toHaveFocus();
    expect(screen.queryByLabelText('Question 1')).not.toBeInTheDocument();

    // Clicking anywhere on the settled summary row also opens the stage once and focuses its heading.
    fireEvent.click(screen.getByText('4 blocks · Opening, 2 questions, closing'));
    expect(within(region).getByRole('heading', { level: 2, name: '1. Interview guide' })).toHaveFocus();
    expect(screen.getByLabelText('Question 1')).toBeInTheDocument();
  });

  it('renders an explicit close button only when showCloseButton is true and does not settle on consumed Escape', () => {
    function ExplicitCloseStage() {
      const [open, setOpen] = useState(true);
      const [citationOpen, setCitationOpen] = useState(true);
      return (
        <Stage
          id="focus"
          title="Reading focus"
          open={open}
          onOpen={() => setOpen(true)}
          onClose={() => setOpen(false)}
          showCloseButton
          summary="Notes in English"
        >
          <Citation
            label="t.4"
            question="How did you start?"
            words="My colleague showed me."
            where="Interview 1 · turn 4"
            open={citationOpen}
            onOpenChange={setCitationOpen}
          />
          <input
            aria-label="Custom Escape consumer"
            onKeyDown={(event) => {
              if (event.key === 'Escape') event.preventDefault();
            }}
          />
        </Stage>
      );
    }

    render(<ExplicitCloseStage />);
    const region = screen.getByRole('region', { name: 'Reading focus' });

    // Escape inside an open Citation closes the Citation without collapsing the Stage.
    fireEvent.keyDown(screen.getByText(/My colleague showed me\./), { key: 'Escape' });
    expect(screen.queryByText(/My colleague showed me\./)).not.toBeInTheDocument();
    expect(region).toHaveAttribute('data-stage', 'open');

    // Escape with preventDefault() or IME composition does not collapse the Stage.
    const consumer = screen.getByLabelText('Custom Escape consumer');
    fireEvent.keyDown(consumer, { key: 'Escape' });
    expect(region).toHaveAttribute('data-stage', 'open');
    fireEvent.keyDown(region, { key: 'Escape', isComposing: true });
    expect(region).toHaveAttribute('data-stage', 'open');

    // Explicit Done button works when showCloseButton is true.
    const doneButton = within(region).getByRole('button', { name: 'Done Reading focus' });
    expect(doneButton).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(doneButton);

    expect(region).toHaveAttribute('data-stage', 'settled');
    expect(within(region).getByRole('button', { name: 'Change Reading focus' })).toHaveFocus();
  });

  it('shows dirtyLabel quietly on a settled stage when dirty, and hides it when open or clean', () => {
    const { rerender } = render(
      <Stage
        id="codebook"
        step={2}
        title="Codebook"
        open={false}
        dirty
        onOpen={vi.fn()}
        summary="4 codes"
      >
        <p>Codebook editor</p>
      </Stage>
    );

    const region = screen.getByRole('region', { name: '2. Codebook' });
    expect(within(region).getByText('Changed')).toBeInTheDocument();

    // Custom dirtyLabel is respected while settled.
    rerender(
      <Stage
        id="codebook"
        step={2}
        title="Codebook"
        open={false}
        dirty
        dirtyLabel="Unsaved"
        onOpen={vi.fn()}
        summary="4 codes"
      >
        <p>Codebook editor</p>
      </Stage>
    );
    expect(within(region).getByText('Unsaved')).toBeInTheDocument();

    // Hidden while open.
    rerender(
      <Stage
        id="codebook"
        step={2}
        title="Codebook"
        open={true}
        dirty
        dirtyLabel="Unsaved"
        onOpen={vi.fn()}
        summary="4 codes"
      >
        <p>Codebook editor</p>
      </Stage>
    );
    expect(within(region).queryByText('Unsaved')).not.toBeInTheDocument();

    // Hidden when clean.
    rerender(
      <Stage
        id="codebook"
        step={2}
        title="Codebook"
        open={false}
        dirty={false}
        onOpen={vi.fn()}
        summary="4 codes"
      >
        <p>Codebook editor</p>
      </Stage>
    );
    expect(within(region).queryByText('Changed')).not.toBeInTheDocument();
  });

  it('does not double-fire or hijack interactive controls inside a settled stage', () => {
    const onOpen = vi.fn();
    const onAction = vi.fn();
    render(
      <Stage
        id="consent"
        title="Participant consent"
        open={false}
        onOpen={onOpen}
        changeLabel="Edit"
        actions={<Button variant="text" onClick={onAction}>Preview</Button>}
        summary={<>3 blocks · <InlineLink href="#overview">See framing</InlineLink></>}
      >
        <p>Consent editor</p>
      </Stage>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(onAction).toHaveBeenCalledOnce();
    expect(onOpen).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('link', { name: 'See framing' }));
    expect(onOpen).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Participant consent' }));
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it('progresses across stages via Continue and direct jumps with synchronous heading focus', () => {
    function Sheet() {
      const [active, setActive] = useState<'focus' | 'codebook' | 'models'>('focus');
      const focusRef = useRef<HTMLHeadingElement | null>(null);
      const codebookRef = useRef<HTMLHeadingElement | null>(null);
      const modelsRef = useRef<HTMLHeadingElement | null>(null);
      const focusStage = useFocusNext<'focus' | 'codebook' | 'models'>((to) =>
        ({ focus: focusRef, codebook: codebookRef, models: modelsRef })[to].current
      );

      const jump = (to: 'focus' | 'codebook' | 'models') => {
        focusStage(to);
        setActive(to);
      };

      return (
        <div>
          <Button variant="text" onClick={() => jump('models')}>Jump to #models</Button>
          <Stage
            id="focus"
            step={1}
            title="Reading focus"
            open={active === 'focus'}
            onOpen={() => setActive('focus')}
            onContinue={() => jump('codebook')}
            continueLabel="Continue to codebook"
            headingRef={focusRef}
            summary="Notes in English"
          >
            <p>Focus fields</p>
          </Stage>
          <Stage
            id="codebook"
            step={2}
            title="Codebook"
            open={active === 'codebook'}
            onOpen={() => setActive('codebook')}
            onContinue={() => jump('models')}
            headingRef={(node) => {
              codebookRef.current = node;
            }}
            summary="3 codes"
          >
            <p>Codebook blocks</p>
          </Stage>
          <Stage
            id="models"
            step={3}
            title="Analysis models"
            open={active === 'models'}
            onOpen={() => setActive('models')}
            headingRef={modelsRef}
            summary="Gemini 4 Neon"
          >
            <p>Model choices</p>
          </Stage>
        </div>
      );
    }

    render(<Sheet />);
    fireEvent.click(screen.getByRole('button', { name: 'Continue to codebook' }));
    expect(screen.getByRole('heading', { level: 2, name: '2. Codebook' })).toHaveFocus();
    expect(screen.getByText('Codebook blocks')).toBeInTheDocument();
    expect(screen.queryByText('Focus fields')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Change Reading focus' }));
    expect(screen.getByRole('heading', { level: 2, name: '1. Reading focus' })).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Jump to #models' }));
    expect(screen.getByRole('heading', { level: 2, name: '3. Analysis models' })).toHaveFocus();
    expect(screen.getByText('Model choices')).toBeInTheDocument();
  });

  it('shows reader role by absence of Change, Done, Continue, and Escape closing when canEdit is false', () => {
    const onOpen = vi.fn();
    const onClose = vi.fn();
    const onContinue = vi.fn();
    const { rerender } = render(
      <Stage
        id="guide"
        step={1}
        title="Interview guide"
        open={false}
        canEdit={false}
        onOpen={onOpen}
        onClose={onClose}
        onContinue={onContinue}
        summary="4 blocks"
      >
        <p>Read-only guide</p>
      </Stage>
    );

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('4 blocks'));
    expect(onOpen).not.toHaveBeenCalled();

    rerender(
      <Stage
        id="guide"
        step={1}
        title="Interview guide"
        open={true}
        canEdit={false}
        showCloseButton
        onOpen={onOpen}
        onClose={onClose}
        onContinue={onContinue}
        summary="4 blocks"
        aside={<p>Read-only preview</p>}
      >
        <p>Read-only guide</p>
      </Stage>
    );

    expect(screen.getByText('Read-only guide')).toBeInTheDocument();
    expect(screen.getByText('Read-only preview')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByText('Read-only guide'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('places live aside beside the stage on a responsive two-column grid only while open', () => {
    const { container } = render(
      <Stage
        id="guide"
        title="Interview guide"
        open={true}
        summary="4 blocks"
        aside={<div data-testid="preview">Protocol preview</div>}
      >
        <p>Editor</p>
      </Stage>
    );

    const grid = container.querySelector('#guide > div');
    expect(grid?.className).toContain('lg:grid-cols-[minmax(0,44rem)_minmax(18rem,1fr)]');
    expect(screen.getByTestId('preview')).toBeInTheDocument();
  });

  it('renders the interactive 3-stage specimen cleanly with dirty badge, ModelEffortField, and stage progression', async () => {
    const { Specimen } = await import('@/app/dev/system/Specimen');
    render(<Specimen />);

    const stage1 = screen.getByRole('region', { name: '1. Reading focus and output language' });
    expect(within(stage1).getByText('Analysis protocol preview')).toBeInTheDocument();

    const stage2 = screen.getByRole('region', { name: '2. Codebook' });
    expect(within(stage2).getByText('Changed')).toBeInTheDocument();

    fireEvent.click(within(stage1).getByRole('button', { name: 'Continue' }));
    const stage2Heading = screen.getByRole('heading', { level: 2, name: '2. Codebook' });
    expect(stage2Heading).toHaveFocus();

    fireEvent.click(within(stage2).getByRole('button', { name: 'Continue' }));
    const stage3 = screen.getByRole('region', { name: '3. Analysis models' });
    expect(within(stage3).getByLabelText('Reading and comparison model')).toBeInTheDocument();
    expect(within(stage3).getByLabelText('Thinking')).toBeInTheDocument();
  });
});
