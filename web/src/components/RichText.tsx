import { Fragment } from 'react';

function inline(text: string) {
  return text.split(/(`[^`\n]+`)/g).map((part, i) =>
    part.length > 2 && part.startsWith('`') && part.endsWith('`') ? (
      <code key={i}>{part.slice(1, -1)}</code>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    ),
  );
}

/** Even parts are prose, odd parts are the code between ``` fences. A language counts only on its own line. */
const splitFences = (text: string) => text.split(/```(?:[\w+#.-]*\r?\n)?([\s\S]*?)```/g);

function CodeBlock({ code }: { code: string }) {
  return <code className="code-block">{code.replace(/\r?\n$/, '')}</code>;
}

/**
 * Question text as supplied: whitespace preserved, long tokens wrapped, ``` fences and
 * `backticks` shown as code. Never interprets HTML.
 */
export function RichText({ text, className = '' }: { text: string; className?: string }) {
  return (
    <span className={`rich ${className}`.trim()} dir="auto">
      {splitFences(text).map((part, i) =>
        i % 2 ? <CodeBlock key={i} code={part} /> : <Fragment key={i}>{inline(part)}</Fragment>,
      )}
    </span>
  );
}

/** Blank line = paragraph, "- " = bullet. */
function Prose({ text }: { text: string }) {
  const blocks = text.trim().split(/\n\s*\n/);
  return (
    <>
      {blocks.map((block, index) => {
        const lines = block.split('\n');
        const groups: { bullet: boolean; lines: string[] }[] = [];
        for (const line of lines) {
          const bullet = line.startsWith('- ');
          const last = groups[groups.length - 1];
          if (last && last.bullet === bullet) last.lines.push(line);
          else groups.push({ bullet, lines: [line] });
        }
        return (
          <Fragment key={index}>
            {groups.map((group, i) =>
              group.bullet ? (
                <ul key={i}>
                  {group.lines.map((line, j) => (
                    <li key={j}>
                      <RichText text={line.slice(2)} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p key={i}>
                  <RichText text={group.lines.join('\n')} />
                </p>
              ),
            )}
          </Fragment>
        );
      })}
    </>
  );
}

/** Case study, scenario and explanation bodies. Fences come out first: code may hold blank lines and dashes. */
export function SectionBody({ body }: { body: string }) {
  return (
    <div className="section-body">
      {splitFences(body).map((part, i) =>
        i % 2 ? (
          <div key={i} className="rich" dir="auto">
            <CodeBlock code={part} />
          </div>
        ) : part.trim() ? (
          <Prose key={i} text={part} />
        ) : null,
      )}
    </div>
  );
}
