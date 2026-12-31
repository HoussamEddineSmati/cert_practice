import type {
  AttemptResult,
  AttemptSession,
  CertificationDetail,
  SessionQuestion,
} from '../../../shared/contract.ts';

const base = { groupId: null, domainId: 'ai-200-d1', objectiveId: 'ai-200-d1-o1', difficulty: 'medium', topic: 'Storage' } as const;
const options = (...texts: string[]) => texts.map((text, i) => ({ id: 'abcdefgh'[i]!, text }));

export const single: SessionQuestion = {
  ...base,
  id: 'q-single',
  type: 'single',
  stem: 'Which command lists groups? Use `az group list`.',
  options: options('Alpha', 'Bravo', 'Charlie'),
  selectCount: null,
};
export const multiple: SessionQuestion = {
  ...base,
  id: 'q-multiple',
  type: 'multiple',
  stem: 'Which two apply?',
  options: options('One', 'Two', 'Three'),
  selectCount: 2,
};
/**
 * Matching and ordering ids are random per attempt (amendment 3), so these say nothing about
 * order or pairing and no test can lean on them doing so.
 */
export const ids = {
  queue: 'e07c4b9a15d2f683',
  files: '3b91fd6c80a4e527',
  serviceBus: 'c5d20a7f4e19b836',
  blob: '18ae93c6b07d5f42',
  build: '9f3c1a7e2b4d8c01',
  push: '2d8b60f4a1c97e35',
  deploy: 'f4a7e1093c5b2d68',
  remove: '6c10d58b9e2fa473',
};

export const matching: SessionQuestion = {
  ...base,
  id: 'q-matching',
  type: 'matching',
  stem: 'Match each need with a service.',
  prompts: [
    { id: ids.queue, text: 'Queue messages' },
    { id: ids.files, text: 'Store files' },
  ],
  options: [
    { id: ids.serviceBus, text: 'Service Bus' },
    { id: ids.blob, text: 'Blob Storage' },
  ],
  selectCount: null,
};
export const ordering: SessionQuestion = {
  ...base,
  id: 'q-ordering',
  type: 'ordering',
  stem: 'Put the deployment steps in order.',
  options: [
    { id: ids.build, text: 'Build' },
    { id: ids.push, text: 'Push' },
    { id: ids.deploy, text: 'Deploy' },
    { id: ids.remove, text: 'Delete' },
  ],
  selectCount: 3,
};

export function session(overrides: Partial<AttemptSession> = {}): AttemptSession {
  const questions = overrides.questions ?? [single, multiple, ordering];
  const now = new Date().toISOString();
  return {
    id: 'attempt-1',
    status: 'in-progress',
    config: {
      examCode: 'AI-200',
      mode: 'custom',
      domainIds: [],
      objectiveIds: [],
      difficulties: [],
      questionCount: questions.length,
      timeLimitMinutes: null,
      shuffleQuestions: false,
      shuffleOptions: false,
      study: false,
    },
    certificationTitle: 'Azure AI Engineer',
    startedAt: now,
    deadlineAt: null,
    serverNow: now,
    total: questions.length,
    questions,
    groups: [],
    items: questions.map((q) => ({ questionId: q.id, answer: null, flagged: false })),
    checked: {},
    ...overrides,
  };
}

export const result: AttemptResult = {
  summary: {
    id: 'attempt-1',
    examCode: 'AI-200',
    certificationTitle: 'Azure AI Engineer',
    mode: 'custom',
    status: 'submitted',
    startedAt: '2026-12-29T10:00:00Z',
    submittedAt: '2026-12-29T10:10:00Z',
    deadlineAt: null,
    total: 1,
    answered: 0,
    flagged: 0,
    scorePercent: 0,
    passedBenchmark: false,
    study: false,
  },
  config: session().config,
  correct: 0,
  incorrect: 0,
  unanswered: 1,
  total: 1,
  scorePercent: 0,
  benchmarkPercent: 70,
  passedBenchmark: false,
  timeSpentSeconds: 600,
  autoSubmitted: false,
  byDomain: [],
  byObjective: [],
  groups: [],
  items: [],
};

export const detail: CertificationDetail = {
  examCode: 'AI-200',
  title: 'Azure AI Engineer',
  examTitle: 'Developing AI solutions on Azure',
  level: 'Associate',
  description: 'Build AI solutions.',
  status: 'active',
  retirementDate: null,
  durationMinutes: 100,
  durationSource: 'exam-type-policy',
  passingScore: 700,
  skillsMeasuredAsOf: null,
  upcomingChange: null,
  prerequisites: null,
  certificationUrl: 'https://learn.microsoft.com/a',
  studyGuideUrl: 'https://learn.microsoft.com/b',
  lastVerified: '2026-12-29',
  domains: [
    {
      id: 'ai-200-d1',
      name: 'Compute',
      weightMin: 20,
      weightMax: 25,
      objectives: [
        { id: 'ai-200-d1-o1', name: 'Containers', skills: ['Run a container'] },
        { id: 'ai-200-d1-o2', name: 'Functions', skills: [] },
      ],
    },
  ],
  eligibleQuestions: 12,
  sampleQuestions: 0,
  pool: [
    { domainId: 'ai-200-d1', objectiveId: 'ai-200-d1-o1', difficulty: 'easy', count: 5 },
    { domainId: 'ai-200-d1', objectiveId: 'ai-200-d1-o1', difficulty: 'hard', count: 4 },
    { domainId: 'ai-200-d1', objectiveId: 'ai-200-d1-o2', difficulty: 'easy', count: 3 },
  ],
  typeCounts: {},
  incorrectCount: 0,
  flaggedCount: 0,
  defaults: { questionCount: 50, timeLimitMinutes: 100 },
};
