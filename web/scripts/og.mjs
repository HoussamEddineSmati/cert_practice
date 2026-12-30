/**
 * Draws public/og.png, the 1200 x 630 picture shown when a link to the site is shared, with the
 * installed Chrome or Edge. Run it after changing the headline or the look: node scripts/og.mjs
 */
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const file = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const inter = readFileSync(file('node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2'));
const out = file('public/og.png');

// The colours of the landing page's dark theme (src/styles/tokens.css).
const html = `<!doctype html>
<meta charset="utf-8">
<style>
  @font-face { font-family: Inter; font-weight: 100 900; src: url(data:font/woff2;base64,${inter.toString('base64')}) format('woff2'); }
  * { box-sizing: border-box; margin: 0; }
  body {
    position: relative; width: 1200px; height: 630px; overflow: hidden; color: #f2e9e4; font-family: Inter; background: #22223b;
  }
  body::before {
    content: ''; position: absolute; inset: 0;
    /* One small glow: smooth gradients are dithered, and dither is what makes a PNG large. */
    background: radial-gradient(420px 330px at 80% 50%, rgba(201,173,167,.2), transparent 70%);
  }
  .brand { position: absolute; top: 56px; left: 72px; display: flex; align-items: center; gap: 14px; font-size: 38px; font-weight: 700; letter-spacing: -.015em; }
  .brand span { color: #e3cac5; }
  h1 { position: absolute; top: 176px; left: 72px; width: 720px; font-size: 60px; line-height: 1.18; letter-spacing: -.025em; font-weight: 700; }
  p { position: absolute; left: 72px; width: 640px; }
  .lede { top: 436px; color: #dcd1d4; font-size: 25px; line-height: 1.45; }
  .note { bottom: 26px; color: #b9abb7; font-size: 18px; }
  .card {
    position: absolute; top: 150px; left: 816px; width: 312px; padding: 28px; border-radius: 22px;
    background: rgba(242,233,228,.085); border: 1px solid rgba(242,233,228,.24); box-shadow: 0 18px 42px rgba(8,8,20,.42);
  }
  .bands { display: flex; gap: 4px; height: 20px; margin-bottom: 26px; }
  .bands i:nth-child(1) { flex: 5; background: #f2e9e4; }
  .bands i:nth-child(2) { flex: 4; background: #9a8c98; }
  .bands i:nth-child(3) { flex: 4; background: #c9ada7; }
  .bands i:nth-child(4) { flex: 3; background: #6d719a; }
  .option { display: flex; align-items: center; gap: 14px; height: 54px; margin-top: 12px; padding: 0 16px; border-radius: 12px; border: 1px solid rgba(242,233,228,.18); background: rgba(242,233,228,.07); }
  .option b { width: 18px; height: 18px; border-radius: 50%; border: 2px solid #b9abb7; }
  .option i { height: 9px; border-radius: 9px; background: rgba(242,233,228,.28); }
  .picked { border-color: #d5b9b3; background: rgba(201,173,167,.24); }
  .picked b { border: 5px solid #d5b9b3; }
</style>
<div class="brand">
  <svg width="56" height="45" viewBox="0 0 40 32">
    <path fill="#c9ada7" d="M9 15.5v7.8C9 26.5 13.9 29 20 29s11-2.5 11-5.7v-7.8l-9.4 4.3a3.8 3.8 0 01-3.2 0z"/>
    <path fill="#c9ada7" d="M19.1 3.2a2.2 2.2 0 011.8 0l16.6 7.2c.9.4.9 1.6 0 2L20.9 19.6a2.2 2.2 0 01-1.8 0L2.5 12.4c-.9-.4-.9-1.6 0-2z"/>
    <path stroke="#e8d6d1" stroke-width="1.8" stroke-linecap="round" fill="none" d="M20 11.4l13.5 3.4v9"/>
    <path fill="#e8d6d1" d="M31.8 22.5h3.4l1 6.5h-5.4z"/>
  </svg>
  <div>Champion<span>Cert</span></div>
</div>
<h1>Practice Smarter.<br>Pass Your Certification<br>on Day One.</h1>
<p class="lede">Built for Microsoft Azure certifications, with explanations and official references.</p>
<p class="note">Independent, not affiliated with Microsoft.</p>
<div class="card">
  <div class="bands"><i></i><i></i><i></i><i></i></div>
  <div class="option"><b></b><i style="width:170px"></i></div>
  <div class="option picked"><b></b><i style="width:200px"></i></div>
  <div class="option"><b></b><i style="width:140px"></i></div>
  <div class="option"><b></b><i style="width:185px"></i></div>
</div>`;

const channels = process.env.E2E_CHANNEL ? [process.env.E2E_CHANNEL] : ['chrome', 'msedge'];
let browser;
for (const channel of channels) {
  browser = await chromium.launch({ channel }).catch(() => undefined);
  if (browser) break;
}
if (!browser) throw new Error(`No installed browser could be started (tried ${channels.join(', ')}).`);
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await page.setContent(html);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: out });
  console.log(`${out}: ${Math.round(statSync(out).size / 1024)} kB`);
} finally {
  await browser.close();
}
