import type { BankQuestion, Certification, QuestionGroup } from '../../../shared/contract.js';

export interface Issue {
  level: 'error' | 'warning';
  /** Content file (or "admin import") the issue belongs to. */
  file: string;
  /** Question, group or certification id, when known. */
  id?: string;
  message: string;
}

export interface LoadedQuestion {
  question: BankQuestion;
  /** Reasons the question is held back as unreviewed; an admin cannot approve it while any remain. */
  problems: string[];
}

export interface LoadedGroup {
  examCode: string;
  group: QuestionGroup;
}

/** The questions of each exam's free sample, in order; see samples.ts. */
export type Samples = Map<string, { id: string; groupId: string | null }[]>;

export interface LoadedContent {
  certifications: Certification[];
  questions: LoadedQuestion[];
  groups: LoadedGroup[];
  samples: Samples;
  issues: Issue[];
}
