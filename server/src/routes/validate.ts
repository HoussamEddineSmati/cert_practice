import { z } from 'zod';
import { invalid } from '../errors.js';

export function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value ?? {});
  if (result.success) return result.data;
  throw invalid(
    'The request is not valid',
    result.error.issues.slice(0, 10).map((i) => ({ path: i.path.join('.'), message: i.message })),
  );
}

/** Query parameters sent empty (`?status=`) mean "no filter". */
export const optional = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === '' ? undefined : v), schema.optional());
