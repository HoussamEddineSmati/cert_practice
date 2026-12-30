import { Icon } from '../../components/Icon.tsx';
import type { ExamState } from './reducer.ts';

export function QuestionMap({ state, onSelect }: { state: ExamState; onSelect: (index: number) => void }) {
  return (
    <div>
      <ul className="map-legend">
        <li>
          <span className="map-key map-answered" aria-hidden="true">
            <Icon name="check" size={12} />
          </span>
          Answered
        </li>
        <li>
          <span className="map-key map-unanswered" aria-hidden="true" />
          Unanswered
        </li>
        <li>
          <span className="map-key map-flag-key" aria-hidden="true">
            <Icon name="flag" size={12} />
          </span>
          Marked for review
        </li>
      </ul>
      <ol className="map">
        {state.order.map((questionId, index) => {
          const item = state.items[questionId];
          const answered = Boolean(item?.answer);
          return (
            <li key={questionId}>
              <button
                type="button"
                className={`map-cell ${answered ? 'map-answered' : 'map-unanswered'}`}
                aria-current={index === state.index ? 'step' : undefined}
                aria-label={`Question ${index + 1}, ${answered ? 'answered' : 'unanswered'}${item?.flagged ? ', marked for review' : ''}`}
                onClick={() => onSelect(index)}
              >
                <span>{index + 1}</span>
                <span className="map-state" aria-hidden="true">
                  {answered && <Icon name="check" size={11} />}
                  {item?.flagged && <Icon name="flag" size={11} />}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
