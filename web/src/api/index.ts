import type {
  AdminQuestionRow,
  AdminSummary,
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
  QuestionGroup,
  ResetRequest,
  SampleQuiz,
  SignupRequest,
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
