import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { AdminSummary, ValidationStatus } from '../../../../shared/contract.ts';
import { api } from '../../api/index.ts';
import { Pagination } from '../../components/Pagination.tsx';
import { EmptyState, ErrorState, Notice, Skeleton } from '../../components/States.tsx';
import { capitalize, plural, TYPE_LABELS } from '../../lib/format.ts';
import { useAsync } from '../../lib/useAsync.ts';
import { useTitle } from '../../lib/useTitle.ts';
import { useAuth } from '../auth/AuthProvider.tsx';
import { AdminLog } from './AdminLog.tsx';
import { ImportPanel } from './ImportPanel.tsx';
import { QuestionDetail } from './QuestionDetail.tsx';
import { useReloadAfterStepUp } from './useReloadAfterStepUp.ts';

export const STATUSES: ValidationStatus[] = ['verified', 'corrected', 'needs-review', 'outdated', 'unreviewed'];
export const statusLabel = (status: ValidationStatus) => capitalize(status.replace('-', ' '));
const excerpt = (text: string) => (text.length > 160 ? `${text.slice(0, 160).trimEnd()}…` : text);
const PAGE_SIZE = 25;
const FILTER_KEYS = ['examCode', 'status', 'type', 'origin', 'domainId', 'q'] as const;

export function AdminPage() {
  const [params] = useSearchParams();
  return params.get('tab') === 'log' ? <LogTab /> : <Questions />;
}

function Header() {
  const { user } = useAuth();
  const log = useSearchParams()[0].get('tab') === 'log';
  return (
    <>
      <header className="page-head">
        <h1>Question bank</h1>
        <p>Only verified and corrected questions appear in exams.</p>
      </header>
      {user?.twoFactor.available && !user.twoFactor.enabled && (
        <Notice>
          <p>Protect the question bank with two-step sign-in.</p>
          <Link to="/account#two-step" className="link-alone">
            Set it up on your account page
          </Link>
        </Notice>
      )}
      <nav className="tabs" aria-label="Question bank sections">
        <Link to="/admin" aria-current={log ? undefined : 'page'}>
          Questions
        </Link>
        <Link to="/admin?tab=log" aria-current={log ? 'page' : undefined}>
          Admin log
        </Link>
      </nav>
    </>
  );
}

function LogTab() {
  useTitle('Admin log');
  return (
    <div className="page admin">
      <Header />
      <AdminLog />
    </div>
  );
}

