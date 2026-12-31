export type Level = 'Fundamentals' | 'Associate' | 'Expert' | 'Specialty';
export type Difficulty = 'easy' | 'medium' | 'hard';
export type QuestionType = 'single' | 'multiple' | 'true-false' | 'yes-no' | 'matching' | 'ordering';
export type ValidationStatus = 'verified' | 'corrected' | 'needs-review' | 'outdated' | 'unreviewed';
export type Origin = 'imported' | 'generated';

export interface Reference { title: string; url: string }

// ---- catalog
export interface Objective { id: string; name: string; skills: string[] }
export interface Domain { id: string; name: string; weightMin: number; weightMax: number; objectives: Objective[] }
export interface Certification {
  examCode: string;            // 'AI-200'
  title: string;               // certification name
  examTitle: string;
  level: Level;
  description: string;
  status: 'active' | 'retiring';
  retirementDate: string | null;      // ISO date
  durationMinutes: number;
  durationSource: 'certification-page' | 'exam-type-policy'; // policy = Microsoft's per-exam-type table
  passingScore: 700;
  skillsMeasuredAsOf: string | null;  // ISO date of the objectives listed
  upcomingChange: string | null;      // e.g. 'Skills measured change on January 15, 2027'
  prerequisites: string | null;
  certificationUrl: string;
  studyGuideUrl: string;
  lastVerified: string;               // ISO date
  domains: Domain[];
}
export interface PoolCell { domainId: string; objectiveId: string; difficulty: Difficulty; count: number }
export interface CertificationSummary extends Omit<Certification, 'domains'> {
  domains: Pick<Domain, 'id' | 'name' | 'weightMin' | 'weightMax'>[];
  eligibleQuestions: number;          // 0 = no question bank yet
  sampleQuestions: number;            // 0 = no free sample
}
export interface CertificationDetail extends Certification {
  eligibleQuestions: number;
  sampleQuestions: number;            // 0 = no free sample
  pool: PoolCell[];                   // eligible only
  typeCounts: Partial<Record<QuestionType, number>>;
  incorrectCount: number; flaggedCount: number;  // available to practise; 0 when signed out
  defaults: { questionCount: number; timeLimitMinutes: number };
}

// ---- questions
export interface Option { id: string; text: string }
export interface CaseSection { title: string; body: string }     // body: plain text, blank line = paragraph, '- ' = bullet
export interface QuestionGroup { id: string; kind: 'scenario' | 'case-study'; title: string; sections: CaseSection[] }

export type Answer =
  | { type: 'choice'; optionIds: string[] }                 // single, multiple, true-false, yes-no
  | { type: 'matching'; pairs: Record<string, string> }     // promptId -> optionId
  | { type: 'ordering'; order: string[] };                  // option ids in order

export interface SessionQuestion {        // safe to show during an exam
  id: string; type: QuestionType; stem: string;
  options: Option[];                      // choices; matching choices; ordering items
  prompts?: Option[];                     // matching only: left-hand side
  selectCount: number | null;             // 'multiple': how many to select; 'ordering': how many items belong in the answer
  groupId: string | null;
  domainId: string; objectiveId: string; difficulty: Difficulty; topic: string;
}
export interface BankQuestion extends SessionQuestion {
  examCode: string; origin: Origin;
  source: { file: string; number: number } | null;     // null when generated
  key: Answer; explanation: string;
  optionNotes: Record<string, string>;    // optionId -> why it is wrong (or right)
  references: Reference[];
  validation: Validation;
}
export interface Correction { field: string; from: string; to: string; reason: string }
export interface Validation {
  status: ValidationStatus; note: string; checkedAt: string | null;
  corrections: Correction[];
  evidence: { url: string; quote: string }[];
  // admin decisions; superseded: an approval of an earlier version of the question, no longer applied
  history: { at: string; status: ValidationStatus; note: string; superseded?: true }[];
}

// ---- free sample: public by design, so it carries its answers
export type SampleQuestion = Pick<BankQuestion, 'id' | 'type' | 'stem' | 'options' | 'selectCount' | 'groupId' | 'topic' | 'explanation' | 'optionNotes' | 'references'>
  & { key: Extract<Answer, { type: 'choice' }>; domainName: string };
export interface SampleQuiz { examCode: string; title: string; groups: QuestionGroup[]; questions: SampleQuestion[] }

