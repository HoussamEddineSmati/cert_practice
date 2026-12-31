import { useLayoutEffect, useRef, type HTMLAttributes } from 'react';

/**
 * Buttons of which one is pressed, in one glass container with a thumb that slides to it. The buttons
 * are the caller's own; the thumb is measured from the one marked `aria-pressed="true"` and is only
 * decoration, so without it (no layout, no script measure) that button draws itself as selected.
 */
export function Segmented({ children, ...group }: Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'role'>) {
  const box = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);

  const place = () => {
    const container = box.current;
    const mark = thumb.current;
    if (!container || !mark) return;
    const pressed = container.querySelector<HTMLElement>(':scope > button[aria-pressed="true"]');
    const measured = Boolean(pressed?.offsetWidth);
    container.classList.toggle('has-thumb', measured);
    if (!pressed || !measured) return;
    // Set through the CSSOM, which the Content-Security-Policy allows where a style attribute in markup is not.
    mark.style.width = `${pressed.offsetWidth}px`;
    mark.style.height = `${pressed.offsetHeight}px`;
    mark.style.transform = `translate(${pressed.offsetLeft}px, ${pressed.offsetTop}px)`;
  };

  // After every render: the pressed button, or a count inside a label, may have changed.
  useLayoutEffect(place);

  useLayoutEffect(() => {
    const container = box.current;
    if (!container) return;
    // It slides from the second placement on, not in from the corner when the page arrives.
    const frame = requestAnimationFrame(() => container.classList.add('is-settled'));
    // The font arriving, or the screen turning, changes every button's size.
    const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    sizes?.observe(container);
    for (const button of container.querySelectorAll(':scope > button')) sizes?.observe(button);
    return () => {
      cancelAnimationFrame(frame);
      sizes?.disconnect();
    };
  }, []);

  return (
    <div {...group} ref={box} className="segmented" role="group">
      <span ref={thumb} className="segmented-thumb" aria-hidden="true" />
      {children}
    </div>
  );
}
