/**
 * The account emails. Nothing a user typed goes into them, the name included: anyone can sign up with
 * somebody else's address, and whatever they typed would then be delivered to it from this site.
 */
import { escapeHtml } from './seo.js';

export interface MailContent {
  subject: string;
  text: string;
  html: string;
}

/** Paragraphs with one link between them, as plain text and as simple HTML. */
function compose(subject: string, before: string[], link: string, after: string[]): MailContent {
  const paragraph = (text: string) => `<p>${escapeHtml(text)}</p>`;
  const anchor = `<p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>`;
  return {
    subject,
    text: `${[...before, link, ...after].join('\n\n')}\n`,
    html: ['<!doctype html>', ...before.map(paragraph), anchor, ...after.map(paragraph), ''].join('\n'),
  };
}

export const resetMail = (link: string): MailContent =>
  compose(
    'Set a new ChampionCert password',
    ['Someone asked for a new password for the ChampionCert account with this email address.', 'To set one, open this link:'],
    link,
    ['The link works once, for 1 hour. If you did not ask for it, ignore this message: nothing has changed.'],
  );

export const verifyMail = (link: string): MailContent =>
  compose(
    'Confirm your ChampionCert email address',
    ['A ChampionCert account uses this email address.', 'To confirm that it is yours, open this link and press the button:'],
    link,
    ['The link works once, for 24 hours. If you did not create the account, ignore this message and do not confirm.'],
  );

export interface DueExam {
  examCode: string;
  done: number;
  goal: number;
}

/** Exam codes come from the catalog; nothing here was typed by a user. */
export function reminderMail(due: DueExam[], study: string, unsubscribe: string): MailContent {
  const { text, html } = compose(
    'Your ChampionCert study plan for today',
    ['Today is a day of your study plan.', ...due.map((d) => `${d.examCode}: ${d.done} of ${d.goal} questions so far.`), 'Study now:'],
    study,
    ['To stop these reminders, open this link and press the button:'],
  );
  return {
    subject: 'Your ChampionCert study plan for today',
    text: `${text}\n${unsubscribe}\n`,
    html: `${html}<p><a href="${escapeHtml(unsubscribe)}">Stop these reminders</a></p>\n`,
  };
}

/** `unlinkedGoogle`: the change also removed Google sign-in from the account. */
export const passwordChangedMail = (link: string, unlinkedGoogle = false): MailContent =>
  compose(
    'Your ChampionCert password was changed',
    [
      'The password of your ChampionCert account has just been changed.',
      ...(unlinkedGoogle
        ? ['Google sign-in was also removed from the account. To use it again, sign in with Google and then enter your password.']
        : []),
      'If you did this, there is nothing else to do. If you did not, set a new password here:',
    ],
    link,
    [],
  );

const TEST_TEXT = 'Account emails are set up: this message was sent with your settings.';

/** What `npm run check:mail` sends. */
export const testMail: MailContent = { subject: 'ChampionCert test message', text: `${TEST_TEXT}\n`, html: `<p>${TEST_TEXT}</p>` };
