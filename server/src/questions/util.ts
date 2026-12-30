import { randomBytes } from 'node:crypto';
import type { Option } from '../../../shared/contract.js';

export const duplicateIds = (options: Option[]): boolean => new Set(options.map((o) => o.id)).size !== options.length;

/** The same items under fresh random ids, so that an id says nothing about the authored order or the key. */
export function relabel(items: readonly Option[]): { items: Option[]; ids: Map<string, string> } {
  const ids = new Map(items.map((item) => [item.id, randomBytes(8).toString('hex')]));
  return { items: items.map(({ id, text }) => ({ id: ids.get(id)!, text })), ids };
}

export const renameKeys = <T>(record: Record<string, T>, ids: ReadonlyMap<string, string>): Record<string, T> =>
  Object.fromEntries(Object.entries(record).map(([id, value]) => [ids.get(id)!, value]));
