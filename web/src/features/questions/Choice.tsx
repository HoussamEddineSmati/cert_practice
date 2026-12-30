import type { SessionQuestion } from '../../../../shared/contract.ts';
import { Icon } from '../../components/Icon.tsx';
import { RichText } from '../../components/RichText.tsx';
import { plural } from '../../lib/format.ts';
import type { QuestionProps } from './types.ts';

/** All this component reads of a question, so that a sample question will do as well. */
type ChoiceProps = Omit<QuestionProps, 'question'> & {
  question: Pick<SessionQuestion, 'id' | 'type' | 'options' | 'selectCount'>;
};

export function ChoiceQuestion({ question, answer, onChange, disabled, review }: ChoiceProps) {
  const selected = answer?.type === 'choice' ? answer.optionIds : [];
  const multiple = question.type === 'multiple';
  const limit = multiple ? question.selectCount : null;
  const full = limit !== null && selected.length >= limit;
  const correct = review?.key.type === 'choice' ? review.key.optionIds : [];
  const hintId = `${question.id}-hint`;

  const toggle = (optionId: string, checked: boolean) => {
    if (!multiple) {
      onChange({ type: 'choice', optionIds: [optionId] });
      return;
    }
    const next = checked ? [...selected, optionId] : selected.filter((id) => id !== optionId);
    onChange(next.length ? { type: 'choice', optionIds: next } : null);
  };

  const instruction = multiple
    ? limit
      ? `Choose ${plural(limit, 'answer')}.`
      : 'Choose every answer that applies.'
    : 'Choose one answer.';

  if (review) {
    return (
      <ul className="options options-review" aria-label="Options">
        {question.options.map((option) => {
          const isCorrect = correct.includes(option.id);
          const isChosen = selected.includes(option.id);
          const note = review.optionNotes[option.id];
          return (
            <li
              key={option.id}
              className={`option${isCorrect ? ' is-correct' : ''}${isChosen && !isCorrect ? ' is-wrong' : ''}`}
            >
              <span className="option-mark">
                {isCorrect ? <Icon name="check" /> : isChosen ? <Icon name="cross" /> : <Icon name="dash" />}
              </span>
              <div className="option-body">
                <RichText text={option.text} />
                {(isCorrect || isChosen) && (
                  <p className="option-tags">
                    {isChosen && <span className="tag">Your answer</span>}
                    {isCorrect && <span className="tag tag-success">Correct answer</span>}
                    {isChosen && !isCorrect && <span className="tag tag-error">Incorrect</span>}
                  </p>
                )}
                {note && <p className="option-note">{note}</p>}
              </div>
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <fieldset className="options" disabled={disabled} aria-describedby={hintId}>
      <legend className="sr-only">Answer options</legend>
      <p id={hintId} className="instruction">
        {instruction}
        {limit !== null && (
          <span className="instruction-count" aria-live="polite">
            {` ${selected.length} of ${limit} selected.`}
            {full ? ' Clear one to change your choice.' : ''}
          </span>
        )}
      </p>
      {question.options.map((option) => {
        const checked = selected.includes(option.id);
        return (
          <label key={option.id} className={`option${checked ? ' is-selected' : ''}`}>
            <input
              type={multiple ? 'checkbox' : 'radio'}
              name={question.id}
              value={option.id}
              checked={checked}
              disabled={multiple && full && !checked}
              onChange={(event) => toggle(option.id, event.target.checked)}
            />
            <span className="option-body">
              <RichText text={option.text} />
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}
