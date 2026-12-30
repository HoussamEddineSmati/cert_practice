/** Screens that list attempts reload when one is created, closed or removed behind their back. */
const listeners = new Set<() => void>();

export function onAttemptsChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function attemptsChanged(): void {
  for (const listener of [...listeners]) listener();
}
