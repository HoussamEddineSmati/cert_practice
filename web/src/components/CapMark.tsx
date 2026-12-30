/** The graduation cap of the wordmark. Decorative: the name beside it is the text. */
export function CapMark() {
  return (
    <svg className="cap-mark" viewBox="0 0 40 32" aria-hidden="true" focusable="false">
      <path fill="var(--cap)" d="M9 15.5v7.8C9 26.5 13.9 29 20 29s11-2.500 11-5.700v-7.8l-9.4 4.300a3.800 3.800 0 01-3.200 0z" />
      <path fill="var(--cap)" d="M19.1 3.200a2.200 2.200 0 011.800 0l16.6 7.200c.9.400.9 1.600 0 2L20.9 19.600a2.200 2.200 0 01-1.800 0L2.500 12.400c-.9-.4-.9-1.600 0-2z" />
      <path stroke="var(--cap-tassel)" strokeWidth="1.800" strokeLinecap="round" fill="none" d="M20 11.400l13.500 3.400v9" />
      <path fill="var(--cap-tassel)" d="M31.800 22.500h3.400l1 6.5h-5.400z" />
    </svg>
  );
}
