import type { ComponentType } from 'react';
import type { QuestionType } from '../../../../shared/contract.ts';
import { ChoiceQuestion } from './Choice.tsx';
import { MatchingQuestion } from './Matching.tsx';
import { OrderingQuestion } from './Ordering.tsx';
import type { QuestionProps } from './types.ts';

/** One component per type, used both to answer and to review. A new type is one new entry. */
export const QUESTION_COMPONENTS: Record<QuestionType, ComponentType<QuestionProps>> = {
  single: ChoiceQuestion,
  multiple: ChoiceQuestion,
  'true-false': ChoiceQuestion,
  'yes-no': ChoiceQuestion,
  matching: MatchingQuestion,
  ordering: OrderingQuestion,
};

export function QuestionView(props: QuestionProps) {
  const Component = QUESTION_COMPONENTS[props.question.type];
  if (!Component) return <p role="alert">This question type cannot be shown: {props.question.type}.</p>;
  // Remount per question so local state (drag target, announcements) never carries over.
  return <Component key={props.question.id} {...props} />;
}
