import type { Answer, AttemptSession, SessionQuestion } from '../../../../shared/contract.ts';

export interface ItemValue {
  answer: Answer | null;
  flagged: boolean;
}

export interface ExamState {
  order: string[];
  items: Record<string, ItemValue>;
  index: number;
  /** Open section per case study. */
  tabs: Record<string, number>;
}

export type ExamAction =
  | { type: 'answer'; questionId: string; answer: Answer | null }
  | { type: 'flag'; questionId: string }
  /** The server's answer to a question it has locked: nothing to send back. */
  | { type: 'restore'; questionId: string; answer: Answer | null }
  | { type: 'goto'; index: number }
  | { type: 'step'; by: 1 | -1 }
  | { type: 'tab'; groupId: string; section: number };

/** An answer counts only if it holds a selection; an empty one is stored as null. */
export function normalizeAnswer(answer: Answer | null): Answer | null {
  if (!answer) return null;
  if (answer.type === 'choice') return answer.optionIds.length ? answer : null;
  if (answer.type === 'matching') {
    const pairs = Object.fromEntries(Object.entries(answer.pairs).filter(([, optionId]) => optionId));
    return Object.keys(pairs).length ? { type: 'matching', pairs } : null;
  }
  return answer.order.length ? answer : null;
}

export function initExamState(
  session: AttemptSession,
  unsaved: Record<string, ItemValue> = {},
  index = 0,
): ExamState {
  const items: Record<string, ItemValue> = {};
  for (const question of session.questions) items[question.id] = { answer: null, flagged: false };
  for (const item of session.items) {
    if (items[item.questionId]) items[item.questionId] = { answer: item.answer, flagged: item.flagged };
  }
  // Changes that never reached the server are newer than what it sent back.
  for (const [questionId, value] of Object.entries(unsaved)) {
    if (items[questionId]) items[questionId] = value;
  }
  const order = session.questions.map((question) => question.id);
  return { order, items, index: clamp(index, order.length), tabs: {} };
}

const clamp = (index: number, length: number) =>
  Number.isInteger(index) ? Math.min(Math.max(index, 0), Math.max(length - 1, 0)) : 0;

export function examReducer(state: ExamState, action: ExamAction): ExamState {
  switch (action.type) {
    case 'answer':
    case 'flag': {
      const current = state.items[action.questionId];
      if (!current) return state;
      const next: ItemValue =
        action.type === 'flag'
          ? { ...current, flagged: !current.flagged }
          : { ...current, answer: normalizeAnswer(action.answer) };
      return { ...state, items: { ...state.items, [action.questionId]: next } };
    }
    case 'restore': {
      const current = state.items[action.questionId];
      if (!current) return state;
      return { ...state, items: { ...state.items, [action.questionId]: { ...current, answer: action.answer } } };
    }
    case 'goto':
      return { ...state, index: clamp(action.index, state.order.length) };
    case 'step':
      return { ...state, index: clamp(state.index + action.by, state.order.length) };
    case 'tab':
      return { ...state, tabs: { ...state.tabs, [action.groupId]: action.section } };
  }
}

export interface Progress {
  answered: number;
  /** 1-based question numbers. */
  unanswered: number[];
  flagged: number[];
  /** Started but not finished: counted as answered, scored zero. */
  incomplete: number[];
}

export function isPartial(question: SessionQuestion | undefined, answer: Answer | null): boolean {
  if (!question || !answer) return false;
  if (answer.type === 'matching') return Object.keys(answer.pairs).length < (question.prompts?.length ?? 0);
  if (answer.type === 'ordering') return answer.order.length < (question.selectCount ?? question.options.length);
  return question.type === 'multiple' && answer.optionIds.length < (question.selectCount ?? 0);
}

export function progressOf(state: ExamState, questions: SessionQuestion[] = []): Progress {
  const unanswered: number[] = [];
  const flagged: number[] = [];
  const incomplete: number[] = [];
  const byId = new Map(questions.map((question) => [question.id, question]));
  state.order.forEach((questionId, index) => {
    const item = state.items[questionId];
    if (!item?.answer) unanswered.push(index + 1);
    if (item?.flagged) flagged.push(index + 1);
    if (isPartial(byId.get(questionId), item?.answer ?? null)) incomplete.push(index + 1);
  });
  return { answered: state.order.length - unanswered.length, unanswered, flagged, incomplete };
}
