import type { Reference } from '../../../../shared/contract.ts';
import { Icon } from '../../components/Icon.tsx';
import { SectionBody } from '../../components/RichText.tsx';

/** Why the answer is what it is, and where that is documented. */
export function Explanation({ explanation, references }: { explanation: string; references: Reference[] }) {
  return (
    <>
      <section className="explanation">
        <h3>Explanation</h3>
        {explanation ? <SectionBody body={explanation} /> : <p>No explanation is recorded.</p>}
      </section>

      {references.length > 0 && (
        <section className="references">
          <h3>Documentation</h3>
          <ul>
            {references.map((reference) => (
              <li key={reference.url}>
                <a href={reference.url} target="_blank" rel="noreferrer">
                  {reference.title || reference.url}
                  <Icon name="external" size={14} />
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
