import { describe, expect, it } from 'vitest';
import { seededRng } from '../src/domain/random.js';
import {
  arrange,
  domainTargets,
  selectIndividually,
  selectWeighted,
  selectWholeUnits,
  withoutPartialGroups,
  type Candidate,
} from '../src/domain/selection.js';
import { catalog } from './helpers.js';

const domains = catalog[0]!.domains; // midpoints 50, 25, 25

let seq = 0;
const make = (count: number, domain: number, groupId: string | null = null): Candidate[] =>
  Array.from({ length: count }, () => {
    seq += 1;
    return { id: `q${seq}`, domainId: `ai-200-d${domain}`, objectiveId: 'o', difficulty: 'medium', groupId, seq };
  });

const perDomain = (units: Candidate[][]) => {
  const counts = [0, 0, 0];
  for (const c of units.flat()) counts[Number(c.domainId.at(-1)) - 1]! += 1;
  return counts;
};

describe('domain weighting', () => {
  it('uses the largest remainder of the midpoints', () => {
    expect([...domainTargets(domains, 40).values()]).toEqual([20, 10, 10]);
    expect([...domainTargets(domains, 7).values()]).toEqual([3, 2, 2]);
  });

  it('follows the weights when the pool allows it', () => {
    const pool = [...make(60, 1), ...make(60, 2), ...make(60, 3)];
    expect(perDomain(selectWeighted(pool, domains, 40, seededRng(1)))).toEqual([20, 10, 10]);
  });

  it('falls back to other domains when one is short', () => {
    const pool = [...make(60, 1), ...make(2, 2), ...make(60, 3)];
    const counts = perDomain(selectWeighted(pool, domains, 40, seededRng(2)));
    expect(counts[1]).toBe(2);
    expect(counts[0]! + counts[2]!).toBe(38);
  });

  it('uses everything when the pool is smaller than the request', () => {
    const pool = [...make(3, 1), ...make(2, 2)];
    expect(selectWeighted(pool, domains, 50, seededRng(3)).flat()).toHaveLength(5);
  });
});

describe('groups', () => {
  const pool = [...make(10, 1), ...make(5, 1, 'case'), ...make(10, 2), ...make(10, 3), ...make(3, 2, 'scenario')];
  const size = (groupId: string) => pool.filter((c) => c.groupId === groupId).length;

  it('are whole, contiguous and in order, even when shuffled', () => {
    let appearances = 0;
    for (let seed = 0; seed < 200; seed++) {
      const rng = seededRng(seed);
      for (const units of [selectWeighted(pool, domains, 20, rng), selectWholeUnits(pool, 20, rng)]) {
        const exam = arrange(units, true, rng);
        expect(exam.length).toBeLessThanOrEqual(20);
        for (const groupId of ['case', 'scenario']) {
          const positions = exam.map((c, i) => (c.groupId === groupId ? i : -1)).filter((i) => i >= 0);
          if (positions.length === 0) continue;
          appearances += 1;
          expect(positions).toHaveLength(size(groupId));
          expect(positions.at(-1)! - positions[0]!).toBe(positions.length - 1);
          const seqs = positions.map((i) => exam[i]!.seq);
          expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
        }
      }
    }
    expect(appearances).toBeGreaterThan(50);
  });

  it('is skipped when it does not fit', () => {
    const only = [...make(5, 1, 'big'), ...make(2, 1)];
    for (let seed = 0; seed < 20; seed++) {
      const exam = selectWholeUnits(only, 4, seededRng(seed)).flat();
      expect(exam).toHaveLength(2);
      expect(exam.every((c) => c.groupId === null)).toBe(true);
    }
  });

  it('may be partial in practice pools, still contiguous and ordered', () => {
    const rng = seededRng(5);
    const exam = arrange(selectIndividually(make(5, 1, 'g'), 3, rng), true, rng);
    expect(exam).toHaveLength(3);
    expect(exam.map((c) => c.seq)).toEqual(exam.map((c) => c.seq).sort((a, b) => a - b));
  });

  it('drops a group that filtering would break up', () => {
    const group = [...make(2, 1, 'split'), ...make(1, 2, 'split')];
    const kept = group.filter((c) => c.domainId === 'ai-200-d1');
    const single = make(1, 1);
    expect(withoutPartialGroups([...group, ...single], [...kept, ...single])).toEqual(single);
  });

  it('keeps bank order without shuffling', () => {
    const rng = seededRng(9);
    const exam = arrange(selectWholeUnits(pool, 38, rng), false, rng);
    expect(exam.map((c) => c.seq)).toEqual([...pool].map((c) => c.seq));
  });
});

describe('reaching the requested count', () => {
  const total = (units: Candidate[][]) => units.flat().length;
  const select = [
    (pool: Candidate[], count: number, seed: number) => selectWholeUnits(pool, count, seededRng(seed)),
    (pool: Candidate[], count: number, seed: number) => selectWeighted(pool, domains, count, seededRng(seed)),
  ];

  it('swaps single questions for a group when that is what it takes', () => {
    const pool = [...make(10, 1), ...make(5, 2, 'g')];
    for (let seed = 0; seed < 100; seed++) {
      for (const run of select) expect(total(run(pool, 12, seed)), `seed ${seed}`).toBe(12);
    }
  });

  it('falls short only when no combination of whole groups reaches the count', () => {
    const random = seededRng(11);
    const pick = (n: number) => Math.floor(random() * n);
    for (let round = 0; round < 300; round++) {
      const sizes = Array.from({ length: 1 + pick(4) }, () => 2 + pick(5));
      const singles = pick(4);
      const count = 1 + pick(20);
      const pool = [...make(singles, 1), ...sizes.flatMap((n, i) => make(n, 1 + (i % 3), `g${round}-${i}`))];
      let sums = [0];
      for (const n of sizes) sums = sums.concat(sums.map((s) => s + n));
      const best = Math.max(...sums.filter((s) => s <= count).map((s) => Math.min(count, s + singles)));
      for (const run of select) {
        const units = run(pool, count, round);
        expect(total(units), `sizes ${sizes} singles ${singles} count ${count}`).toBe(best);
        for (const unit of units) expect(unit).toHaveLength(pool.filter((c) => c.groupId === unit[0]!.groupId && c.groupId).length || 1);
      }
    }
  });

  it('prefers a case study that lets the exam reach the count', () => {
    const pool = [...make(5, 1, 'five'), ...make(4, 1, 'four'), ...make(7, 1)];
    for (let seed = 0; seed < 50; seed++) {
      const units = selectWeighted(pool, domains, 12, seededRng(seed), new Set(['five', 'four']));
      expect(total(units)).toBe(12);
      expect(units.flat().filter((c) => c.groupId === 'five')).toHaveLength(5);
    }
  });
});
