import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Icon } from './Icon.tsx';

interface DialogProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  actions?: ReactNode;
  wide?: boolean;
  /** Exam dialogs stay opaque. */
  solid?: boolean;
  /** Nothing may close it for now. */
  locked?: boolean;
  /** Spoken while open: everything outside a modal dialog is inert, live regions included. */
  announcements?: string[];
}

/** Only what arrives after the dialog opened is new. */
function Announcer({ message }: { message: string }) {
  const before = useRef(message);
  if (message !== before.current) before.current = '';
  return (
    <p className="sr-only" aria-live="assertive">
      {message === before.current ? '' : message}
    </p>
  );
}

/** Native modal dialog: traps focus, closes on Escape and returns focus to the opener. */
export function Dialog({ open, title, onClose, children, actions, wide, solid, locked, announcements }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  const titleId = useId();
  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      opener.current = document.activeElement;
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
      // A navigation inside the dialog may have moved focus on purpose; only restore a lost focus.
      const active = document.activeElement;
      if ((active === null || active === document.body || dialog.contains(active)) && opener.current instanceof HTMLElement) {
        opener.current.focus();
      }
    }
  }, [open]);

  const dismiss = () => {
    if (!locked) onClose();
  };

  // The element stays mounted while closed, so there is something to close and focus to restore.
  return (
    <dialog
      ref={ref}
      className={`dialog${wide ? ' dialog-wide' : ''}${solid ? ' dialog-solid' : ' glass glass-text'}`}
      aria-labelledby={titleId}
      {...(locked ? { closedby: 'none' } : {})}
      onKeyDown={(event) => {
        if (locked && event.key === 'Escape') event.preventDefault();
      }}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) dismiss();
      }}
      onClose={() => {
        // A browser may close a dialog without a cancel event (a repeated Escape).
        if (!openRef.current || ref.current?.open) return;
        if (locked) ref.current?.showModal();
        else onClose();
      }}
    >
      {open && (
        <div className="dialog-panel">
          <header className="dialog-head">
            <h2 id={titleId}>{title}</h2>
            <button type="button" className="icon-button" onClick={dismiss} disabled={locked} aria-label="Close dialog">
              <Icon name="cross" />
            </button>
          </header>
          {announcements?.map((message, index) => <Announcer key={index} message={message} />)}
          <div className="dialog-body">{children}</div>
          {actions && <footer className="dialog-actions">{actions}</footer>}
        </div>
      )}
    </dialog>
  );
}
