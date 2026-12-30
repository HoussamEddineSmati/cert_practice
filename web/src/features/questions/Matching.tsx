import { useState } from 'react';
import { Icon } from '../../components/Icon.tsx';
import { RichText } from '../../components/RichText.tsx';
import type { QuestionProps } from './types.ts';

const DRAG_TYPE = 'text/plain';

export function MatchingQuestion({ question, answer, onChange, disabled, review }: QuestionProps) {
  const pairs = answer?.type === 'matching' ? answer.pairs : {};
  const prompts = question.prompts ?? [];
  const [over, setOver] = useState<string | null>(null);
  const textOf = (optionId: string | undefined) => question.options.find((o) => o.id === optionId)?.text;
  // A select option cannot hold markup, so strip the code marks there.
  const plain = (text: string) => text.replace(/`/g, '');

  const assign = (promptId: string, optionId: string) => {
    const next = { ...pairs };
    if (optionId) next[promptId] = optionId;
    else delete next[promptId];
    onChange(Object.keys(next).length ? { type: 'matching', pairs: next } : null);
  };

  if (review) {
    const key = review.key.type === 'matching' ? review.key.pairs : {};
    return (
      <ul className="matching matching-review" aria-label="Matches">
        {prompts.map((prompt) => {
          const chosen = pairs[prompt.id];
          const right = chosen !== undefined && chosen === key[prompt.id];
          return (
            <li key={prompt.id} className={`match-row${review.keyOnly ? '' : right ? ' is-correct' : ' is-wrong'}`}>
              <div className="match-prompt">
                <RichText text={prompt.text} />
              </div>
              <dl className="match-answers">
                {!review.keyOnly && (
                  <div>
                    <dt>Your answer</dt>
                    <dd>
                      <Icon name={right ? 'check' : chosen ? 'cross' : 'dash'} />
                      <RichText text={textOf(chosen) ?? 'Not matched'} />
                      <span className="sr-only">{right ? ', correct' : ', incorrect'}</span>
                    </dd>
                  </div>
                )}
                {!right && (
                  <div>
                    <dt>Correct answer</dt>
                    <dd>
                      <Icon name="check" />
                      <RichText text={textOf(key[prompt.id]) ?? 'Not recorded'} />
                    </dd>
                  </div>
                )}
              </dl>
            </li>
          );
        })}
        {question.options.some((o) => review.optionNotes[o.id]) && (
          <li className="match-notes">
            {question.options
              .filter((o) => review.optionNotes[o.id])
              .map((o) => (
                <p key={o.id} className="option-note">
                  <strong>{plain(o.text)}:</strong> {review.optionNotes[o.id]}
                </p>
              ))}
          </li>
        )}
      </ul>
    );
  }

  return (
    <fieldset className="matching" disabled={disabled}>
      <legend className="sr-only">Match each item with a value</legend>
      <p className="instruction">
        Choose a value for each item. A value may be used once, more than once, or not at all. You can also drag a value
        onto an item.
      </p>
      <ul className="chips" aria-label="Available values">
        {question.options.map((option) => (
          <li
            key={option.id}
            className="chip"
            draggable={!disabled}
            onDragStart={(event) => {
              event.dataTransfer.setData(DRAG_TYPE, option.id);
              event.dataTransfer.effectAllowed = 'copy';
            }}
          >
            <Icon name="grip" size={14} />
            <RichText text={option.text} />
          </li>
        ))}
      </ul>
      {prompts.map((prompt) => {
        const inputId = `${question.id}-${prompt.id}`;
        return (
          <div
            key={prompt.id}
            className={`match-row${over === prompt.id ? ' is-over' : ''}${pairs[prompt.id] ? ' is-selected' : ''}`}
            onDragOver={(event) => {
              if (disabled) return;
              event.preventDefault();
              setOver(prompt.id);
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(event) => {
              event.preventDefault();
              setOver(null);
              const optionId = event.dataTransfer.getData(DRAG_TYPE);
              if (!disabled && question.options.some((o) => o.id === optionId)) assign(prompt.id, optionId);
            }}
          >
            <label className="match-prompt" htmlFor={inputId}>
              <RichText text={prompt.text} />
            </label>
            <div className="match-control">
              <select id={inputId} value={pairs[prompt.id] ?? ''} onChange={(event) => assign(prompt.id, event.target.value)}>
                <option value="">Select a value</option>
                {question.options.map((option) => (
                  <option key={option.id} value={option.id}>
                    {plain(option.text)}
                  </option>
                ))}
              </select>
              {/* The select truncates long values; show the whole choice. */}
              {(textOf(pairs[prompt.id])?.length ?? 0) > 40 && (
                <p className="match-chosen" aria-hidden="true">
                  <RichText text={textOf(pairs[prompt.id]) ?? ''} />
                </p>
              )}
            </div>
          </div>
        );
      })}
    </fieldset>
  );
}
