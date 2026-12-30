import type { CSSProperties } from 'react';
import { Icon } from '../../components/Icon.tsx';

/** What the whole picture says, for someone who does not see it. */
export const EXAMPLE_TEXT =
  'Example of a practice exam, with made-up figures: the Azure AI Cloud Developer Associate (AI-200) exam at ' +
  'question 24 of 50, 01:12:05 remaining, asking which Azure Container Apps resource starts a run for each ' +
  'Service Bus message, with no compute when idle, with Event-driven job selected. Around it: a practice score of ' +
  '89%, above the 70% practice line; answers saved as you go; and domain feedback of 94% on Containers.';

// Condensed from ai-200-g002 in content/generated, one of the project's own questions.
const OPTIONS = ['Scheduled job', 'HTTP-scaled app', 'Event-driven job', 'Manual job'];
const PICKED = 'Event-driven job';

/*
 * The picture is laid out on a 1100 by 775 drawing: the SVG uses it as its view box, and the
 * boxes over it are placed and sized in the same units (--u in landing.css).
 */
const RIBBON_OUTER =
  'M1880 350C1975 272 2120 288 2190 368C2252 440 2240 535 2330 600C2430 672 2420 775 2330 842C2215 932 2012 918 1892 985' +
  'C1790 955 1650 1080 1505 990C1388 925 1318 840 1322 750C1330 645 1420 590 1520 540C1645 477 1790 424 1880 350Z';
const RIBBON_INNER =
  'M1892 400C1972 318 2094 322 2150 394C2214 468 2184 565 2284 634C2362 692 2362 750 2298 806C2204 886 2004 934 1868 948' +
  'C1770 1064 1650 962 1540 960C1450 905 1392 836 1394 764C1400 685 1466 634 1562 592C1678 532 1796 462 1892 400Z';
const RIBBON_SHEEN =
  'M1884 372C1972 297 2108 305 2170 381C2232 455 2212 550 2307 617C2396 682 2392 762 2314 824C2210 909 2008 930 1880 968' +
  'C1780 1010 1646 1030 1522 976C1418 915 1352 838 1356 757C1363 665 1442 612 1540 566C1660 505 1793 443 1884 372Z';
const DROP =
  'M1450 299C1494 298 1521 334 1513 373C1505 408 1462 400 1431 426C1403 449 1406 491 1372 492C1338 493 1327 457 1340 426' +
  'C1354 394 1380 391 1392 356C1402 322 1418 300 1450 299Z';

function Scenery() {
  return (
    <svg className="stage-scenery" viewBox="1320 275 1100 775" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="iris" gradientUnits="userSpaceOnUse" x1="1330" y1="330" x2="2410" y2="1000">
          <stop offset="0" style={{ stopColor: 'var(--iris-4)' }} />
          <stop offset="0.22" style={{ stopColor: 'var(--iris-1)' }} />
          <stop offset="0.4" style={{ stopColor: 'var(--iris-light)' }} />
          <stop offset="0.6" style={{ stopColor: 'var(--iris-2)' }} />
          <stop offset="0.78" style={{ stopColor: 'var(--iris-3)' }} />
          <stop offset="1" style={{ stopColor: 'var(--iris-1)' }} />
        </linearGradient>
        <radialGradient id="drop" cx="0.42" cy="0.36" r="0.68">
          <stop offset="0" style={{ stopColor: 'var(--iris-light)', stopOpacity: 0.04 }} />
          <stop offset="0.7" style={{ stopColor: 'var(--iris-body)' }} />
          <stop offset="1" style={{ stopColor: 'var(--iris-light)', stopOpacity: 0.6 }} />
        </radialGradient>
      </defs>
      <g className="ribbon">
        <path d={`${RIBBON_OUTER}${RIBBON_INNER}`} fill="var(--iris-body)" fillRule="evenodd" />
        <path d={`${RIBBON_OUTER}${RIBBON_INNER}`} fill="url(#iris)" fillRule="evenodd" opacity="0.28" />
        <g fill="none" stroke="url(#iris)">
          <path d={RIBBON_OUTER} strokeWidth="4" />
          <path d={RIBBON_INNER} strokeWidth="3" />
          <path d={RIBBON_SHEEN} strokeWidth="24" opacity="0.16" />
          <path d={RIBBON_SHEEN} strokeWidth="8" opacity="0.42" />
        </g>
        <g fill="none" stroke="var(--iris-light)" strokeLinecap="round" opacity="0.75">
          <path d={RIBBON_OUTER} strokeWidth="1.4" strokeDasharray="170 130 60 210" />
          <path d={RIBBON_SHEEN} strokeWidth="2" strokeDasharray="90 260 140 180" />
        </g>
      </g>
      <g className="drops">
        {[
          <path key="blob" d={DROP} />,
          <ellipse key="a" cx="1585" cy="314" rx="26" ry="20" transform="rotate(-28 1585 314)" />,
          <circle key="b" cx="1636" cy="336" r="9" />,
          <ellipse key="c" cx="2360" cy="875" rx="23" ry="25" transform="rotate(30 2360 875)" />,
          <circle key="d" cx="2389" cy="821" r="9" />,
        ].map((shape) => (
          <g key={shape.key} fill="url(#drop)" stroke="url(#iris)" strokeWidth="2">
            {shape}
          </g>
        ))}
        <g fill="none" stroke="var(--iris-light)" strokeWidth="5" strokeLinecap="round" opacity="0.85">
          <path d="M1425 322C1438 312 1455 311 1470 318M1352 446C1349 460 1353 471 1362 478M1571 308C1577 302 1586 300 1594 302M2346 866C2349 860 2355 857 2361 857" />
        </g>
      </g>
    </svg>
  );
}

