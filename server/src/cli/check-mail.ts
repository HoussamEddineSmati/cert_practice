/**
 * Checks the MAIL_* settings (environment or root .env): signs in to the SMTP server and sends one test
 * message to the address given. The password is never printed.
 */
import { loadConfig, loadEnvFile } from '../config.js';
import { emailSchema } from '../domain/account.js';
import { checkMail, explainMailError } from '../services/mail.js';

const args = process.argv.slice(2);
const recipient = emailSchema.safeParse(args[0]);
if (args.length !== 1 || !recipient.success) {
  console.error('Usage: npm run check:mail -- <address to send a test message to>');
  process.exit(2);
}

let password = '';
try {
  loadEnvFile();
  const { mail, mailProblem } = loadConfig();
  if (!mail) throw new Error(mailProblem ?? 'MAIL_USER and MAIL_PASSWORD are not set');
  password = mail.password;
  await checkMail(mail, recipient.data, (line) => console.log(line));
} catch (error) {
  console.error(`FAILED: ${explainMailError(error, password)}`);
  process.exitCode = 1;
}
