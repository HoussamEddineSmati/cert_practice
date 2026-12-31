import { CERT_PREFIX, shortTitle } from '../lib/format.ts';

/** A certification's name, with the words most of them share as a small first line. */
export function CertName({ title }: { title: string }) {
  if (!title.startsWith(CERT_PREFIX)) return title;
  return (
    <>
      <span className="cert-prefix">{CERT_PREFIX}</span>
      {shortTitle(title)}
    </>
  );
}
