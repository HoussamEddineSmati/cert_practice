import type {
  AttemptConfig,
  AttemptMode,
  CertificationDetail,
  Difficulty,
  PoolCell,
} from '../../../../shared/contract.ts';

export const DIFFICULTIES: Difficulty[] = ['easy', 'medium', 'hard'];
export const MAX_QUESTIONS = 150;
export const MAX_MINUTES = 240;

export interface ConfigDraft {
  /** Explanation after each question, with no time limit. */
  study: boolean;
  mode: AttemptMode;
  /** Empty means every objective. */
  objectiveIds: string[];
  difficulties: Difficulty[];
  count: string;
  timed: boolean;
  minutes: string;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
}

export function poolCount(pool: PoolCell[], objectiveIds: string[], difficulties: Difficulty[]): number {
  return pool.reduce(
    (sum, cell) =>
      (!objectiveIds.length || objectiveIds.includes(cell.objectiveId)) &&
      (!difficulties.length || difficulties.includes(cell.difficulty))
        ? sum + cell.count
        : sum,
    0,
  );
}

export function initialDraft(detail: CertificationDetail, params: URLSearchParams): ConfigDraft {
  const known = new Set(detail.domains.flatMap((d) => d.objectives.map((o) => o.id)));
  const objectiveIds = params.getAll('objective').filter((id) => known.has(id));
  const requested = params.get('mode');
  let mode: AttemptMode = 'full';
  if (requested === 'custom' || objectiveIds.length) mode = 'custom';
  if (requested === 'incorrect' && detail.incorrectCount > 0) mode = 'incorrect';
  if (requested === 'flagged' && detail.flaggedCount > 0) mode = 'flagged';
  // A link may ask for study, and for a number of questions.
  const count = params.get('count') ?? '';
  const draft = withModeDefaults(
    {
      study: params.get('study') === '1',
      mode,
      objectiveIds,
      difficulties: [],
      count: '',
      timed: true,
      minutes: '',
      shuffleQuestions: true,
      shuffleOptions: true,
    },
    mode,
    detail,
  );
  const asked = wholeNumber(count);
  return asked !== null && asked >= 1 && asked <= MAX_QUESTIONS ? { ...draft, count: String(asked) } : draft;
}

/** Each kind of session has its own sensible length and clock. */
export function withModeDefaults(draft: ConfigDraft, mode: AttemptMode, detail: CertificationDetail): ConfigDraft {
  const { questionCount, timeLimitMinutes } = detail.defaults;
  const count =
    mode === 'incorrect'
      ? Math.min(detail.incorrectCount, MAX_QUESTIONS)
      : mode === 'flagged'
        ? Math.min(detail.flaggedCount, MAX_QUESTIONS)
        : mode === 'custom'
          ? Math.min(20, questionCount)
          : questionCount;
  return {
    ...draft,
    mode,
    count: String(count),
    timed: mode === 'full',
    minutes: String(timeLimitMinutes),
  };
}

export interface ConfigCheck {
  /** Questions matching the current choices. */
  available: number;
  errors: { count?: string; minutes?: string; filters?: string };
  /** The request to send, or null while something is wrong. */
  config: AttemptConfig | null;
  notice: string | null;
}

const wholeNumber = (text: string): number | null => (/^\d+$/.test(text.trim()) ? Number(text.trim()) : null);

export function checkConfig(draft: ConfigDraft, detail: CertificationDetail): ConfigCheck {
  const custom = draft.mode === 'custom';
  const available =
    draft.mode === 'incorrect'
      ? detail.incorrectCount
      : draft.mode === 'flagged'
        ? detail.flaggedCount
        : custom
          ? poolCount(detail.pool, draft.objectiveIds, draft.difficulties)
          : detail.eligibleQuestions;

  const errors: ConfigCheck['errors'] = {};
  const count = wholeNumber(draft.count);
  if (count === null || count < 1 || count > MAX_QUESTIONS) {
    errors.count = `Enter a whole number from 1 to ${MAX_QUESTIONS}.`;
  }
  const timed = draft.timed && !draft.study;
  const minutes = timed ? wholeNumber(draft.minutes) : null;
  if (timed && (minutes === null || minutes < 1 || minutes > MAX_MINUTES)) {
    errors.minutes = `Enter a whole number of minutes from 1 to ${MAX_MINUTES}, or turn the time limit off.`;
  }
  if (available === 0) {
    errors.filters =
      detail.eligibleQuestions === 0
        ? 'There are no practice questions for this exam yet.'
        : 'No question matches these choices. Tick fewer filters.';
  }

  const valid = !Object.keys(errors).length;
  const notice =
    valid && count !== null && count > available
      ? `Only ${available} ${available === 1 ? 'question matches' : 'questions match'}, so the session will have ${available}.`
      : null;

  return {
    available,
    errors,
    notice,
    config: valid
      ? {
          examCode: detail.examCode,
          mode: draft.mode,
          domainIds: [],
          objectiveIds: custom ? draft.objectiveIds : [],
          difficulties: custom ? draft.difficulties : [],
          questionCount: count!,
          timeLimitMinutes: minutes,
          shuffleQuestions: draft.shuffleQuestions,
          shuffleOptions: draft.shuffleOptions,
          study: draft.study,
        }
      : null,
  };
}
