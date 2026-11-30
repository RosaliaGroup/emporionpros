// Emporion Pros business-outreach email: the summary sent after a call, and reading replies.
// Sends from an Emporion mailbox set in env OUTREACH_MAIL_USER / OUTREACH_MAIL_APP_PASSWORD
// (a Gmail or Google Workspace account with an app password). Until those are set, emails
// stay queued in outreach_emails and nothing is sent — we never fall back to another
// company's mailbox.
const SB = process.env.SUPABASE_URL, KEY = process.env.SUPABASE_SERVICE_KEY;
const H = { apikey: KEY, Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' };
const SITE = 'https://emporionpros.com';
const sb = async (p, o = {}) => { const r = await fetch(SB + '/rest/v1/' + p, { ...o, headers: { ...H, ...(o.headers || {}) } }); const t = await r.text(); let d = null; try { d = t ? JSON.parse(t) : null; } catch (e) { d = t; } return { ok: r.ok, data: d }; };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mailConfigured = () => !!(process.env.OUTREACH_MAIL_USER && process.env.OUTREACH_MAIL_APP_PASSWORD);
const validEmail = (e) => /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i.test(String(e || '').trim());

function profileUrl(vendorId) { return SITE + '/vendors.html?v=' + Number(vendorId); }
// Every email carries a reference tag so replies can be matched to the right profile.
function refTag(vendorId) { return '[EP-' + Number(vendorId) + ']'; }

function buildSummary({ vendor, contactName, jobs }) {
  const name = vendor.business_name;
  const hello = contactName ? 'Hi ' + String(contactName).split(' ')[0] + ',' : 'Hello,';
  const link = profileUrl(vendor.id);
  const jobLines = (jobs || []).map((j) => '• ' + [j.title, j.job_type, j.pay, j.location].filter(Boolean).join(' — ') + (j.how_to_apply ? ' (apply: ' + j.how_to_apply + ')' : ''));
  const subject = 'Your free Emporion Pros listing — ' + name + ' ' + refTag(vendor.id);
  const text = [
    hello, '',
    'Thanks for speaking with Aria from Emporion Pros today. ' + name + ' is listed in our free directory of local pros for agents, landlords, buyers and renters in North and Central New Jersey.', '',
    'Your profile: ' + link, '',
    jobLines.length ? 'Job posts on your profile:\n' + jobLines.join('\n') + '\n' : '',
    'Want to make your profile stand out? Just reply to this email with:',
    '• Photos of your work, your team or your storefront (attach them — we add them to your profile)',
    '• Anything else customers should know: services, towns you cover, hours, licenses, years in business',
    jobLines.length ? '• Any changes to your job posts, or other openings' : '• Any open positions — we can post your jobs on your profile for free',
    '', 'Someone from Abrevo, our partner, will also give you a quick call to follow up.', '',
    'Thank you,', 'Emporion Pros', '(862) 369-0005 · info@emporionpros.com · emporionpros.com', '',
    "If you'd rather not get emails from us, reply \"unsubscribe\" and we won't email you again."
  ].filter((l) => l !== null).join('\n');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#1f2937;max-width:600px">
<p>${esc(hello)}</p>
<p>Thanks for speaking with Aria from Emporion Pros today. <b>${esc(name)}</b> is listed in our free directory of local pros for agents, landlords, buyers and renters in North and Central New Jersey.</p>
<p><a href="${esc(link)}" style="display:inline-block;background:#b45309;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:bold">View your profile</a></p>
${jobLines.length ? '<p><b>Job posts on your profile:</b><br>' + (jobs || []).map((j) => esc([j.title, j.job_type, j.pay, j.location].filter(Boolean).join(' — ')) + (j.how_to_apply ? ' <span style="color:#6b7280">(apply: ' + esc(j.how_to_apply) + ')</span>' : '')).join('<br>') + '</p>' : ''}
<p><b>Want your profile to stand out?</b> Just reply to this email with:</p>
<ul><li>Photos of your work, your team or your storefront (attach them — we add them to your profile)</li>
<li>Anything else customers should know: services, towns you cover, hours, licenses, years in business</li>
<li>${jobLines.length ? 'Any changes to your job posts, or other openings' : 'Any open positions — we can post your jobs on your profile for free'}</li></ul>
<p>Someone from Abrevo, our partner, will also give you a quick call to follow up.</p>
<p>Thank you,<br>Emporion Pros<br><span style="color:#6b7280">(862) 369-0005 · info@emporionpros.com · <a href="${SITE}">emporionpros.com</a></span></p>
<p style="font-size:12px;color:#9ca3af">If you'd rather not get emails from us, reply "unsubscribe" and we won't email you again.</p></div>`;
  return { subject, text, html };
}

async function sendQueued(limit = 20) {
  if (!mailConfigured()) return { sent: 0, skipped: 'mailbox not configured' };
  const q = (await sb(`outreach_emails?select=id,to_email,subject,body,vendor_id&status=eq.queued&order=created_at.asc&limit=${limit}`)).data || [];
  if (!q.length) return { sent: 0 };
  const nodemailer = require('nodemailer');
  const t = nodemailer.createTransport({ service: 'gmail', auth: { user: process.env.OUTREACH_MAIL_USER, pass: process.env.OUTREACH_MAIL_APP_PASSWORD } });
  let sent = 0;
  for (const m of q) {
    // Never email anyone who has asked not to be contacted.
    const dnc = (await sb(`outreach_prospects?select=id&vendor_id=eq.${Number(m.vendor_id)}&status=in.(do_not_call,dnc,declined,removed)&limit=1`)).data || [];
    const unsub = (await sb(`vendor_email_replies?select=id&from_email=ilike.${encodeURIComponent(m.to_email)}&note=eq.unsubscribe&limit=1`)).data || [];
    if (dnc.length || unsub.length) { await sb(`outreach_emails?id=eq.${m.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'skipped', error: 'opted out' }) }); continue; }
    let body = {}; try { body = JSON.parse(m.body); } catch (e) { body = { text: m.body }; }
    try {
      const info = await t.sendMail({ from: `"Emporion Pros" <${process.env.OUTREACH_MAIL_USER}>`, to: m.to_email, subject: m.subject, text: body.text, html: body.html });
      await sb(`outreach_emails?id=eq.${m.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'sent', sent_at: new Date().toISOString(), message_id: info.messageId || null }) });
      sent++;
    } catch (e) {
      await sb(`outreach_emails?id=eq.${m.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'failed', error: String(e.message || e).slice(0, 300) }) });
    }
  }
  return { sent };
}

