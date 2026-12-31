import type { StudyPlanDay, StudyPlanView } from '../../../../shared/contract.ts';
import { plural } from '../../lib/format.ts';

/** As the server numbers them: 0 is Sunday. */
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const GOAL_MIN = 5;
export const GOAL_MAX = 100;
/** Reminders are sent once a day at this hour, give or take. */
const REMINDER_HOUR_UTC = 6;

export const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/** The calendar date it is in `zone`, or in the browser's zone when it does not know that one, as YYYY-MM-DD. */
export function dateIn(zone: string | undefined, now = new Date()): string {
  const format = (timeZone?: string) =>
    new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  let chosen: Intl.DateTimeFormat;
  try {
    chosen = format(zone);
  } catch {
    chosen = format();
  }
  const parts = chosen.formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** The same day a year on, which is as far ahead as a plan may reach. */
export function yearAfter(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year! + 1, month! - 1, day)).toISOString().slice(0, 10);
}

/** "around 08:00 your time (06:00 UTC)" */
export function reminderTime(now = new Date()): string {
  const sent = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), REMINDER_HOUR_UTC));
  const local = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(sent);
  return `around ${local} your time (0${REMINDER_HOUR_UTC}:00 UTC)`;
}

export function todayText({ today }: StudyPlanView): string {
  const { done, goal } = today;
  if (done >= goal) return `Today’s goal of ${goal} is reached: ${plural(done, 'question')} answered.`;
  if (today.due) return `Today: ${done} of ${goal} questions.`;
  return done ? `No study is planned today. ${plural(done, 'question')} answered anyway.` : 'No study is planned today.';
}

export function daysLeftText(days: number): string {
  if (days < 0) return 'The exam date has passed.';
  if (days === 0) return 'The exam is today.';
  return `${plural(days, 'day')} to go.`;
}

export function dayText({ planned, done }: StudyPlanDay, goal: number): string {
  const plan = planned ? (done >= goal ? 'planned, goal reached' : 'planned') : 'not planned';
  return `${plan}, ${plural(done, 'question')} answered`;
}
