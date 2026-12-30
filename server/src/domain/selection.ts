/** Pure exam assembly: which questions, and in which order. */
import type { Difficulty, Domain } from '../../../shared/contract.js';
import { shuffle, type Rng } from './random.js';

export interface Candidate {
  id: string;
  domainId: string;
  objectiveId: string;
  difficulty: Difficulty;
  groupId: string | null;
  /** Position in the bank; defines the order inside a group and the unshuffled exam order. */
  seq: number;
}

export interface Filters {
  domainIds: readonly string[];
  objectiveIds: readonly string[];
  difficulties: readonly Difficulty[];
}

/** How many questions a domain may exceed its target by, so that groups can still be chosen. */
const GROUP_OVERSHOOT = 2;

const matches = <T>(wanted: readonly T[], value: T): boolean => wanted.length === 0 || wanted.includes(value);

export const applyFilters = (candidates: readonly Candidate[], filters: Filters): Candidate[] =>
  candidates.filter(
    (c) =>
      matches(filters.domainIds, c.domainId) &&
      matches(filters.objectiveIds, c.objectiveId) &&
      matches(filters.difficulties, c.difficulty),
  );

/** Drops groups that lost members to filtering, for modes that may not show part of a group. */
export function withoutPartialGroups(all: readonly Candidate[], kept: readonly Candidate[]): Candidate[] {
  const keptIds = new Set(kept.map((c) => c.id));
  const broken = new Set(all.filter((c) => !keptIds.has(c.id)).map((c) => c.groupId));
  return kept.filter((c) => c.groupId === null || !broken.has(c.groupId));
}

/** A group is one indivisible unit, its members in bank order; every other question is its own unit. */
export function toUnits(candidates: readonly Candidate[]): Candidate[][] {
  const groups = new Map<string, Candidate[]>();
  const units: Candidate[][] = [];
  for (const candidate of [...candidates].sort((a, b) => a.seq - b.seq)) {
    if (candidate.groupId === null) {
      units.push([candidate]);
      continue;
    }
    const existing = groups.get(candidate.groupId);
    if (existing) existing.push(candidate);
    else {
      const unit = [candidate];
      groups.set(candidate.groupId, unit);
      units.push(unit);
    }
  }
  return units;
}

/** Splits `count` over the domains in proportion to the midpoint of their weights (largest remainder). */
export function domainTargets(domains: readonly Pick<Domain, 'id' | 'weightMin' | 'weightMax'>[], count: number): Map<string, number> {
  const weights = domains.map((d) => (d.weightMin + d.weightMax) / 2);
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return new Map(domains.map((d) => [d.id, 0]));
  const shares = weights.map((w) => (count * w) / sum);
  const targets = shares.map(Math.floor);
  let left = count - targets.reduce((a, b) => a + b, 0);
  const byRemainder = shares.map((share, index) => ({ index, rest: share - targets[index]! })).sort((a, b) => b.rest - a.rest || a.index - b.index);
  for (const { index } of byRemainder) {
    if (left <= 0) break;
    targets[index]! += 1;
    left -= 1;
  }
  return new Map(domains.map((d, i) => [d.id, targets[i]!]));
}

type Unit = Candidate[];
type Weighted = readonly Pick<Domain, 'id' | 'weightMin' | 'weightMax'>[];

const size = (units: readonly Unit[]): number => units.reduce((n, unit) => n + unit.length, 0);

/**
 * Adds units to `required` in the order given while they fit. With domains, a first pass stays within
 * the domain targets (a group may exceed them a little) and a second fills whatever room is left.
 */
function fill(units: readonly Unit[], domains: Weighted | null, count: number, required: readonly Unit[]): Unit[] {
  const remaining = domains ? domainTargets(domains, count) : new Map<string, number>();
  const chosen = new Set<Unit>();
  let room = count;

  const take = (unit: Unit) => {
    chosen.add(unit);
    room -= unit.length;
    for (const c of unit) remaining.set(c.domainId, (remaining.get(c.domainId) ?? 0) - 1);
  };
  const overshoot = (unit: Unit): number => {
    const needed = new Map<string, number>();
    for (const c of unit) needed.set(c.domainId, (needed.get(c.domainId) ?? 0) + 1);
    let excess = 0;
    for (const [domainId, n] of needed) excess += Math.max(0, n - Math.max(0, remaining.get(domainId) ?? 0));
    return excess;
  };

  required.forEach(take);
  if (domains) {
    for (const unit of units) {
      if (!chosen.has(unit) && unit.length <= room && overshoot(unit) <= (unit.length > 1 ? GROUP_OVERSHOOT : 0)) take(unit);
    }
  }
  for (const unit of units) {
    if (!chosen.has(unit) && unit.length <= room) take(unit);
  }
  return [...chosen];
}

