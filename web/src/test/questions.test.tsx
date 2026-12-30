import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { Answer, SessionQuestion } from '../../../shared/contract.ts';
import { QuestionView } from '../features/questions/registry.tsx';
import type { ReviewData } from '../features/questions/types.ts';
import { ids, matching, multiple, ordering, single } from './fixtures.ts';

function setup(question: SessionQuestion, review?: ReviewData, initial: Answer | null = null) {
  const onChange = vi.fn<(answer: Answer | null) => void>();
  function Harness() {
    const [answer, setAnswer] = useState(initial);
    return (
      <QuestionView
        question={question}
        answer={answer}
        review={review}
        onChange={(next) => {
          onChange(next);
          setAnswer(next);
        }}
      />
    );
  }
  render(<Harness />);
  return { onChange, user: userEvent.setup() };
}

describe('single, true-false and yes-no', () => {
  it('uses native radios and keeps one selection', async () => {
    const { onChange, user } = setup(single);
    await user.click(screen.getByRole('radio', { name: 'Alpha' }));
    await user.click(screen.getByRole('radio', { name: 'Bravo' }));
    expect(onChange).toHaveBeenLastCalledWith({ type: 'choice', optionIds: ['b'] });
    expect(screen.getByRole('radio', { name: 'Alpha' })).not.toBeChecked();
  });

  it('can be answered with the keyboard alone', async () => {
    const { onChange, user } = setup(single);
    await user.tab();
    await user.keyboard(' ');
    expect(onChange).toHaveBeenLastCalledWith({ type: 'choice', optionIds: ['a'] });
  });

  it('shows the key, the learner’s choice and the notes in review', () => {
    setup(single, { key: { type: 'choice', optionIds: ['b'] }, optionNotes: { a: 'Alpha is not a command.' } }, {
      type: 'choice',
      optionIds: ['a'],
    });
    const [alpha, bravo] = screen.getAllByRole('listitem');
    expect(within(alpha!).getByText('Your answer')).toBeInTheDocument();
    expect(within(alpha!).getByText('Incorrect')).toBeInTheDocument();
    expect(within(alpha!).getByText('Alpha is not a command.')).toBeInTheDocument();
    expect(within(bravo!).getByText('Correct answer')).toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  });
});

describe('multiple', () => {
  it('states how many to choose and stops at that number', async () => {
    const { onChange, user } = setup(multiple);
    expect(screen.getByText('Choose 2 answers.', { exact: false })).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'One' }));
    await user.click(screen.getByRole('checkbox', { name: 'Two' }));
    expect(screen.getByRole('checkbox', { name: 'Three' })).toBeDisabled();
    expect(onChange).toHaveBeenLastCalledWith({ type: 'choice', optionIds: ['a', 'b'] });
    await user.click(screen.getByRole('checkbox', { name: 'One' }));
    await user.click(screen.getByRole('checkbox', { name: 'Two' }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });
});

describe('matching', () => {
  it('pairs each prompt through a labelled select', async () => {
    const { onChange, user } = setup(matching);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Queue messages' }), ids.serviceBus);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Store files' }), ids.blob);
    expect(onChange).toHaveBeenLastCalledWith({
      type: 'matching',
      pairs: { [ids.queue]: ids.serviceBus, [ids.files]: ids.blob },
    });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Queue messages' }), '');
    expect(onChange).toHaveBeenLastCalledWith({ type: 'matching', pairs: { [ids.files]: ids.blob } });
  });

  it('shows the correct value beside a wrong one in review', () => {
    const key = { [ids.queue]: ids.serviceBus, [ids.files]: ids.blob };
    setup(matching, { key: { type: 'matching', pairs: key }, optionNotes: {} }, {
      type: 'matching',
      pairs: { [ids.queue]: ids.blob },
    });
    const rows = screen.getAllByRole('listitem');
    expect(within(rows[0]!).getByText('Correct answer')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('Service Bus')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Not matched')).toBeInTheDocument();
  });
});

describe('ordering', () => {
  it('builds, reorders and trims the sequence with buttons', async () => {
    const { onChange, user } = setup(ordering);
    await user.click(screen.getByRole('button', { name: 'Add to answer: Push' }));
    await user.click(screen.getByRole('button', { name: 'Add to answer: Build' }));
    await user.click(screen.getByRole('button', { name: 'Move up: Build' }));
    expect(onChange).toHaveBeenLastCalledWith({ type: 'ordering', order: [ids.build, ids.push] });
    await user.click(screen.getByRole('button', { name: 'Add to answer: Deploy' }));
    // Three of the four items belong in the answer.
    expect(screen.getByRole('button', { name: 'Add to answer: Delete' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Remove: Push' }));
    expect(onChange).toHaveBeenLastCalledWith({ type: 'ordering', order: [ids.build, ids.deploy] });
    expect(screen.getByRole('button', { name: 'Add to answer: Push' })).toHaveFocus();
  });

  it('keeps focus on the moved item for repeated keyboard moves', async () => {
    const { user } = setup(ordering, undefined, { type: 'ordering', order: [ids.build, ids.push, ids.deploy] });
    screen.getByRole('button', { name: 'Move down: Build' }).focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Move down: Build' })).toHaveFocus();
    await user.keyboard('{Enter}');
    // At the bottom the down button is disabled, so focus goes to the up button.
    expect(screen.getByRole('button', { name: 'Move up: Build' })).toHaveFocus();
  });

  it('shows both sequences in review', () => {
    setup(ordering, { key: { type: 'ordering', order: [ids.build, ids.push, ids.deploy] }, optionNotes: {} }, {
      type: 'ordering',
      order: [ids.push, ids.build, ids.deploy],
    });
    expect(screen.getByRole('heading', { name: 'Your sequence' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Correct sequence' })).toBeInTheDocument();
    expect(screen.getAllByText('wrong position')).toHaveLength(2);
  });
});
