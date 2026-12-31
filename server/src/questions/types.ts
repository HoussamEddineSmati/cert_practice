import type { z } from 'zod';
import type { Answer, Option, QuestionType } from '../../../shared/contract.js';
import type { Rng } from '../domain/random.js';

/** The parts of a question that a type module needs. */
export interface QuestionShape {
  options: Option[];
  prompts?: Option[];
  selectCount: number | null;
  key: Answer;
  optionNotes?: Record<string, string>;
}

/** What replaces the question's own fields in the snapshot of one attempt. */
export interface Presentation {
  options: Option[];
  prompts?: Option[];
  selectCount: number | null;
  /** Set, together with `optionNotes`, by types that give their items new ids. */
  key?: Answer;
  optionNotes?: Record<string, string>;
}

export interface PresentContext {
  shuffleOptions: boolean;
  rng: Rng;
}

/** Everything type-specific about a question lives in one of these. See README, "Adding a question type". */
export interface QuestionTypeModule {
  readonly type: QuestionType;
  /** Shape of a submitted answer. */
  readonly answerSchema: z.ZodType<Answer>;
  /** Problems with the question's own definition; empty when the question is usable. */
  validateQuestion(question: QuestionShape): string[];
  /** Hints for content authors about a usable question, reported by check:content. */
  authoringWarnings?(question: QuestionShape): string[];
  /** Problems with an answer to this particular question (unknown ids, too many selections). */
  checkAnswer(answer: Answer, question: QuestionShape): string[];
  /** False when the answer holds no selection at all; such answers are stored as null. */
  isAnswered(answer: Answer): boolean;
  /** Whether everything asked for is there, so that a study session may check it. */
  isComplete(answer: Answer, question: QuestionShape): boolean;
  /** All or nothing. */
  grade(key: Answer, answer: Answer): boolean;
  /** What the learner sees; must not reveal the key through ordering or ids. */
  present(question: QuestionShape, context: PresentContext): Presentation;
}
