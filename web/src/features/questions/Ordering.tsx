import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../components/Icon.tsx';
import { RichText } from '../../components/RichText.tsx';
import type { QuestionProps } from './types.ts';

const DRAG_TYPE = 'text/plain';

export function OrderingQuestion({ question, answer, onChange, disabled, review }: QuestionProps) {
  const order = answer?.type === 'ordering' ? answer.order : [];
  const size = question.selectCount ?? question.options.length;
  const full = order.length >= size;
  const source = question.options.filter((o) => !order.includes(o.id));
  const itemOf = (id: string) => question.options.find((o) => o.id === id);
  const [message, setMessage] = useState('');
  const root = useRef<HTMLFieldSetElement>(null);
  /** Buttons to try, in order, once the lists have re-rendered. */
  const focusNext = useRef<string[]>([]);

  useEffect(() => {
    for (const key of focusNext.current) {
      const button = root.current?.querySelector<HTMLButtonElement>(`[data-focus="${key}"]`);
      if (button && !button.disabled) {
        button.focus();
        break;
      }
    }
    focusNext.current = [];
  }, [answer]);

  const commit = (next: string[]) => onChange(next.length ? { type: 'ordering', order: next } : null);
  const name = (id: string) => (itemOf(id)?.text ?? '').replace(/`/g, '');

  const add = (id: string) => {
    if (full || order.includes(id)) return;
    const nextSource = source.filter((o) => o.id !== id)[0];
    focusNext.current = order.length + 1 < size && nextSource ? [`add-${nextSource.id}`] : [`remove-${id}`];
    setMessage(`${name(id)} added at position ${order.length + 1}.`);
    commit([...order, id]);
  };

  const remove = (id: string) => {
    focusNext.current = [`add-${id}`];
    setMessage(`${name(id)} removed from your answer.`);
    commit(order.filter((other) => other !== id));
  };

  const moveTo = (id: string, to: number) => {
    const next = order.filter((other) => other !== id);
    next.splice(to, 0, id);
    setMessage(`${name(id)} moved to position ${to + 1} of ${next.length}.`);
    commit(next);
  };

  const move = (id: string, by: -1 | 1) => {
    const to = order.indexOf(id) + by;
    if (to < 0 || to >= order.length) return;
    focusNext.current = by === -1 ? [`up-${id}`, `down-${id}`] : [`down-${id}`, `up-${id}`];
    moveTo(id, to);
  };

  if (review) {
    const key = review.key.type === 'ordering' ? review.key.order : [];
    return (
      <div className="ordering ordering-review">
        {!review.keyOnly && (
          <section>
            <h3>Your sequence</h3>
            {order.length ? (
              <ol>
                {order.map((id, index) => (
                  <li key={id} className={`order-item ${key[index] === id ? 'is-correct' : 'is-wrong'}`}>
                    <span className="order-number">{index + 1}</span>
                    <RichText text={itemOf(id)?.text ?? id} />
                    <Icon name={key[index] === id ? 'check' : 'cross'} />
                    <span className="sr-only">{key[index] === id ? 'correct position' : 'wrong position'}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p>No answer.</p>
            )}
          </section>
        )}
        <section>
          <h3>Correct sequence</h3>
          <ol>
            {key.map((id, index) => (
              <li key={id} className="order-item">
                <span className="order-number">{index + 1}</span>
                <div>
                  <RichText text={itemOf(id)?.text ?? id} />
                  {review.optionNotes[id] && <p className="option-note">{review.optionNotes[id]}</p>}
                </div>
              </li>
            ))}
          </ol>
        </section>
        {question.options.some((o) => !key.includes(o.id) && review.optionNotes[o.id]) && (
          <section className="order-unused">
            <h3>Items that do not belong</h3>
            {question.options
              .filter((o) => !key.includes(o.id) && review.optionNotes[o.id])
              .map((o) => (
                <p key={o.id} className="option-note">
                  <strong>{o.text.replace(/`/g, '')}:</strong> {review.optionNotes[o.id]}
                </p>
              ))}
          </section>
        )}
      </div>
    );
  }

  return (
    <fieldset className="ordering" disabled={disabled} ref={root}>
      <legend className="sr-only">Build the sequence</legend>
      {/* Between the question's h1 and the two lists' h3. */}
      <h2 className="sr-only">Sequence</h2>
      <p className="instruction">
        {size < question.options.length
          ? `Place ${size} of the ${question.options.length} items in your answer, in the correct order.`
          : `Place all ${size} items in your answer, in the correct order.`}
        <span className="instruction-count">{` ${order.length} of ${size} placed.`}</span>
      </p>
      <p className="sr-only" role="status">
        {message}
      </p>
      <section
        className="order-source"
        aria-labelledby={`${question.id}-source`}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          const id = event.dataTransfer.getData(DRAG_TYPE);
          if (!disabled && order.includes(id)) remove(id);
        }}
      >
        <h3 id={`${question.id}-source`}>Items</h3>
        {source.length ? (
          <ul>
            {source.map((option) => (
              <li
                key={option.id}
                className="order-item"
                draggable={!disabled && !full}
                onDragStart={(event) => event.dataTransfer.setData(DRAG_TYPE, option.id)}
              >
                <Icon name="grip" size={14} />
                <RichText text={option.text} />
                <button
                  type="button"
                  className="button button-small"
                  data-focus={`add-${option.id}`}
                  disabled={full}
                  onClick={() => add(option.id)}
                  aria-label={`Add to answer: ${name(option.id)}`}
                >
                  <Icon name="plus" size={14} />
                  Add
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="order-empty">Every item is in your answer.</p>
        )}
      </section>
      <section
        className="order-answer"
        aria-labelledby={`${question.id}-answer`}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          const id = event.dataTransfer.getData(DRAG_TYPE);
          if (!disabled && !order.includes(id) && itemOf(id)) add(id);
        }}
      >
        <h3 id={`${question.id}-answer`}>Your answer</h3>
        {order.length ? (
          <ol>
            {order.map((id, index) => (
              <li
                key={id}
                className="order-item is-selected"
                draggable={!disabled}
                onDragStart={(event) => event.dataTransfer.setData(DRAG_TYPE, id)}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  const dragged = event.dataTransfer.getData(DRAG_TYPE);
                  if (disabled || dragged === id || !itemOf(dragged)) return;
                  if (order.includes(dragged)) moveTo(dragged, index);
                  else if (!full) {
                    const next = [...order];
                    next.splice(index, 0, dragged);
                    commit(next);
                  }
                }}
              >
                <span className="order-number">{index + 1}</span>
                <RichText text={itemOf(id)?.text ?? id} />
                <span className="order-actions">
                  <button
                    type="button"
                    className="icon-button"
                    data-focus={`up-${id}`}
                    disabled={index === 0}
                    onClick={() => move(id, -1)}
                    aria-label={`Move up: ${name(id)}`}
                  >
                    <Icon name="up" />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    data-focus={`down-${id}`}
                    disabled={index === order.length - 1}
                    onClick={() => move(id, 1)}
                    aria-label={`Move down: ${name(id)}`}
                  >
                    <Icon name="down" />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    data-focus={`remove-${id}`}
                    onClick={() => remove(id)}
                    aria-label={`Remove: ${name(id)}`}
                  >
                    <Icon name="cross" />
                  </button>
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="order-empty">Add items here in order.</p>
        )}
      </section>
    </fieldset>
  );
}
