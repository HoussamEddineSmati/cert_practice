import type {
  AdminLogEntry,
  AdminQuestionRow,
  AdminSummary,
  Answer,
  AttemptConfig,
  AttemptResult,
  AttemptSession,
  AttemptSummary,
  AuthState,
  BankQuestion,
  CertificationDetail,
  CertificationSummary,
  ChangePasswordRequest,
  Dashboard,
  ForgotRequest,
  ImportReport,
  ItemState,
  LoginRequest,
  Page,
  QuestionFeedback,
  QuestionGroup,
  ResetRequest,
  SampleQuiz,
  SessionInfo,
  SignupRequest,
  StudyPlan,
  StudyPlanView,
  ValidationStatus,
  VerifyRequest,
} from '../../../shared/contract.ts';
import { ApiRequestError, request } from './client.ts';

const id = encodeURIComponent;

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export const api = {
  session: (signal?: AbortSignal) => request<AuthState>('/auth/session', { signal }),
  signup: (body: SignupRequest) => request<AuthState>('/auth/signup', { method: 'POST', body }),
  login: (body: LoginRequest) => request<AuthState>('/auth/login', { method: 'POST', body }),
  logout: () => request<void>('/auth/logout', { method: 'POST' }),
  forgotPassword: (body: ForgotRequest) => request<unknown>('/auth/forgot', { method: 'POST', body }),
  resetPassword: (body: ResetRequest) => request<void>('/auth/reset', { method: 'POST', body }),
  verifyEmail: (body: VerifyRequest) => request<void>('/auth/verify', { method: 'POST', body }),
  resendVerification: () => request<unknown>('/auth/verify/resend', { method: 'POST', body: {} }),
  changePassword: (body: ChangePasswordRequest) => request<AuthState>('/auth/password', { method: 'POST', body }),

  updateAccount: (body: { name: string }) => request<AuthState>('/account', { method: 'PATCH', body }),
  accountSessions: (signal?: AbortSignal) => request<SessionInfo[]>('/account/sessions', { signal }),
  endSession: (sessionId: string) => request<void>(`/account/sessions/${id(sessionId)}`, { method: 'DELETE' }),
  endOtherSessions: () => request<{ ended: number }>('/account/sessions/end-others', { method: 'POST', body: {} }),

  twoFactorSetup: (body: { password?: string }) =>
    request<{ secret: string; otpauthUrl: string }>('/account/two-factor/setup', { method: 'POST', body }),
  twoFactorEnable: (code: string) =>
    request<{ recoveryCodes: string[] }>('/account/two-factor/enable', { method: 'POST', body: { code } }),
  twoFactorConfirm: (code: string) => request<AuthState>('/account/two-factor/confirm', { method: 'POST', body: { code } }),
  twoFactorDisable: (code: string) => request<AuthState>('/account/two-factor/disable', { method: 'POST', body: { code } }),
  newRecoveryCodes: (code: string) =>
    request<{ recoveryCodes: string[] }>('/account/two-factor/recovery-codes', { method: 'POST', body: { code } }),

  certifications: (signal?: AbortSignal) => request<CertificationSummary[]>('/certifications', { signal }),
  certification: (examCode: string, signal?: AbortSignal) =>
    request<CertificationDetail>(`/certifications/${id(examCode)}`, { signal }),
  sample: (examCode: string, signal?: AbortSignal) => request<SampleQuiz>(`/sample/${id(examCode)}`, { signal }),

  createAttempt: (config: AttemptConfig) => request<AttemptSession>('/attempts', { method: 'POST', body: config }),
  attempts: (filters: { examCode?: string; status?: string } = {}, signal?: AbortSignal) =>
    request<AttemptSummary[]>(`/attempts${query(filters)}`, { signal }),
  attempt: (attemptId: string, signal?: AbortSignal) =>
    request<AttemptSession>(`/attempts/${id(attemptId)}`, { signal }),
  saveItem: (
    attemptId: string,
    questionId: string,
    value: Omit<ItemState, 'questionId'>,
    options: { signal?: AbortSignal; keepalive?: boolean } = {},
  ) =>
    request<ItemState>(`/attempts/${id(attemptId)}/items/${id(questionId)}`, {
      method: 'PUT',
      body: value,
      ...options,
    }),
  submit: (attemptId: string) =>
    request<AttemptResult>(`/attempts/${id(attemptId)}/submit`, { method: 'POST', body: {} }),
  result: (attemptId: string, signal?: AbortSignal) =>
    request<AttemptResult>(`/attempts/${id(attemptId)}/result`, { signal }),
  retake: (attemptId: string, sameQuestions: boolean) =>
    request<AttemptSession>(`/attempts/${id(attemptId)}/retake`, { method: 'POST', body: { sameQuestions } }),
  discard: (attemptId: string) => request<void>(`/attempts/${id(attemptId)}`, { method: 'DELETE' }),
  checkAnswer: (attemptId: string, questionId: string, answer: Answer) =>
    request<QuestionFeedback>(`/attempts/${id(attemptId)}/items/${id(questionId)}/check`, {
      method: 'POST',
      body: { answer },
    }),

  plans: (signal?: AbortSignal) => request<StudyPlanView[]>('/plans', { signal }),
  savePlan: (examCode: string, body: Pick<StudyPlan, 'targetDate' | 'days' | 'questionsPerDay' | 'reminders' | 'timeZone'>) =>
    request<StudyPlanView>(`/plans/${id(examCode)}`, { method: 'PUT', body }),
  deletePlan: (examCode: string) => request<void>(`/plans/${id(examCode)}`, { method: 'DELETE' }),
  unsubscribeReminders: (token: string) =>
    request<void>('/reminders/unsubscribe', { method: 'POST', body: { token } }),

  dashboard: (signal?: AbortSignal) => request<Dashboard>('/dashboard', { signal }),
  resetProgress: (examCode: string | null) =>
    request<{ deletedAttempts: number }>('/progress/reset', {
      method: 'POST',
      body: { examCode, confirm: 'RESET' },
    }),

  adminSummary: (signal?: AbortSignal) => request<AdminSummary[]>('/admin/summary', { signal }),
  adminQuestions: (filters: Record<string, string | number | undefined>, signal?: AbortSignal) =>
    request<Page<AdminQuestionRow>>(`/admin/questions${query(filters)}`, { signal }),
  adminQuestion: (questionId: string, signal?: AbortSignal) =>
    request<{ question: BankQuestion; group: QuestionGroup | null }>(`/admin/questions/${id(questionId)}`, { signal }),
  adminLog: (page: number, pageSize: number, signal?: AbortSignal) =>
    request<Page<AdminLogEntry>>(`/admin/log${query({ page, pageSize })}`, { signal }),
  reviewQuestion: (questionId: string, status: ValidationStatus, note: string) =>
    request<BankQuestion>(`/admin/questions/${id(questionId)}/review`, { method: 'POST', body: { status, note } }),

  /** A rejected bundle answers 422 with the report; hand it back as a report, not as an exception. */
  async importBundle(bundle: unknown, dryRun: boolean): Promise<ImportReport> {
    try {
      return await request<ImportReport>(`/admin/import${dryRun ? '?dryRun=true' : ''}`, {
        method: 'POST',
        body: bundle,
        // A large bundle takes longer than an ordinary request.
        timeoutMs: 60_000,
      });
    } catch (error) {
      if (error instanceof ApiRequestError && error.status === 422) {
        const report = findReport(error.details);
        if (report) return report;
      }
      throw error;
    }
  },
};

function findReport(value: unknown): ImportReport | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<ImportReport> & { report?: unknown };
  if (Array.isArray(candidate.errors) && typeof candidate.ok === 'boolean') return candidate as ImportReport;
  return findReport(candidate.report);
}
