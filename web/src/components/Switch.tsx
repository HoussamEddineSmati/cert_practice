import type { InputHTMLAttributes, ReactNode } from 'react';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'role' | 'className' | 'children'> & {
  children: ReactNode;
};

/**
 * A setting that is on or off at once: a real checkbox announced as a switch, so Space, a tap on the
 * label and the form all work as for any checkbox. Lists to choose from stay checkboxes.
 */
export function Switch({ children, ...input }: Props) {
  return (
    <label className="choice switch">
      <span className="switch-box">
        <input {...input} type="checkbox" role="switch" className="switch-input" />
        <span className="switch-thumb" aria-hidden="true" />
      </span>
      <span>{children}</span>
    </label>
  );
}
