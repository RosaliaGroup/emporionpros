// Every 15 minutes: send queued listing-summary emails and read replies (photos -> profile).
// Does nothing until OUTREACH_MAIL_USER / OUTREACH_MAIL_APP_PASSWORD are set.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const mail = require('./lib/outreachMail.js');

export const config = { schedule: '*/15 * * * *' };

export default async () => {
  const out = {};
  try { out.send = await mail.sendQueued(20); } catch (e) { out.sendError = String(e.message || e); }
  try { out.replies = await mail.readReplies(); } catch (e) { out.replyError = String(e.message || e); }
  console.log('outreach-mail', JSON.stringify(out));
  return new Response(JSON.stringify(out), { headers: { 'Content-Type': 'application/json' } });
};
