/** zod schemas for everything read from content files or the admin import. */
import { z } from 'zod';
import { anyAnswerSchema, questionTypes } from '../questions/registry.js';

export const EXAM_CODE = /^[A-Z]{2,4}-\d{2,4}$/;

export const statusSchema = z.enum(['verified', 'corrected', 'needs-review', 'outdated', 'unreviewed']);
export const difficultySchema = z.enum(['easy', 'medium', 'hard']);
export const typeSchema = z.enum(questionTypes);

const id = z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/, 'ids may hold letters, digits, "_", "." and "-" only');
const text = z.string().refine((s) => s.trim() !== '', 'must not be empty').max(20_000);
const examCode = z.string().regex(EXAM_CODE, 'expected an exam code such as "AI-200"');
/** Links are rendered by the UI, so only web URLs are allowed. */
const webUrl = z.url({ protocol: /^https?$/ }).max(2_000);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}/, 'expected an ISO date');

const optionSchema = z.object({ id, text });
const referenceSchema = z.object({ title: text, url: webUrl });
const correctionSchema = z.object({ field: text, from: z.string(), to: z.string(), reason: text });
const evidenceSchema = z.object({ url: webUrl, quote: text });

export const certificationSchema = z.object({
  examCode,
  title: text,
  examTitle: text,
  level: z.enum(['Fundamentals', 'Associate', 'Expert', 'Specialty']),
  description: text,
  status: z.enum(['active', 'retiring']),
  retirementDate: isoDate.nullable(),
  durationMinutes: z.number().int().positive(),
  durationSource: z.enum(['certification-page', 'exam-type-policy']),
  passingScore: z.literal(700),
  skillsMeasuredAsOf: isoDate.nullable(),
  upcomingChange: z.string().nullable(),
  prerequisites: z.string().nullable(),
  certificationUrl: webUrl,
  studyGuideUrl: webUrl,
  lastVerified: isoDate,
  domains: z.array(
    z
      .object({
        id,
        name: text,
        weightMin: z.number().min(0).max(100),
        weightMax: z.number().min(0).max(100),
        objectives: z.array(z.object({ id, name: text, skills: z.array(z.string()) })),
      })
      .refine((d) => d.weightMin <= d.weightMax, 'weightMin exceeds weightMax'),
  ),
});

export const groupSchema = z.object({
  id,
  kind: z.enum(['scenario', 'case-study']),
  title: text,
  sections: z.array(z.object({ title: z.string(), body: text })).min(1),
});

export const catalogFileSchema = z.object({ certifications: z.array(z.unknown()) });

export const importedFileSchema = z.object({
  examCode,
  sourceFiles: z.object({ questions: text, answers: text }),
  questions: z.array(z.unknown()),
});

export const importedQuestionSchema = z.object({
  id,
  number: z.number().int().positive(),
  topic: z.string(),
  type: typeSchema,
  stem: text,
  options: z.array(optionSchema).min(2).max(50),
  selectCount: z.number().int().positive().nullable(),
  domainHeading: z.string(),
  key: anyAnswerSchema,
  explanation: z.string(),
});

export const overlayFileSchema = z.object({ examCode, entries: z.array(z.unknown()) });

export const overlayEntrySchema = z.strictObject({
  id,
  status: statusSchema,
  note: z.string(),
  checkedAt: isoDate.nullable(),
  domainId: id,
  objectiveId: id,
  difficulty: difficultySchema,
  corrections: z.array(correctionSchema).default([]),
  patch: z
    .strictObject({
      stem: text.optional(),
      options: z.array(optionSchema).min(2).max(50).optional(),
      key: anyAnswerSchema.optional(),
      explanation: text.optional(),
      type: typeSchema.optional(),
      selectCount: z.number().int().positive().nullable().optional(),
    })
    .default({}),
  optionNotes: z.record(z.string(), z.string()).default({}),
  references: z.array(referenceSchema).default([]),
  evidence: z.array(evidenceSchema).default([]),
});

export const bundleSchema = z.object({
  examCode,
  groups: z.array(z.unknown()).default([]),
  questions: z.array(z.unknown()),
});

export const generatedQuestionSchema = z.object({
  id,
  examCode,
  origin: z.literal('generated'),
  source: z.null(),
  type: typeSchema,
  stem: text,
  options: z.array(optionSchema).min(2).max(50),
  prompts: z.array(optionSchema).max(50).optional(),
  selectCount: z.number().int().positive().nullable(),
  groupId: id.nullable(),
  domainId: id,
  objectiveId: id,
  difficulty: difficultySchema,
  topic: z.string(),
  key: anyAnswerSchema,
  explanation: text,
  optionNotes: z.record(z.string(), z.string()).default({}),
  references: z.array(referenceSchema).default([]),
  validation: z.object({
    status: statusSchema,
    note: z.string(),
    checkedAt: isoDate.nullable(),
    corrections: z.array(correctionSchema).default([]),
    evidence: z.array(evidenceSchema).default([]),
  }),
});

/** The least a broken entry needs so that it can still be listed for review. */
export const salvageSchema = z.object({
  id,
  type: typeSchema,
  stem: text,
  options: z.array(optionSchema).min(2).max(50),
  key: anyAnswerSchema,
});

export const describeZodError = (error: z.ZodError): string =>
  error.issues
    .slice(0, 5)
    .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('; ');
