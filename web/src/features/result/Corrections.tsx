import type { Correction } from '../../../../shared/contract.ts';
import { RichText } from '../../components/RichText.tsx';
import { capitalize } from '../../lib/format.ts';

/** What was changed in the supplied source, and why. */
export function Corrections({ corrections }: { corrections: Correction[] }) {
  if (!corrections.length) return null;
  return (
    <section className="corrections">
      <h3>Corrections to the supplied source</h3>
      <p className="fine">
        Option letters quoted here, such as a or b, are the letters in the source file. This review shows options without
        letters and may list them in another order.
      </p>
      <ul>
        {corrections.map((correction, index) => (
          <li key={index}>
            <p>
              <strong>{capitalize(correction.field)}</strong>: {correction.reason}
            </p>
            <dl>
              <div>
                <dt>Source said</dt>
                <dd>
                  <RichText text={correction.from} />
                </dd>
              </div>
              <div>
                <dt>Changed to</dt>
                <dd>
                  <RichText text={correction.to} />
                </dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>
    </section>
  );
}
