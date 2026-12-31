import { useId, useState, type KeyboardEvent } from 'react';
import type { QuestionGroup } from '../../../../shared/contract.ts';
import { Icon } from '../../components/Icon.tsx';
import { RichText, SectionBody } from '../../components/RichText.tsx';

/** `repeated` where several questions of one page share it: landmarks with one name cannot be told apart. */
export function ScenarioContext({ group, repeated }: { group: QuestionGroup; repeated?: boolean }) {
  const Box = repeated ? 'div' : 'section';
  return (
    <Box className="scenario" aria-label={repeated ? undefined : `Scenario: ${group.title}`}>
      <h2>{group.title}</h2>
      {group.sections.map((section, index) => (
        <div key={index}>
          {group.sections.length > 1 && <h3>{section.title}</h3>}
          <SectionBody body={section.body} />
        </div>
      ))}
    </Box>
  );
}

export function CaseStudyPanel({ group, active, onSelect }: {
  group: QuestionGroup;
  active: number;
  onSelect: (index: number) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(true);
  const index = Math.min(active, group.sections.length - 1);
  const section = group.sections[index];

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const count = group.sections.length;
    const next =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? (index + 1) % count
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? (index - 1 + count) % count
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? count - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    onSelect(next);
    document.getElementById(`${id}-tab-${next}`)?.focus();
  };

  return (
    <aside className={`case${open ? ' is-open' : ''}`} aria-label={`Case study: ${group.title}`}>
      <div className="case-head">
        <h2>
          <RichText text={group.title} />
        </h2>
        <button type="button" className="button button-small case-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name={open ? 'up' : 'down'} size={14} />
          {open ? 'Hide case study' : 'Show case study'}
        </button>
      </div>
      <div className="case-content">
        <div className="case-tabs" role="tablist" aria-label="Case study sections" onKeyDown={onKeyDown}>
          {group.sections.map((item, i) => (
            <button
              key={i}
              type="button"
              role="tab"
              id={`${id}-tab-${i}`}
              aria-selected={i === index}
              aria-controls={`${id}-panel`}
              tabIndex={i === index ? 0 : -1}
              onClick={() => onSelect(i)}
            >
              {item.title}
            </button>
          ))}
        </div>
        {section && (
          <div className="case-panel" role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${index}`} tabIndex={0} key={index}>
            <SectionBody body={section.body} />
          </div>
        )}
      </div>
    </aside>
  );
}
