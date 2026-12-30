import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SubmitDialog } from '../features/exam/SubmitDialog.tsx';

const props = {
  open: true,
  total: 5,
  progress: { answered: 3, unanswered: [2, 5], flagged: [4], incomplete: [] },
  phase: 'idle' as const,
  error: '',
};

describe('submit dialog', () => {
  it('lists unanswered and flagged questions with links to them', async () => {
    const onGoto = vi.fn();
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<SubmitDialog {...props} onClose={() => {}} onGoto={onGoto} onSubmit={onSubmit} />);

    expect(screen.getByRole('dialog', { name: 'Submit exam?' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Unanswered (2)' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Marked for review (1)' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Go to question 5' }));
    expect(onGoto).toHaveBeenCalledWith(4);
    await user.click(screen.getByRole('button', { name: 'Submit exam' }));
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('blocks a second submit while one is running and shows a failure', () => {
    const { rerender } = render(
      <SubmitDialog {...props} phase="submitting" onClose={() => {}} onGoto={() => {}} onSubmit={() => {}} />,
    );
    expect(screen.getByRole('button', { name: 'Submitting' })).toBeDisabled();
    rerender(<SubmitDialog {...props} error="Some answers are not saved yet." onClose={() => {}} onGoto={() => {}} onSubmit={() => {}} />);
    expect(screen.getByRole('alert')).toHaveTextContent('not saved');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
  });
});
