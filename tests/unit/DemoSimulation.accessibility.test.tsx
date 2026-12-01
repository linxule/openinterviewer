import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import DemoSimulation from '@/components/DemoSimulation';

function beginDemo() {
  fireEvent.click(screen.getByRole('button', { name: /begin scripted interview/i }));
}

function completeProjectPath() {
  fireEvent.click(screen.getByRole('button', { name: /useful for a work project/i }));
  fireEvent.click(screen.getByRole('button', { name: /forgotten which project/i }));
  fireEvent.click(screen.getByRole('button', { name: /one-line note in my own words/i }));
}

describe('DemoSimulation', () => {
  it('presents a study on its colour ground, a persistent disclosure, and synchronous focus into choices', () => {
    const { container } = render(<DemoSimulation />);

    expect(container.querySelector('[data-ground="teal"]')).not.toBeNull();
    expect(container.querySelector('[data-surface="sheet"]')).not.toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: /see an interview become a reading/i })).toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: /demo disclosure/i })).toHaveTextContent(/maya is fictional/i);

    beginDemo();

    expect(screen.getByRole('heading', { level: 1, name: /scripted interview/i })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/question 1 of 3/i);
    const group = screen.getByRole('group', { name: /choose maya’s answer/i });
    expect(group).toHaveFocus();
    expect(screen.getByRole('button', { name: /useful for a work project/i })).toBeInTheDocument();
  });

  it('closes the loop from an adaptive branch to human marks, model suggestions, and citation trace', () => {
    render(<DemoSimulation />);
    beginDemo();
    completeProjectPath();

    expect(screen.getByRole('status')).toHaveTextContent(/interview complete/i);
    expect(screen.getByText(/compare this account with other interviews/i)).toBeInTheDocument();
    const viewReadingButton = screen.getByRole('button', { name: /see researcher reading/i });
    expect(viewReadingButton).toHaveFocus();

    fireEvent.click(viewReadingButton);

    const readingHeading = screen.getByRole('heading', { level: 1, name: /illustrative reading/i });
    expect(readingHeading).toHaveFocus();
    expect(screen.getByTestId('demo-insight-disclosure')).toHaveTextContent(/no model analyzed maya/i);
    expect(screen.getByText(/lost context creates re-entry work/i)).toBeInTheDocument();
    expect(screen.getByText(/marked by ana silva:/i)).toBeInTheDocument();
    expect(screen.getByText(/suggested passage:/i)).toBeInTheDocument();

    // Keeping a model suggestion promotes it to Kept by Ana Silva and focuses Undo keep synchronously.
    fireEvent.click(screen.getByRole('button', { name: /keep suggestion/i }));
    expect(screen.getByText(/kept by ana silva:/i)).toBeInTheDocument();
    const undoButton = screen.getByRole('button', { name: /undo keep/i });
    expect(undoButton).toHaveFocus();

    fireEvent.click(undoButton);
    expect(screen.getByText(/suggested passage:/i)).toBeInTheDocument();
  });

  it('keeps the alternate project evidence aligned with its branch-level reading', () => {
    render(<DemoSimulation />);
    beginDemo();

    fireEvent.click(screen.getByRole('button', { name: /useful for a work project/i }));
    fireEvent.click(screen.getByRole('button', { name: /could not remember why i had saved it/i }));
    fireEvent.click(screen.getByRole('button', { name: /project name and the question/i }));
    fireEvent.click(screen.getByRole('button', { name: /see researcher reading/i }));

    expect(screen.getAllByText(/could not remember why i had saved it/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/lost context creates re-entry work/i)).toBeInTheDocument();
    expect(screen.getByText(/reconstructing purpose becomes part of the cost/i)).toBeInTheDocument();
  });

  it('changes both the probe and the illustrative reading when another path is chosen', () => {
    render(<DemoSimulation />);
    beginDemo();

    fireEvent.click(screen.getByRole('button', { name: /headline made me curious/i }));
    expect(screen.getByText(/curiosity was enough to save it/i)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/path: fading curiosity/i);

    fireEvent.click(screen.getByRole('button', { name: /dozens of saved pieces/i }));
    fireEvent.click(screen.getByRole('button', { name: /older items quietly expire/i }));
    fireEvent.click(screen.getByRole('button', { name: /see researcher reading/i }));

    expect(screen.getByText(/saved curiosity becomes undifferentiated backlog/i)).toBeInTheDocument();
    expect(screen.getByText(/original spark restored or permission for the item to disappear/i)).toBeInTheDocument();
  });

  it('traces a citation back to the transcript with Turn trace-draw and replays cleanly', () => {
    render(<DemoSimulation />);
    beginDemo();
    completeProjectPath();
    fireEvent.click(screen.getByRole('button', { name: /see researcher reading/i }));

    fireEvent.click(screen.getByRole('button', { name: /trace in transcript/i }));

    const tracedTurn = screen.getByTestId('demo-evidence-turn');
    expect(tracedTurn).toHaveFocus();
    expect(tracedTurn.querySelector('.trace-draw')).not.toBeNull();
    expect(screen.getByRole('button', { name: /return to researcher reading/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /return to researcher reading/i }));
    fireEvent.click(screen.getByRole('button', { name: /replay another path/i }));

    expect(screen.getByRole('status')).toHaveTextContent(/question 1 of 3/i);
    expect(screen.queryByText(/path: project context/i)).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: /choose maya’s answer/i })).toHaveFocus();
  });
});
