import type { AreaScore } from '../../../../shared/contract.ts';
import { formatPercent } from '../../lib/format.ts';

export function AreaTable({ caption, areas }: { caption: string; areas: AreaScore[] }) {
  return (
    <table className="table areas">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th scope="col">
            Area
            {/* Names the mark that every bar below carries. */}
            <span className="meter-key" aria-hidden="true">
              <span>70%</span>
            </span>
          </th>
          <th scope="col" className="num">
            Correct
          </th>
          <th scope="col" className="num">
            Score
          </th>
        </tr>
      </thead>
      <tbody>
        {areas.map((area) => (
          <tr key={area.id}>
            <th scope="row">
              {area.name}
              <span className="meter" aria-hidden="true">
                <span style={{ transform: `scaleX(${area.percent / 100})` }} />
                <i />
              </span>
            </th>
            <td className="num">
              {area.correct} of {area.total}
            </td>
            <td className="num">{formatPercent(area.percent)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
