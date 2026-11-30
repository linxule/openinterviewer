import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Button } from '@/components/ui';

describe('Button', () => {
  it('is a native button that keeps the type it is given', () => {
    render(
      <form>
        <Button type="submit" variant="primary">Save</Button>
        <Button>Cancel</Button>
      </form>
    );
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('type', 'submit');
    expect(screen.getByRole('button', { name: 'Cancel' }).tagName).toBe('BUTTON');
  });

  it('lets a caller class win over the variant (cn merge)', () => {
    render(<Button variant="primary" className="px-8">Delete</Button>);
    const classes = screen.getByRole('button', { name: 'Delete' }).className.split(/\s+/);
    expect(classes).toContain('px-8');
    expect(classes).not.toContain('px-4');
  });
});
