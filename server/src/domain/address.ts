/**
 * The network a client is counted under. Only a hosted server asks: behind Vercel, the header named
 * here is set by Vercel itself, while anything a client sends can say whatever it likes.
 */
import { isIP } from 'node:net';

export const CLIENT_ADDRESS_HEADER = 'x-vercel-forwarded-for';

/** Whether a host name, as `URL` spells it, can only mean the machine that uses it. */
export const isLoopback = (hostname: string): boolean =>
  /^(?:(?:.*\.)?localhost\.?|127(?:\.\d+){3}|0\.0\.0\.0|\[::1?\])$/.test(hostname);

/** The eight 16-bit groups of a valid IPv6 address. */
function groupsOf(address: string): number[] {
  const parse = (part: string): number[] =>
    part === ''
      ? []
      : part.split(':').flatMap((group) => {
          if (!group.includes('.')) return [parseInt(group, 16)];
          const [a, b, c, d] = group.split('.').map(Number) as [number, number, number, number];
          return [(a << 8) | b, (c << 8) | d];
        });
  const [head, tail] = address.split('::') as [string, string?];
  const left = parse(head);
  if (tail === undefined) return left;
  const right = parse(tail);
  return [...left, ...Array<number>(8 - left.length - right.length).fill(0), ...right];
}

/**
 * An IPv4 address as it is, an IPv6 one as its /64, which is what one subscriber usually holds; null
 * when there is no address to go by. Of a list, the last entry counts: a proxy adds at the end.
 */
export function networkOf(header: string | string[] | undefined): string | null {
  const address = [header].flat().join(',').split(',').at(-1)!.trim().split('%')[0]!;
  const version = isIP(address);
  if (version !== 6) return version === 4 ? address : null;
  const groups = groupsOf(address);
  // ::ffff:a.b.c.d is an IPv4 client.
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    return [groups[6]! >> 8, groups[6]! & 255, groups[7]! >> 8, groups[7]! & 255].join('.');
  }
  return `${groups.slice(0, 4).map((group) => group.toString(16)).join(':')}::/64`;
}
