/** Recovery codes, shown once: kept in this component and nowhere else. */
import { useEffect, useRef, useState } from 'react';
import { Notice } from '../../components/States.tsx';

const FILE = 'championcert-recovery-codes.txt';

export function RecoveryCodes({ codes, onSaved }: { codes: string[]; onSaved: () => void }) {
  const [message, setMessage] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const text = `${codes.join('\n')}\n`;
  useEffect(() => heading.current?.focus(), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setMessage('Copied.');
    } catch {
      setMessage('They could not be copied. Select them and copy them by hand.');
    }
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = FILE;
    link.click();
    // Not at once: some browsers read the file after the click has returned.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  return (
    <>
      <h3 ref={heading} tabIndex={-1}>
        Your recovery codes
      </h3>
      <Notice tone="warning">
        Save these now: they are not shown again. Each one works once, if you do not have your authenticator app.
      </Notice>
      <ul className="recovery-codes" aria-label="Recovery codes">
        {codes.map((code) => (
          <li key={code}>
            <code>{code}</code>
          </li>
        ))}
      </ul>
      <div className="actions">
        <button type="button" className="button" onClick={() => void copy()}>
          Copy
        </button>
        <button type="button" className="button" onClick={download}>
          Download
        </button>
        <button type="button" className="button button-primary" onClick={onSaved}>
          I have saved them
        </button>
      </div>
      <p role="status">{message}</p>
    </>
  );
}
