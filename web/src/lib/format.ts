import type { AttemptMode, QuestionType } from '../../../shared/contract.ts';

const LOCALE = 'en-GB';

export function formatDate(iso: string): string {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(iso);
  const date = new Date(dateOnly ? `${iso}T00:00:00Z` : iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(LOCALE, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: dateOnly ? 'UTC' : undefined,
  }).format(date);
}

export function formatDateTime(iso: string, withYear = false): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(LOCALE, {
    day: 'numeric',
    month: 'short',
    year: withYear ? 'numeric' : undefined,
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/** 3725 -> "1 h 2 min", 59 -> "59 s" */
export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  if (seconds < 60) return `${seconds} s`;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (!hours) return `${minutes} min ${seconds % 60} s`;
  return `${hours} h ${minutes} min`;
}

/** Countdown text: "1:05:09" or "04:09". */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const seconds = String(total % 60).padStart(2, '0');
  return hours ? `${hours}:${minutes}:${seconds}` : `${minutes}:${seconds}`;
}

export function formatWeight(domain: { weightMin: number; weightMax: number }): string {
  return domain.weightMin === domain.weightMax
    ? `${domain.weightMin}%`
    : `${domain.weightMin} to ${domain.weightMax}%`;
}

export function formatPercent(value: number): string {
  return `${Number.isInteger(value) ? value : value.toFixed(1)}%`;
}

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count.toLocaleString(LOCALE)} ${count === 1 ? one : many}`;

/** Most certification names begin the same way: pages show that once, small, ahead of the name. */
export const CERT_PREFIX = 'Microsoft Certified: ';
export const shortTitle = (title: string): string =>
  title.startsWith(CERT_PREFIX) ? title.slice(CERT_PREFIX.length) : title;

export const MODE_LABELS: Record<AttemptMode, string> = {
  full: 'Full practice exam',
  custom: 'Custom session',
  incorrect: 'Incorrect questions',
  flagged: 'Flagged questions',
};

export const TYPE_LABELS: Record<QuestionType, string> = {
  single: 'Single answer',
  multiple: 'Multiple answers',
  'true-false': 'True or false',
  'yes-no': 'Yes or no',
  matching: 'Matching',
  ordering: 'Ordering',
};

/** Words that end in a period without ending a sentence: initials, "e.g.", short months and the like. */
const ABBREVIATION = /(?:\b(?:e\.g|i\.e|etc|vs|approx|incl|no|mr|mrs|dr|st|inc|ltd|corp|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)|\.[a-z])\.$/i;

/**
 * The first sentence of a notice. A sentence ends at a mark followed by a capital, so decimals,
 * versions and dates such as "Jan. 15" do not end one; a text that offers no such end is kept whole.
 */
export function firstSentence(text: string): string {
  for (const end of text.matchAll(/[.!?](?=\s+["“(]?[A-Z])/g)) {
    const head = text.slice(0, end.index + 1);
    if (!ABBREVIATION.test(head)) return head;
  }
  return text;
}

export const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
