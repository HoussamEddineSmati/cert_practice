import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Segmented } from '../components/Segmented.tsx';
import { Switch } from '../components/Switch.tsx';

function Setting({ disabled, onChange }: { disabled?: boolean; onChange?: (on: boolean) => void }) {
  const [on, setOn] = useState(false);
  return (
    <Switch
      checked={on}
      disabled={disabled}
      onChange={(event) => {
        setOn(event.target.checked);
        onChange?.(event.target.checked);
      }}
    >
      Shuffle questions
    </Switch>
  );
}

describe('switch', () => {
  it('is announced as a switch named by its label, off and then on', async () => {
    const user = userEvent.setup();
    render(<Setting />);
    const control = screen.getByRole('switch', { name: 'Shuffle questions' });
    expect(control).not.toBeChecked();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await user.click(screen.getByText('Shuffle questions'));
    expect(control).toBeChecked();
  });

  it('turns with the Space key once reached with Tab', async () => {
    const user = userEvent.setup();
    render(<Setting />);
    await user.tab();
    const control = screen.getByRole('switch');
    expect(control).toHaveFocus();
    await user.keyboard(' ');
    expect(control).toBeChecked();
    await user.keyboard(' ');
    expect(control).not.toBeChecked();
  });

  it('does not turn while disabled', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Setting disabled onChange={onChange} />);
    await user.click(screen.getByText('Shuffle questions'));
    expect(screen.getByRole('switch')).toBeDisabled();
    expect(screen.getByRole('switch')).not.toBeChecked();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('segmented buttons', () => {
  it('keeps the buttons in a named group, its thumb out of the accessibility tree', () => {
    const { container } = render(
      <Segmented aria-label="Show questions">
        <button type="button" aria-pressed="true">
          All
        </button>
        <button type="button" aria-pressed="false">
          Flagged
        </button>
      </Segmented>,
    );
    expect(screen.getByRole('group', { name: 'Show questions' })).toHaveClass('segmented');
    expect(screen.getAllByRole('button')).toHaveLength(2);
    expect(container.querySelector('.segmented-thumb')).toHaveAttribute('aria-hidden', 'true');
    // Nothing to measure here, so the pressed button is left to draw itself.
    expect(container.querySelector('.segmented')).not.toHaveClass('has-thumb');
  });
});