/**
 * The groups that, topped up with single questions, come closest to `count` without passing it (subset sum).
 * Among equally good sets, the one that keeps the most `preferred` groups and adds the fewest others.
 */
function bestGroups(
  groups: readonly Unit[],
  singles: number,
  count: number,
  preferred: ReadonlySet<Unit>,
): { total: number; groups: Unit[] } {
  // reach[s]: the best set of groups holding exactly s questions.
  const reach: ({ score: number; groups: Unit[] } | undefined)[] = [{ score: 0, groups: [] }];
  for (const group of groups) {
    const score = preferred.has(group) ? 1000 : -1;
    for (let s = count; s >= group.length; s--) {
      const from = reach[s - group.length];
      if (!from) continue;
      const to = reach[s];
      if (!to || from.score + score > to.score) reach[s] = { score: from.score + score, groups: [...from.groups, group] };
    }
  }
  let best = { total: Math.min(count, singles), score: 0, groups: [] as Unit[] };
  reach.forEach((entry, s) => {
    const total = Math.min(count, s + singles);
    if (entry && (total > best.total || (total === best.total && entry.score > best.score))) best = { total, ...entry };
  });
  return best;
}

/** `fill`, repaired when taking units greedily left room that another combination of groups would use. */
function assemble(units: readonly Unit[], domains: Weighted | null, count: number, required: readonly Unit[] = []): Unit[] {
  const greedy = fill(units, domains, count, required);
  const fixed = new Set(required);
  const free = units.filter((u) => !fixed.has(u));
  const singles = free.filter((u) => u.length === 1);
  const best = bestGroups(
    free.filter((u) => u.length > 1),
    singles.length,
    count - size(required),
    new Set(greedy),
  );
  if (size(greedy) >= size(required) + best.total) return greedy;
  return fill(singles, domains, count, [...required, ...best.groups]);
}

/**
 * Whole units only, following the domain weights and falling back to other domains when one runs short.
 * When `caseStudyIds` names case studies that fit, exactly one of them (at random) is part of the exam.
 */
export function selectWeighted(
  candidates: readonly Candidate[],
  domains: Weighted,
  count: number,
  rng: Rng,
  caseStudyIds: ReadonlySet<string> = new Set(),
): Candidate[][] {
  const all = shuffle(toUnits(candidates), rng);
  const isCaseStudy = (unit: Unit) => unit[0]!.groupId !== null && caseStudyIds.has(unit[0]!.groupId);
  const others = all.filter((unit) => !isCaseStudy(unit));
  const singles = others.filter((u) => u.length === 1).length;
  const groups = others.filter((u) => u.length > 1);

  // `all` is shuffled, so the first of the case studies that allow the largest exam is a random one.
  let caseStudy: Unit | undefined;
  let reached = -1;
  for (const unit of all.filter((u) => isCaseStudy(u) && u.length <= count)) {
    const total = unit.length + bestGroups(groups, singles, count - unit.length, new Set()).total;
    if (total > reached) [caseStudy, reached] = [unit, total];
  }
  return assemble(caseStudy ? [caseStudy, ...others] : others, domains, count, caseStudy ? [caseStudy] : []);
}

/** Whole units in random order, as many questions as they can make without passing `count`. */
export function selectWholeUnits(candidates: readonly Candidate[], count: number, rng: Rng): Candidate[][] {
  return assemble(shuffle(toUnits(candidates), rng), null, count);
}

/** Individual questions (groups may be partial), regrouped so that group members stay together. */
export function selectIndividually(candidates: readonly Candidate[], count: number, rng: Rng): Candidate[][] {
  return toUnits(shuffle(candidates, rng).slice(0, count));
}

/** Final sequence: groups stay contiguous and in bank order whether or not the exam is shuffled. */
export function arrange(units: readonly Candidate[][], shuffled: boolean, rng: Rng): Candidate[] {
  const ordered = shuffled ? shuffle(units, rng) : [...units].sort((a, b) => a[0]!.seq - b[0]!.seq);
  return ordered.flat();
}
