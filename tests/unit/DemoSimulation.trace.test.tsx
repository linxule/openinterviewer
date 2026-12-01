import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import DemoSimulation from '@/components/DemoSimulation';

function beginDemo() {
  fireEvent.click(screen.getByRole('button', { name: /begin scripted interview/i }));
}

function completeProjectPath() {
  fireEvent.click(screen.getByRole('button', { name: /useful for a work project/i }));
  fireEvent.click(screen.getByRole('button', { name: /forgotten which project/i }));
  fireEvent.click(screen.getByRole('button', { name: /one-line note in my own words/i }));
}

describe('DemoSimulation trace grammar', () => {
  it('shows the reading-view citation unfolded with its interviewer question and toggles cleanly, including Escape', () => {
    render(<DemoSimulation />);
    beginDemo();
    completeProjectPath();
    fireEvent.click(screen.getByRole('button', { name: /see researcher reading/i }));

    const trigger = screen.getByRole('button', { name: 't.4' });
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('region', { name: 't.4' })).toHaveTextContent(/forgotten which project it was for/i);
    expect(screen.getByRole('region', { name: 't.4' })).toHaveTextContent(/when you came back, what got in the way/i);
    expect(screen.getByText('Maya · Interview 1 · turn 4')).toBeInTheDocument();

    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: 't.4' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('region', { name: 't.4' })).toHaveTextContent(/forgotten which project it was for/i);
  });

  it('keeps the log and status regions as siblings, one of each, on the interview view without coordinates until traced', () => {
    const { container } = render(<DemoSimulation />);
    beginDemo();

    const statusNodes = screen.getAllByRole('status');
    const logNodes = container.querySelectorAll('[role="log"]');

    expect(statusNodes).toHaveLength(1);
    expect(logNodes).toHaveLength(1);
    expect(logNodes[0].contains(statusNodes[0])).toBe(false);
    expect(screen.queryByText('t. 1')).not.toBeInTheDocument();
  });

  it('carries no icon svgs across intro, interview, or reading views', () => {
    const { container } = render(<DemoSimulation />);
    expect(container.querySelectorAll('svg')).toHaveLength(0);

    beginDemo();
    expect(container.querySelectorAll('svg')).toHaveLength(0);

    completeProjectPath();
    fireEvent.click(screen.getByRole('button', { name: /see researcher reading/i }));
    expect(container.querySelectorAll('svg')).toHaveLength(0);
  });
});