function Questions() {
  useTitle('Question bank');
  const [params, setParams] = useSearchParams();
  const selected = params.get('question');
  const page = Math.max(1, Number(params.get('page')) || 1);
  const filters = Object.fromEntries(FILTER_KEYS.map((key) => [key, params.get(key) ?? ''])) as Record<
    (typeof FILTER_KEYS)[number],
    string
  >;
  const summary = useAsync(api.adminSummary, 'summary');
  const list = useAsync(
    (signal) => api.adminQuestions({ ...filters, page, pageSize: PAGE_SIZE }, signal),
    JSON.stringify([filters, page]),
  );
  const domains = useAsync(
    (signal) => (filters.examCode ? api.certification(filters.examCode, signal).then((c) => c.domains) : Promise.resolve([])),
    `domains-${filters.examCode}`,
  );
  useReloadAfterStepUp(summary);
  useReloadAfterStepUp(list);

  const [search, setSearch] = useState(filters.q);
  useEffect(() => setSearch(filters.q), [filters.q]);

  const update = (changes: Record<string, string>, resetPage = true) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (resetPage) next.delete('page');
      for (const [key, value] of Object.entries(changes)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      return next;
    });

  const refresh = () => {
    summary.reload();
    list.reload();
  };

  if (selected) {
    return (
      <div className="page admin">
        <QuestionDetail key={selected} questionId={selected} onBack={() => update({ question: '' }, false)} onReviewed={refresh} />
      </div>
    );
  }

  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / PAGE_SIZE)) : 1;

  return (
    <div className="page admin">
      <Header />

      {summary.data ? (
        <SummaryTable summary={summary.data} onPick={(examCode, status) => update({ examCode, status, domainId: '' })} />
      ) : summary.loading ? (
        <Skeleton rows={1} label="Loading the summary" />
      ) : (
        <ErrorState error={summary.error} onRetry={summary.reload} title="The summary could not be loaded" />
      )}

      <section aria-labelledby="questions-title">
        <h2 id="questions-title">Questions</h2>
        <form
          className="filters"
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            update({ q: search.trim() });
          }}
        >
          <label className="field field-search">
            <span>Search text</span>
            <input type="search" name="q" value={search} onChange={(event) => setSearch(event.target.value)} />
          </label>
          <label className="field">
            <span>Exam</span>
            <select value={filters.examCode} onChange={(event) => update({ examCode: event.target.value, domainId: '' })}>
              <option value="">All</option>
              {summary.data?.map((s) => (
                <option key={s.examCode} value={s.examCode}>
                  {s.examCode}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Status</span>
            <select value={filters.status} onChange={(event) => update({ status: event.target.value })}>
              <option value="">All</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {statusLabel(s)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Type</span>
            <select value={filters.type} onChange={(event) => update({ type: event.target.value })}>
              <option value="">All</option>
              {Object.entries(TYPE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Origin</span>
            <select value={filters.origin} onChange={(event) => update({ origin: event.target.value })}>
              <option value="">All</option>
              <option value="imported">Imported</option>
              <option value="generated">Generated</option>
            </select>
          </label>
          <label className="field">
            <span>Domain</span>
            <select
              value={filters.domainId}
              disabled={!filters.examCode}
              onChange={(event) => update({ domainId: event.target.value })}
            >
              <option value="">{filters.examCode ? 'All' : 'Pick an exam'}</option>
              {domains.data?.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="button">
            Search
          </button>
        </form>

        {!list.data && list.loading && <Skeleton label="Loading questions" />}
        {!list.loading && list.error !== undefined && <ErrorState error={list.error} onRetry={list.reload} />}
        {list.data && list.error === undefined && (
          <>
            <p className="fine" role="status">
              {plural(list.data.total, 'question')}
              {list.loading ? ', updating' : ''}
            </p>
            {list.data.items.length ? (
              <table className="table stack">
                <caption className="sr-only">Questions</caption>
                <thead>
                  <tr>
                    <th scope="col">Id</th>
                    <th scope="col">Question</th>
                    <th scope="col">Type</th>
                    <th scope="col">Difficulty</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.items.map((row) => (
                    <tr key={row.id}>
                      <th scope="row">
                        <button type="button" className="text-button code" onClick={() => update({ question: row.id }, false)}>
                          {row.id}
                        </button>
                      </th>
                      <td data-label="Question">
                        <span className="row-stem">{excerpt(row.stem)}</span>
                        <span className="fine">
                          {row.topic}
                          {row.corrections > 0 ? `, ${plural(row.corrections, 'correction')}` : ''}
                        </span>
                      </td>
                      <td data-label="Type">{TYPE_LABELS[row.type]}</td>
                      <td data-label="Difficulty">{capitalize(row.difficulty)}</td>
                      <td data-label="Status">
                        <span className={`tag status-${row.status}`}>{statusLabel(row.status)}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <EmptyState title="No question matches">Change or clear the filters.</EmptyState>
            )}
            <Pagination page={page} pages={pages} onPage={(next) => update({ page: String(next) }, false)} />
          </>
        )}
      </section>

      <ImportPanel onImported={refresh} />
    </div>
  );
}

function SummaryTable({ summary, onPick }: { summary: AdminSummary[]; onPick: (examCode: string, status: string) => void }) {
  if (!summary.length) return <EmptyState title="The bank is empty">Import a content bundle below.</EmptyState>;
  return (
    <table className="table stack summary">
      <caption>Status by exam</caption>
      <thead>
        <tr>
          <th scope="col">Exam</th>
          <th scope="col" className="num">
            Total
          </th>
          {STATUSES.map((s) => (
            <th scope="col" className="num" key={s}>
              {statusLabel(s)}
            </th>
          ))}
          <th scope="col" className="num">
            Imported
          </th>
          <th scope="col" className="num">
            Generated
          </th>
        </tr>
      </thead>
      <tbody>
        {summary.map((row) => (
          <tr key={row.examCode}>
            <th scope="row">
              <span className="code">{row.examCode}</span>
            </th>
            <td className="num" data-label="Total">
              {row.total}
            </td>
            {STATUSES.map((s) => (
              <td className="num" key={s} data-label={statusLabel(s)}>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => onPick(row.examCode, s)}
                  aria-label={`Show ${plural(row.byStatus[s] ?? 0, `${statusLabel(s)} question`)} for ${row.examCode}`}
                >
                  {row.byStatus[s] ?? 0}
                </button>
              </td>
            ))}
            <td className="num" data-label="Imported">
              {row.byOrigin.imported ?? 0}
            </td>
            <td className="num" data-label="Generated">
              {row.byOrigin.generated ?? 0}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