// Read new replies: photos go straight onto the profile; the text is saved for review
// (applied to the profile by the Emporion team / scheduled review, never executed).
async function readReplies() {
  if (!mailConfigured()) return { read: 0, skipped: 'mailbox not configured' };
  const { ImapFlow } = require('imapflow');
  const { simpleParser } = require('mailparser');
  const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, logger: false,
    auth: { user: process.env.OUTREACH_MAIL_USER, pass: process.env.OUTREACH_MAIL_APP_PASSWORD } });
  await client.connect();
  let read = 0, photos = 0;
  const lock = await client.getMailboxLock('INBOX');
  try {
    const since = new Date(Date.now() - 7 * 864e5);
    const uids = await client.search({ since, subject: '[EP-' }, { uid: true });
    for (const uid of (uids || []).slice(-50)) {
      const msg = await client.fetchOne(String(uid), { source: true, envelope: true }, { uid: true });
      if (!msg || !msg.source) continue;
      const mail = await simpleParser(msg.source);
      const messageId = mail.messageId || ('uid-' + uid);
      const seen = (await sb(`vendor_email_replies?select=id&message_id=eq.${encodeURIComponent(messageId)}`)).data || [];
      if (seen.length) continue;
      const from = ((mail.from && mail.from.value && mail.from.value[0]) || {}).address || '';
      if (from.toLowerCase() === String(process.env.OUTREACH_MAIL_USER).toLowerCase()) continue; // our own sent copy
      const m = String(mail.subject || '').match(/\[EP-(\d+)\]/);
      const vendorId = m ? Number(m[1]) : null;
      if (!vendorId) continue;
      // The reply must come from the address we emailed for this profile.
      const ours = (await sb(`outreach_emails?select=id&vendor_id=eq.${vendorId}&to_email=ilike.${encodeURIComponent(from)}&limit=1`)).data || [];
      if (!ours.length) {
        await sb('vendor_email_replies', { method: 'POST', body: JSON.stringify({ vendor_id: vendorId, from_email: from, subject: String(mail.subject || '').slice(0, 300), body: String(mail.text || '').slice(0, 8000), message_id: messageId, status: 'new', note: 'sender does not match the address we emailed — check before applying', received_at: mail.date || new Date() }) });
        read++; continue;
      }
      const text = String(mail.text || '').split(/\nOn .{5,120}wrote:\n/)[0].slice(0, 8000); // drop the quoted original
      const unsub = /^\s*(unsubscribe|stop|remove me)\b/i.test(text);
      let added = 0;
      if (!unsub) {
        for (const a of (mail.attachments || []).slice(0, 12)) {
          if (!/^image\/(jpeg|png|webp|gif)$/i.test(a.contentType || '') || !a.content || a.content.length > 8 * 1024 * 1024 || a.content.length < 15000) continue;
          const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }[a.contentType.toLowerCase()];
          const path = `${vendorId}/${Date.now()}-${added}.${ext}`;
          const up = await fetch(`${SB}/storage/v1/object/vendor-photos/${path}`, { method: 'POST', headers: { apikey: KEY, Authorization: 'Bearer ' + KEY, 'Content-Type': a.contentType, 'x-upsert': 'false' }, body: a.content });
          if (!up.ok) continue;
          await sb('vendor_photos', { method: 'POST', body: JSON.stringify({ vendor_id: vendorId, url: `${SB}/storage/v1/object/public/vendor-photos/${path}`, source: 'email', source_ref: messageId }) });
          added++;
        }
      }
      photos += added;
      await sb('vendor_email_replies', { method: 'POST', body: JSON.stringify({ vendor_id: vendorId, from_email: from, subject: String(mail.subject || '').slice(0, 300), body: text, photos_added: added, message_id: messageId, status: unsub ? 'applied' : 'new', note: unsub ? 'unsubscribe' : null, received_at: mail.date || new Date() }) });
      read++;
    }
  } finally { lock.release(); await client.logout().catch(() => {}); }
  return { read, photos };
}

module.exports = { buildSummary, sendQueued, readReplies, mailConfigured, validEmail, profileUrl, refTag };