export function ExamIllustration() {
  return (
    <figure className="exam-figure">
      <div className="stage" role="img" aria-label={EXAMPLE_TEXT}>
        <div className="stage-canvas">
          <Scenery />

          <div className="mock frost">
            <p className="mock-title">Azure AI Cloud Developer Associate (AI-200)</p>
            <div className="mock-meta">
              <span className="mock-example">Example exam</span>
              <span className="mock-time">
                <Icon name="clock" />
                <b>01:12:05</b> remaining
              </span>
              <span className="mock-count">Question 24 of 50</span>
            </div>
            <div className="mock-progress">
              <span style={{ '--done': '48%' } as CSSProperties} />
            </div>
            <div className="mock-question">
              <b>Q:</b>
              <p>
                Which Azure Container Apps resource starts a run for each Service Bus message, with no compute when
                idle?
              </p>
            </div>
            <div className="mock-options">
              {OPTIONS.map((option, index) => (
                <span key={option} className={option === PICKED ? 'mock-option is-picked' : 'mock-option'}>
                  <i>{option === PICKED ? <Icon name="check" /> : 'ABCD'[index]}</i>
                  {option}
                </span>
              ))}
            </div>
            <div className="mock-actions">
              <span className="mock-button">
                <Icon name="arrow-back" />
                Previous
              </span>
              <span className="mock-button button-rose">
                Next
                <Icon name="arrow" />
              </span>
              <span className="mock-button">
                <Icon name="flag" />
                Flag for Review
              </span>
            </div>
          </div>

          <div className="float float-score frost">
            <p>Practice score</p>
            <div className="ring">
              <svg viewBox="0 0 100 100" aria-hidden="true" focusable="false">
                <circle className="ring-track" cx="50" cy="50" r="42" />
                <circle className="ring-value" cx="50" cy="50" r="42" pathLength="100" strokeDasharray="89 100" />
              </svg>
              <strong>89%</strong>
            </div>
            <p className="float-note">
              Above the 70% <br />
              practice line
            </p>
          </div>

          <div className="float float-resume frost">
            <Icon name="resume" />
            <p>
              <strong>
                Pick up where <br />
                you left off
              </strong>
              <span>Answers saved as you go</span>
            </p>
          </div>

          <div className="float float-feedback frost">
            <Icon name="chat" />
            <p>
              <strong>Domain feedback:</strong>
              <span>94% on Containers</span>
            </p>
          </div>
        </div>
      </div>
      <figcaption>An example screen. Its figures are illustrative, not real results.</figcaption>
    </figure>
  );
}
