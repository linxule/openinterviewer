import { fireEvent, render, screen, within } from '@testing-library/react';
import { useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Button, InlineLink, Stage, useFocusNext } from '@/components/ui';

describe('Stage', () => {
  it('opens in place from Change or its settled summary row and hands focus synchronously between heading and trigger', () => {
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
          <p>Guide editor blocks</p>
        </Stage>
      );
    }

    render(<SingleStage />);
    const region = screen.getByRole('region', { name: '1. Interview guide' });
    expect(region).toHaveAttribute('id', 'guide');
    expect(region).toHaveTextContent('4 blocks · Opening, 2 questions, closing');
    expect(screen.queryByText('Guide editor blocks')).not.toBeInTheDocument();
    expect(screen.queryByText('Live protocol preview')).not.toBeInTheDocument();

    const changeButton = within(region).getByRole('button', { name: 'Change Interview guide' });
    expect(changeButton).toHaveAttribute('aria-expanded', 'false');
    expect(changeButton).toHaveAttribute('aria-controls', 'guide-body');

    fireEvent.click(changeButton);
    const heading = within(region).getByRole('heading', { level: 2, name: '1. Interview guide' });
    expect(heading).toHaveFocus();
    expect(screen.getByText('Given to the interviewer as what to ask, in this order.')).toBeInTheDocument();
    expect(screen.getByText('Guide editor blocks')).toBeInTheDocument();
    expect(screen.getByText('Live protocol preview')).toBeInTheDocument();
    expect(region).not.toHaveTextContent('4 blocks · Opening, 2 questions, closing');

    const doneButton = within(region).getByRole('button', { name: 'Done Interview guide' });
    expect(doneButton).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(doneButton);

    const restoredChange = within(region).getByRole('button', { name: 'Change Interview guide' });
    expect(restoredChange).toHaveFocus();
    expect(screen.queryByText('Guide editor blocks')).not.toBeInTheDocument();

    // Clicking anywhere on the settled summary row also opens the stage once and focuses its heading.
    fireEvent.click(screen.getByText('4 blocks · Opening, 2 questions, closing'));
    expect(within(region).getByRole('heading', { level: 2, name: '1. Interview guide' })).toHaveFocus();
    expect(screen.getByText('Guide editor blocks')).toBeInTheDocument();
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

  it('shows reader role by absence of Change, Done, and Continue controls when canEdit is false', () => {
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

  it('renders the interactive 3-stage specimen cleanly with live preview and stage progression', async () => {
    const { Specimen } = await import('@/app/dev/system/Specimen');
    render(<Specimen />);

    const stage1 = screen.getByRole('region', { name: '1. Reading focus and output language' });
    expect(within(stage1).getByText('Analysis protocol preview')).toBeInTheDocument();

    fireEvent.click(within(stage1).getByRole('button', { name: 'Continue' }));
    const stage2Heading = screen.getByRole('heading', { level: 2, name: '2. Codebook' });
    expect(stage2Heading).toHaveFocus();
  });
});
