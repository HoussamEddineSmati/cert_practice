import { z } from 'zod';
import type { Answer, QuestionType } from '../../../shared/contract.js';
import { matching } from './matching.js';
import { multiple } from './multiple.js';
import { ordering } from './ordering.js';
import { single } from './single.js';
import { trueFalse } from './true-false.js';
import type { QuestionTypeModule } from './types.js';
import { yesNo } from './yes-no.js';

/** One entry per type. The record type makes the compiler reject a missing or misfiled module. */
const registry: Record<QuestionType, QuestionTypeModule> = {
  single,
  multiple,
  'true-false': trueFalse,
  'yes-no': yesNo,
  matching,
  ordering,
};

export const questionTypes = Object.keys(registry) as [QuestionType, ...QuestionType[]];

export const typeModule = (type: QuestionType): QuestionTypeModule => registry[type];

/** Any structurally valid answer or key, whatever the type. */
export const anyAnswerSchema: z.ZodType<Answer> = z.union(
  [...new Set(Object.values(registry).map((m) => m.answerSchema))] as [z.ZodType<Answer>, z.ZodType<Answer>],
);