// ---- attempts
export type AttemptMode = 'full' | 'custom' | 'incorrect' | 'flagged';
export interface AttemptConfig {
  examCode: string; mode: AttemptMode;
  domainIds: string[]; objectiveIds: string[]; difficulties: Difficulty[];   // empty = all
  questionCount: number;                  // 1..150
  timeLimitMinutes: number | null;        // null = untimed, else 1..240
  shuffleQuestions: boolean; shuffleOptions: boolean;
  study: boolean;                         // explanation after each question; always untimed. Absent in a request = false
}
export interface ItemState { questionId: string; answer: Answer | null; flagged: boolean }
export interface AttemptSession {
  id: string; status: 'in-progress'; config: AttemptConfig; certificationTitle: string;
  startedAt: string; deadlineAt: string | null; serverNow: string;   // use serverNow to correct clock skew
  total: number; questions: SessionQuestion[]; groups: QuestionGroup[]; items: ItemState[];
  checked: Record<string, QuestionFeedback>;   // study only: by question id, the checked ones alone; {} for exams
}
export interface AttemptSummary {
  id: string; examCode: string; certificationTitle: string; mode: AttemptMode;
  status: 'in-progress' | 'submitted'; startedAt: string; submittedAt: string | null; deadlineAt: string | null;
  total: number; answered: number; flagged: number;
  scorePercent: number | null; passedBenchmark: boolean | null;   // passedBenchmark is always null for study
  study: boolean;
}
export interface AreaScore { id: string; name: string; correct: number; total: number; percent: number }
export type Outcome = 'correct' | 'incorrect' | 'unanswered';
/**
 * POST /attempts/:id/items/:questionId/check. The answer has to be complete, else 422 INCOMPLETE_ANSWER:
 * choice: at least `selectCount ?? 1` options; matching: every prompt; ordering: `selectCount` items.
 */
export interface CheckRequest { answer: Answer }
export interface QuestionFeedback {
  outcome: Outcome; key: Answer; explanation: string;
  answer: Answer;                         // the stored, locked answer; what a repeated check sent is ignored
  optionNotes: Record<string, string>; references: Reference[]; corrections: Correction[];
}
export interface ReviewItem {
  question: Omit<BankQuestion, 'validation'> & { validationStatus: ValidationStatus; corrections: Correction[] };
  answer: Answer | null; flagged: boolean; outcome: Outcome;
}
export interface AttemptResult {
  summary: AttemptSummary; config: AttemptConfig;
  correct: number; incorrect: number; unanswered: number; total: number;
  scorePercent: number; benchmarkPercent: 70; passedBenchmark: boolean | null;   // null for study
  timeSpentSeconds: number; autoSubmitted: boolean;
  byDomain: AreaScore[]; byObjective: AreaScore[];
  groups: QuestionGroup[]; items: ReviewItem[];
}

// ---- dashboard
export interface CertificationProgress {
  // attempts counts exams only. A certification that has only been studied has 0 and null scores.
  examCode: string; title: string; attempts: number; averageScore: number | null; bestScore: number | null; lastScore: number | null;
  questionsSeen: number; eligibleQuestions: number; incorrectCount: number; flaggedCount: number;
  scores: { attemptId: string; submittedAt: string; scorePercent: number }[];   // oldest first
}
export interface WeakArea extends AreaScore { examCode: string; domainId: string; domainName: string }
export interface Dashboard {
  totals: { examsCompleted: number; questionsAnswered: number; averageScore: number | null; timeSpentSeconds: number };
  inProgress: AttemptSummary[]; recent: AttemptSummary[];         // recent: 5 submitted
  byCertification: CertificationProgress[];
  weakAreas: WeakArea[];          // objectives with >= 3 answered and < 70%, worst first, max 8
}

