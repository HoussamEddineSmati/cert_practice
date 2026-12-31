/** What administrators have done, newest first. */
import { useSearchParams } from 'react-router-dom';
import type { AdminAction } from '../../../../shared/contract.ts';
import { api } from '../../api/index.ts';
import { Pagination } from '../../components/Pagination.tsx';
import { EmptyState, ErrorState, Skeleton } from '../../components/States.tsx';
import { formatDateTime, plural } from '../../lib/format.ts';
import { useAsync } from '../../lib/useAsync.ts';
import { useReloadAfterStepUp } from './useReloadAfterStepUp.ts';

const PAGE_SIZE = 25;

const ACTIONS: Record<AdminAction, string> = {
  'question-review': 'Question reviewed',
  import: 'Import',
  'admin-granted': 'Administrator added',
  'two-factor-enabled': 'Two-step sign-in turned on',
  'two-factor-disabled': 'Two-step sign-in turned off',
  'two-factor-recovery-used': 'Recovery code used',
  'two-factor-codes-replaced': 'Recovery codes replaced',
};

export function AdminLog() {
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Number(params.get('page')) || 1);
  const entries = useAsync((signal) => api.adminLog(page, PAGE_SIZE, signal), String(page));
  useReloadAfterStepUp(entries);
  const { data, error, loading, reload } = entries;
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;
  const show = (next: number) =>
    setParams((current) => {
      const changed = new URLSearchParams(current);
      changed.set('page', String(next));
      return changed;
    });

  return (
    <section aria-labelledby="log-title">
      <h2 id="log-title">Admin log</h2>
      {!data && loading && <Skeleton label="Loading the log" />}
      {!loading && error !== undefined && <ErrorState error={error} onRetry={reload} title="The log could not be loaded" />}
      {data && error === undefined && (
        <>
          <p className="fine" role="status">
            {plural(data.total, 'entry', 'entries')}
            {loading ? ', updating' : ''}
          </p>
          {data.items.length ? (
            <table className="table stack log">
              <caption className="sr-only">Admin log</caption>
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Who</th>
                  <th scope="col">Action</th>
                  <th scope="col">Target</th>
                  <th scope="col">Details</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((entry) => (
                  <tr key={entry.id}>
                    <th scope="row">
                      <time dateTime={entry.at}>{formatDateTime(entry.at, true)}</time>
                    </th>
                    <td data-label="Who">
                      <bdi>{entry.actor}</bdi>
                    </td>
                    <td data-label="Action">{ACTIONS[entry.action] ?? entry.action}</td>
                    <td data-label="Target">{entry.target ?? 'None'}</td>
                    <td data-label="Details">
                      <span>{entry.summary}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <EmptyState title="Nothing logged">Reviews, imports and sign-in changes are listed here.</EmptyState>
          )}
          <Pagination page={page} pages={pages} onPage={show} />
        </>
      )}
    </section>
  );
}
