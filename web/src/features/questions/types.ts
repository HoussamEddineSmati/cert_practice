import type { Answer, SessionQuestion } from '../../../../shared/contract.ts';

export interface ReviewData {
  key: Answer;
  optionNotes: Record<string, string>;
  /** Show the key alone, with no candidate to compare it with (the admin preview). */
  keyOnly?: boolean;
}

export interface QuestionProps {
  question: SessionQuestion;
  answer: Answer | null;
  onChange: (answer: Answer | null) => void;
  disabled?: boolean;
  /** Present when the question is shown after submission: read only, with the key. */
  review?: ReviewData;
}