// ---- accounts
export interface AuthUser { id: string; email: string; name: string; isAdmin: boolean; hasPassword: boolean; hasGoogle: boolean; emailVerified: boolean; twoFactor: TwoFactorState }
/** All false for anyone but an administrator. `available`: this server can do it. `confirmed`: by this session, in the last 12 hours. */
export interface TwoFactorState { available: boolean; enabled: boolean; confirmed: boolean }
export interface AuthState {
  user: AuthUser | null; googleEnabled: boolean;
  emailEnabled: boolean;                  // account emails are on
  remindersEnabled: boolean;              // study reminders are sent: emails on, and the daily job has its CRON_SECRET
}
export interface SignupRequest { name: string; email: string; password: string }
export interface LoginRequest { email: string; password: string }
export interface ForgotRequest { email: string }
export interface ResetRequest { token: string; password: string }   // token: from the fragment of the emailed link
export interface VerifyRequest { token: string }
export interface ChangePasswordRequest { currentPassword: string; newPassword: string }
export type AuthErrorCode = 'google_failed' | 'google_cancelled' | 'google_unverified' | 'google_link_required'
  | 'google_too_many'    // too many new accounts from this network
  | 'google_cookies';    // the callback came without the sign-in cookie: blocked, or older than 10 minutes

// ---- account page
export interface UpdateAccountRequest { name: string }                 // PATCH /account -> AuthState
export interface SessionInfo { id: string; device: string; createdAt: string; lastSeenAt: string; current: boolean }
export interface EndSessionsResult { ended: number }                   // POST /account/sessions/end-others

// ---- two-step sign-in (administrators). INVALID_CODE is a 401 that does not mean the session is lost.
export interface TwoFactorSetupRequest { password?: string }           // required when the account has a password
export interface TwoFactorSetup { secret: string; otpauthUrl: string } // secret: base32, for typing by hand
export interface TwoFactorCodeRequest { code: string }                 // six digits, or (not for enable) a recovery code
export interface RecoveryCodes { recoveryCodes: string[] }             // shown once

// ---- study plans and reminders
export interface StudyPlan {
  examCode: string;
  targetDate: string;                     // YYYY-MM-DD
  days: number[];                         // 0 = Sunday .. 6; at least one
  questionsPerDay: number;                // 5..100
  reminders: boolean;
  timeZone: string;                       // IANA name; every date in a plan is a date there
  createdAt: string;
}
export type StudyPlanRequest = Pick<StudyPlan, 'targetDate' | 'days' | 'questionsPerDay' | 'reminders' | 'timeZone'>;   // PUT /plans/:examCode
export interface StudyPlanDay { date: string; planned: boolean; done: number }
export interface StudyPlanView extends StudyPlan {
  title: string;
  today: { due: boolean; done: number; goal: number };   // due: a planned day with the goal not yet reached
  daysLeft: number;                       // to targetDate; 0 on the day, negative once it has passed
  week: StudyPlanDay[];                   // the current week, Sunday first, so week[i] is weekday i
  questionsSeen: number; eligibleQuestions: number;
  onTrack: boolean;                       // at this pace every eligible question is seen by targetDate
}
export interface UnsubscribeRequest { token: string }                  // POST /reminders/unsubscribe (public) -> 204
export interface ReminderRun { sent: number; skipped: number; failed: number }   // GET /cron/reminders

// ---- admin
export type AdminAction =
  | 'question-review' | 'import' | 'admin-granted'
  | 'two-factor-enabled' | 'two-factor-disabled' | 'two-factor-recovery-used' | 'two-factor-codes-replaced';
export interface AdminLogEntry { id: number; at: string; actor: string; action: AdminAction; target: string | null; summary: string }
export interface AdminQuestionRow {
  id: string; examCode: string; type: QuestionType; stem: string; topic: string; domainId: string; objectiveId: string;
  difficulty: Difficulty; origin: Origin; status: ValidationStatus; corrections: number; source: BankQuestion['source'];
}
export interface Page<T> { items: T[]; page: number; pageSize: number; total: number }
export interface AdminSummary { examCode: string; total: number; byStatus: Record<ValidationStatus, number>; byOrigin: Record<Origin, number>; byType: Partial<Record<QuestionType, number>> }
export interface ImportReport { ok: boolean; added: number; updated: number; unchanged: number; errors: { path: string; message: string }[] }
export interface ApiError { error: { code: string; message: string; details?: unknown } }
/** `details` of a refusal that says when to come back; the Retry-After header carries the same number. */
export interface RetryDetails { retryAfterSeconds: number }
/** `details` of 429 EXAM_LIMIT: the day's starts are used up, or too many exams are unfinished. */
export interface ExamLimitDetails extends RetryDetails { reason: 'daily' | 'unfinished' }
export interface Health { ok: boolean }
