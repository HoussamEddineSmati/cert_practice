/** The parts of the Web Locks API the app uses: ifAvailable, steal and release, all asynchronous. */
export function fakeLocks() {
  const held = new Map<string, { stolen: () => void }>();
  return {
    request(
      name: string,
      options: { ifAvailable?: boolean; steal?: boolean },
      callback: (lock: { name: string } | null) => unknown,
    ): Promise<unknown> {
      return new Promise((resolve, reject) => {
        queueMicrotask(() => {
          const current = held.get(name);
          if (current && options.steal) current.stolen();
          else if (current) {
            if (!options.ifAvailable) throw new Error('The stand-in does not queue requests');
            Promise.resolve(callback(null)).then(resolve, reject);
            return;
          }
          const holder = { stolen: () => reject(new DOMException('The lock was stolen', 'AbortError')) };
          held.set(name, holder);
          const free = () => {
            if (held.get(name) === holder) held.delete(name);
          };
          Promise.resolve(callback({ name })).then(
            (value) => {
              free();
              resolve(value);
            },
            (error: unknown) => {
              free();
              reject(error);
            },
          );
        });
      });
    },
    /** Another tab holding the lock, for tests. */
    holdElsewhere(name: string) {
      const other = { stolen: () => held.delete(name) };
      held.set(name, other);
      return {
        isHeld: () => held.get(name) === other,
      };
    },
    holds: (name: string) => held.has(name),
  };
}
