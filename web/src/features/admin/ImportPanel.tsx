import { useState } from 'react';
import type { ImportReport } from '../../../../shared/contract.ts';
import { api } from '../../api/index.ts';
import { errorMessage, Notice } from '../../components/States.tsx';

export function ImportPanel({ onImported }: { onImported: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [report, setReport] = useState<{ report: ImportReport; dryRun: boolean; text: string } | null>(null);
  // Importing is offered only for exactly the text that passed a dry run.
  const checked = report?.dryRun && report.report.ok && report.text === text;

  const run = async (dryRun: boolean) => {
    if (busy) return;
    const passed = report;
    setError('');
    setReport(null);
    let bundle: unknown;
    try {
      bundle = JSON.parse(text);
    } catch (failure) {
      setError(`This is not valid JSON. ${failure instanceof Error ? failure.message : ''}`);
      return;
    }
    setBusy(true);
    try {
      const result = await api.importBundle(bundle, dryRun);
      setReport({ report: result, dryRun, text });
      if (!dryRun && result.ok) onImported();
    } catch (failure) {
      setError(errorMessage(failure));
      // An import that did not go through can be repeated without checking the same text again.
      if (!dryRun) setReport(passed);
    }
    setBusy(false);
  };

  return (
    <section className="card import" aria-labelledby="import-title">
      <h2 id="import-title">Import questions</h2>
      <p>A JSON content bundle with examCode, groups and questions. Run a check first.</p>
      <label className="field">
        <span>JSON file</span>
        <input
          type="file"
          accept=".json,application/json"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void file.text().then(setText, () => setError('The file could not be read.'));
          }}
        />
      </label>
      <label className="field">
        <span>Bundle</span>
        <textarea className="mono" rows={6} name="bundle" value={text} spellCheck={false} onChange={(event) => setText(event.target.value)} />
      </label>
      <div className="actions">
        <button type="button" className="button" disabled={busy || !text.trim()} onClick={() => void run(true)}>
          {busy ? 'Working' : 'Check without saving'}
        </button>
        <button type="button" className="button button-primary" disabled={busy || !checked} onClick={() => void run(false)}>
          Import
        </button>
      </div>
      {error && (
        <div role="alert">
          <Notice tone="error">{error}</Notice>
        </div>
      )}
      {report && (
        <div role="status">
          <Notice tone={report.report.ok ? 'success' : 'error'}>
            {report.report.ok
              ? `${report.dryRun ? 'Check passed. Would add' : 'Imported. Added'} ${report.report.added}, ${report.dryRun ? 'update' : 'updated'} ${report.report.updated}, unchanged ${report.report.unchanged}.`
              : `The bundle was rejected with ${report.report.errors.length} ${report.report.errors.length === 1 ? 'error' : 'errors'}.`}
          </Notice>
          {report.report.errors.length > 0 && (
            <ul className="import-errors">
              {report.report.errors.map((item, i) => (
                <li key={i}>
                  <code>{item.path}</code>
                  <span>{item.message}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
