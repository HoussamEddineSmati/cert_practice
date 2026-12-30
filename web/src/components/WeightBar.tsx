import type { Domain } from '../../../shared/contract.ts';
import { formatWeight } from '../lib/format.ts';

export type WeightedDomain = Pick<Domain, 'id' | 'name' | 'weightMin' | 'weightMax'>;

/**
 * The exam blueprint: one band per domain, as wide as the midpoint of its official weight.
 * The bar is decorative; the legend carries the same facts as text.
 */
export function WeightBar({ domains, legend = false, size = 'small' }: {
  domains: WeightedDomain[];
  legend?: boolean;
  size?: 'small' | 'large';
}) {
  if (!domains.length) return null;
  return (
    <div className={`weights weights-${size}`}>
      <div className="weights-bar" aria-hidden="true">
        {domains.map((domain, index) => (
          <span
            key={domain.id}
            className={`band band-${index % 6}`}
            style={{ flexGrow: (domain.weightMin + domain.weightMax) / 2 }}
          />
        ))}
      </div>
      {legend ? (
        <ul className="weights-legend">
          {domains.map((domain, index) => (
            <li key={domain.id}>
              <span className={`swatch band-${index % 6}`} aria-hidden="true" />
              <span className="weights-name">{domain.name}</span>
              <span className="weights-value">{formatWeight(domain)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="sr-only">
          Domain weights: {domains.map((d) => `${d.name}, ${formatWeight(d)}`).join('; ')}.
        </p>
      )}
    </div>
  );
}
