import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Field } from '@/components/ui';

describe('Field', () => {
  it('labels the control implicitly (nested in <label>) when htmlFor is omitted', () => {
    render(
      <Field label="Study name">
        <input />
      </Field>
    );
    expect(screen.getByLabelText('Study name')).toBeInTheDocument();
  });

  it('also wires an explicit id when htmlFor is given', () => {
    render(
      <Field label="Study name" htmlFor="study-name">
        <input />
      </Field>
    );
    const input = screen.getByLabelText('Study name');
    expect(input).toHaveAttribute('id', 'study-name');
  });

  it('warns and skips cloning when the child is a Fragment', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    render(
      <Field label="Study name">
        <>
          <input />
        </>
      </Field>
    );
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('marks the control invalid and described by its error, which carries the alert sign', () => {
    render(
      <Field label="Your name" error="That name is too long.">
        <input />
      </Field>
    );
    const input = screen.getByLabelText('Your name');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('That name is too long.');
    expect(input).toHaveClass('border-b-2');
    expect(input).not.toHaveClass('border-error');
    expect(input).not.toHaveClass('border-l-4');
    expect(screen.getByText('That name is too long.').querySelector('svg')).not.toBeNull();
  });

  it('omits CONTROL chrome on native file inputs while preserving label, id, error description and caller classes', () => {
    render(
      <Field label="Transcript file" htmlFor="transcript-file" error="Choose a plain-text file.">
        <input type="file" className="custom-file" />
      </Field>
    );
    const input = screen.getByLabelText('Transcript file');
    expect(input).toHaveAttribute('id', 'transcript-file');
    expect(input).toHaveAttribute('type', 'file');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Choose a plain-text file.');
    expect(input).toHaveClass('custom-file');
    expect(input).not.toHaveClass('bg-paper-2', 'border-b-2', 'border-ink-400', 'border-error');
  });
});
