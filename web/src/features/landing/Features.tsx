import type { ReactNode } from 'react';

/** Two-tone line icons, drawn on a 48 unit grid. */
const FEATURES: { title: string; text: string; icon: ReactNode }[] = [
  {
    title: 'Simulated Exam Mode',
    text: 'Timed mock exams, weighted domain by domain like the official exam.',
    icon: (
      <>
        <circle cx="23" cy="27" r="16" />
        <path className="icon-fill" d="M23 27V15a12 12 0 0110.4 18z" />
        <path d="M18 4h10M23 4v7M36 12l4 4" />
      </>
    ),
  },
  {
    title: 'Detailed Explanations',
    text: 'Why each answer is right or wrong, with official references.',
    icon: (
      <>
        <path d="M22 13c-4-3.5-10-4.500-18-3v27c8-1.500 14-.5 18 3 1.200-1 2.600-1.900 4.200-2.500M22 13c4-3.500 10-4.500 18-3v13M22 13v27" />
        <circle className="icon-fill" cx="34" cy="33" r="7.5" />
        <path d="M39.500 38.500L45 44" />
      </>
    ),
  },
  {
    title: 'Readiness by Domain',
    text: 'See your weak areas, domain by domain.',
    icon: (
      <>
        <path className="icon-fill" d="M6 42V31h7v11zM20 42V26h7v16zM34 42V20h7v22z" />
        <path d="M6 22l12-11 8 6L41 5M32 5h9v9" />
      </>
    ),
  },
  {
    title: 'Practice Your Mistakes',
    text: 'Retake the questions you missed or flagged.',
    icon: (
      <>
        <path d="M7.5 30A18 18 0 1011.5 11.5L5 18M5 8v10h10" />
        <path className="icon-fill" d="M20 17h12l-3 4.5 3 4.5H20z" />
        <path d="M20 33V17" />
      </>
    ),
  },
];

export function Features() {
  return (
    <section id="features" tabIndex={-1} className="landing-section features" aria-labelledby="features-title">
      <h2 id="features-title">Engineered for Exam Day Success</h2>
      <ul>
        {FEATURES.map((feature) => (
          <li key={feature.title} className="frost">
            <svg className="feature-icon" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
              {feature.icon}
            </svg>
            <div>
              <h3>{feature.title}</h3>
              <p>{feature.text}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
