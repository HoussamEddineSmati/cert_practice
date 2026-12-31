/** The QR code drawn for two-step sign-in. */
import { createHash } from 'node:crypto';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { QrCode } from '../components/QrCode.tsx';
import { qrModules, reedSolomon } from '../lib/qr.ts';

const URL_TEXT =
  'otpauth://totp/ChampionCert:ada%40example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=ChampionCert&algorithm=SHA1&digits=6&period=30';

const picture = (rows: boolean[][]) => rows.map((row) => row.map((dark) => (dark ? '#' : '.')).join(''));

/** Seven by seven: a ring, a gap and a solid middle. */
const FINDER = ['#######', '#.....#', '#.###.#', '#.###.#', '#.###.#', '#.....#', '#######'];

describe('QR code', () => {
  it('computes the correction codewords of a published example', () => {
    // "HELLO WORLD" at version 1-M, from the worked example at thonky.com.
    const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
    expect(reedSolomon(data, 10)).toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  });

  it('takes the smallest version that holds the text, at level M', () => {
    expect(qrModules('a'.repeat(14))).toHaveLength(21);
    expect(qrModules('a'.repeat(15))).toHaveLength(25);
    expect(qrModules('a'.repeat(2331))).toHaveLength(177);
    expect(() => qrModules('a'.repeat(2332))).toThrow();
  });

  it('has its three finders and timing patterns', () => {
    const rows = picture(qrModules(URL_TEXT));
    const size = rows.length;
    for (const [x, y] of [[0, 0], [size - 7, 0], [0, size - 7]] as const) {
      expect(rows.slice(y, y + 7).map((row) => row.slice(x, x + 7))).toEqual(FINDER);
    }
    for (let i = 8; i < size - 8; i++) {
      expect(rows[6]![i]).toBe(i % 2 === 0 ? '#' : '.');
      expect(rows[i]![6]).toBe(i % 2 === 0 ? '#' : '.');
    }
  });

  it('stays the symbol that an independent reader decoded', () => {
    const digest = createHash('sha256').update(picture(qrModules(URL_TEXT)).join('\n')).digest('hex');
    expect(digest).toMatchInlineSnapshot(`"5b0c9ab26df41fc64eee7a9d8e196fee9ab513959e0ff80cf743b4659da68e51"`);
  });

  it('is drawn with a quiet zone and a name', () => {
    render(<QrCode text="hello" label="A code" />);
    expect(screen.getByRole('img', { name: 'A code' })).toHaveAttribute('viewBox', '0 0 29 29');
  });
});
