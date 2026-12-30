import { Component, type ReactNode } from 'react';
import { captureError } from '../monitoring/errors.ts';

/** Last resort for a rendering fault: say so and offer a way back, instead of a blank page. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown) {
    captureError(error);
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="page">
        <div className="state state-error" role="alert">
          <h1>This page stopped working</h1>
          <p>Your saved answers are kept. Reload the page to continue.</p>
          <button type="button" className="button button-primary" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </main>
    );
  }
}
