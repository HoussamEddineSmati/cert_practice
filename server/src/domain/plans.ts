/**
 * Study plan arithmetic. A date is a `YYYY-MM-DD` string read in the plan's own time zone; counting
 * from one date to another is calendar work, which no change of the clocks touches.
 */
import type { StudyPlan, StudyPlanDay, StudyPlanView } from '../../../shared/contract.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * By canonical name only: names are accepted in any case and under old aliases, so keying by what was
 * asked for would let the cache grow without limit.
 */
const formats = new Map<string, Intl.DateTimeFormat>();

function formatFor(timeZone: string): Intl.DateTimeFormat {
  const known = formats.get(timeZone);
  if (known) return known;
  const format = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const name = format.resolvedOptions().timeZone;
  const cached = formats.get(name);
  if (cached) return cached;
  formats.set(name, format);
  return format;
}

/** The one spelling of a time zone name, which is what is stored. The name has to pass `isTimeZone`. */
export const canonicalTimeZone = (timeZone: string): string => formatFor(timeZone).resolvedOptions().timeZone;

export const cachedTimeZones = (): string[] => [...formats.keys()];

/** An IANA name. Offsets such as "+02:00", which know no summer time, are not. */
export function isTimeZone(value: string): boolean {
  if (!/^[A-Za-z][\w+\-/]{0,63}$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function localDate(instant: Date, timeZone: string): string {
  const parts = Object.fromEntries(formatFor(timeZone).formatToParts(instant).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

const atMidnight = (date: string): number => Date.parse(`${date}T00:00:00Z`);
const dateAt = (time: number): string => new Date(time).toISOString().slice(0, 10);

export const isDate = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(atMidnight(value)) && dateAt(atMidnight(value)) === value;
/** 0 is Sunday. */
export const weekdayOf = (date: string): number => new Date(atMidnight(date)).getUTCDay();
export const addDays = (date: string, days: number): string => dateAt(atMidnight(date) + days * DAY_MS);
export const daysBetween = (from: string, to: string): number => Math.round((atMidnight(to) - atMidnight(from)) / DAY_MS);
export function yearLater(date: string): string {
  const later = new Date(atMidnight(date));
  later.setUTCFullYear(later.getUTCFullYear() + 1);
  return dateAt(later.getTime());
}

export const isPlanned = (plan: Pick<StudyPlan, 'days' | 'targetDate'>, date: string): boolean =>
  date <= plan.targetDate && plan.days.includes(weekdayOf(date));

/** A question counted as seen, and when it was answered. */
export interface Answered {
  questionId: string;
  at: string | null;
}

/** How many questions were answered on each local date, from `since` on. */
export function doneByDate(activity: readonly Answered[], timeZone: string, since: string): Map<string, number> {
  // No time zone is more than a day from UTC, so anything older cannot fall on or after `since`.
  const earliest = addDays(since, -1);
  const done = new Map<string, number>();
  for (const { at } of activity) {
    if (at === null || at < earliest) continue;
    const date = localDate(new Date(at), timeZone);
    done.set(date, (done.get(date) ?? 0) + 1);
  }
  return done;
}

export type PlanProgress = Omit<StudyPlanView, keyof StudyPlan | 'title'>;

export function planProgress(
  plan: StudyPlan,
  activity: readonly Answered[],
  eligible: ReadonlySet<string>,
  now: Date,
): PlanProgress {
  const today = localDate(now, plan.timeZone);
  const sunday = addDays(today, -weekdayOf(today));
  const done = doneByDate(activity, plan.timeZone, sunday);
  const week: StudyPlanDay[] = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(sunday, i);
    return { date, planned: isPlanned(plan, date), done: done.get(date) ?? 0 };
  });
  const doneToday = done.get(today) ?? 0;
  const goal = plan.questionsPerDay;
  const seen = new Set(activity.map((a) => a.questionId).filter((id) => eligible.has(id))).size;

  // What the planned days that are left have room for, today's rest included.
  let room = isPlanned(plan, today) ? Math.max(0, goal - doneToday) : 0;
  for (let date = addDays(today, 1); date <= plan.targetDate; date = addDays(date, 1)) {
    if (isPlanned(plan, date)) room += goal;
  }

  return {
    today: { due: isPlanned(plan, today) && doneToday < goal, done: doneToday, goal },
    daysLeft: daysBetween(today, plan.targetDate),
    week,
    questionsSeen: seen,
    eligibleQuestions: eligible.size,
    onTrack: eligible.size - seen <= room,
  };
}
