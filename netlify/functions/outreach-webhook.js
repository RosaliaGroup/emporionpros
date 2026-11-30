// Receives VAPI end-of-call reports for the "Emporion Pros — Business Outreach" assistant
// and saves the outcome on the matching outreach_prospects row (matched by phone).
// Auth: the report body is NOT trusted. We re-fetch the call from the VAPI API by its id
// (using VAPI_API_KEY) and only accept calls made by the outreach assistant; all saved
// data (phone, transcript, ended reason) comes from that verified API response.
const SB_URL = process.env.SUPABASE_URL;
const SB_KEY = process.env.SUPABASE_SERVICE_KEY;
const OUTREACH_ASSISTANT_ID = 'f9707c25-f508-4836-ba56-adb7ff1dcd04';

// Outcome rules (voicemail / phone menu / early hang-up / conversation) live
// in lib/callOutcome so the reclassify job in outreach-maintenance uses the same ones.
const { classifyCall } = require('./lib/callOutcome');

const json = (code, obj) => ({ statusCode: code, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });

exports.handler = async function (event) {
  if (event.httpMethod !== 'POST') return json(405, { error: 'POST only' });
  let body = {};
  try { body = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'bad json' }); }
  const msg = body.message || {};
  if (msg.type !== 'end-of-call-report') return json(200, { ok: true, ignored: true });

  const callId = String((msg.call && msg.call.id) || '');
  if (!/^[0-9a-f-]{36}$/i.test(callId)) return json(400, { error: 'no call id' });

  // Verify with VAPI
  const vr = await fetch('https://api.vapi.ai/call/' + callId, { headers: { Authorization: 'Bearer ' + process.env.VAPI_API_KEY } });
  if (!vr.ok) return json(401, { error: 'call not verified' });
  const call = await vr.json();
  if (call.assistantId !== OUTREACH_ASSISTANT_ID) return json(401, { error: 'not an outreach call' });

  const phone = (call.customer && call.customer.number) || '';
  if (!phone) return json(200, { ok: true, note: 'no phone' });

  const transcript = String((call.artifact && call.artifact.transcript) || call.transcript || (msg.artifact && msg.artifact.transcript) || '');
  let summary = String((call.analysis && call.analysis.summary) || '');
  let callData = (call.analysis && call.analysis.structuredData) || null;
  if (!summary || !callData) {
    // The summary / extracted call data can land a moment after the report; look once more.
    await new Promise((ok) => setTimeout(ok, 4000));
    try {
      const again = await (await fetch('https://api.vapi.ai/call/' + callId, { headers: { Authorization: 'Bearer ' + process.env.VAPI_API_KEY } })).json();
      summary = summary || String((again.analysis && again.analysis.summary) || '');
      callData = callData || (again.analysis && again.analysis.structuredData) || null;
    } catch (e) { /* none */ }
  }
  const ended = String(call.endedReason || msg.endedReason || '');

  // The dialer has already counted this call in call_attempts.
  let attempts = 1;
  try {
    const cur = await (await fetch(SB_URL + '/rest/v1/outreach_prospects?select=call_attempts&phone=eq.' + encodeURIComponent(phone) + '&limit=1',
      { headers: { apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY } })).json();
    if (Array.isArray(cur) && cur[0]) attempts = cur[0].call_attempts || 1;
  } catch (e) { /* default 1 */ }
  const { status } = classifyCall({ transcript, endedReason: ended, callAttempts: attempts, summary });

  const update = {
    status,
    vapi_call_id: callId,
    last_called_at: new Date().toISOString(),
    call_summary: ((summary ? 'SUMMARY: ' + summary + '\n\n' : '') + 'ENDED: ' + ended + '\n\n' + transcript).slice(0, 20000),
    updated_at: new Date().toISOString()
  };

  const res = await fetch(SB_URL + '/rest/v1/outreach_prospects?phone=eq.' + encodeURIComponent(phone), {
    method: 'PATCH',
    headers: { apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify(update)
  });

  // What the business told Aria: profile details, job openings, and the listing-summary email.
  if (res.ok && callData && status !== 'do_not_call') {
    try { await applyCallData(phone, callId, callData); } catch (e) { console.warn('[outreach-webhook] call data not applied:', e.message); }
  }

  // Show the outcome in the Business CRM (Abrevo) right away. Best-effort: the
  // hourly business-crm-sync picks it up if this fails.
  if (res.ok) {
    try {
      const crm = require('./lib/businessCrm');
      const rows = await crm.readProspects('phone=eq.' + encodeURIComponent(phone));
      if (rows.length) await crm.push(rows);
    } catch (e) { console.warn('[outreach-webhook] business CRM push failed:', e.message); }
  }
  return json(200, { ok: res.ok, status });
};

// Saves what the business said on the call onto its directory profile, posts any job openings,
// and queues the listing-summary email (sent by outreach-mail from the Emporion mailbox).
async function applyCallData(phone, callId, d) {
  const H = { apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY, 'Content-Type': 'application/json' };
  const sb = async (p, o = {}) => { const r = await fetch(SB_URL + '/rest/v1/' + p, { ...o, headers: { ...H, ...(o.headers || {}) } }); const t = await r.text(); try { return t ? JSON.parse(t) : null; } catch (e) { return null; } };
  if (!d || d.spoke_with_person === false || d.wants_listing === false) return;
  const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
  const pr = (await sb('outreach_prospects?select=id,vendor_id,business_name&phone=eq.' + encodeURIComponent(phone) + '&limit=1')) || [];
  const p = pr[0]; if (!p || !p.vendor_id) return;
  const vr = (await sb('vendors?select=id,business_name,description,service_area,email,status&id=eq.' + Number(p.vendor_id))) || [];
  const v = vr[0]; if (!v || v.status !== 'active') return;
  const mail = require('./lib/outreachMail');

  const patch = {};
  const services = clean(d.services, 400), area = clean(d.service_area, 200), email = clean(d.email, 160).toLowerCase();
  if (services && (!v.description || /^[A-Za-z ]+ services$/.test(v.description))) patch.description = services.charAt(0).toUpperCase() + services.slice(1);
  if (area && !v.service_area) patch.service_area = area;
  if (email && mail.validEmail(email) && !v.email) patch.email = email;
  if (Object.keys(patch).length) await sb('vendors?id=eq.' + v.id, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(patch) });

  const jobs = (d.hiring && Array.isArray(d.jobs) ? d.jobs : []).map((j) => ({
    vendor_id: v.id, title: clean(j && j.title, 120), job_type: clean(j && j.job_type, 40) || null, pay: clean(j && j.pay, 80) || null,
    location: clean(j && j.location, 120) || null, description: clean(j && j.description, 800) || null, how_to_apply: clean(j && j.how_to_apply, 200) || null,
    source: 'call', source_ref: callId })).filter((j) => j.title).slice(0, 5);
  if (jobs.length) {
    const have = (await sb('vendor_jobs?select=id&source_ref=eq.' + encodeURIComponent(callId))) || [];
    if (!have.length) await sb('vendor_jobs', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(jobs) });
  }

  if (email && mail.validEmail(email)) {
    const { subject, text, html } = mail.buildSummary({ vendor: v, contactName: clean(d.contact_name, 80), jobs });
    await sb('outreach_emails?on_conflict=call_id', { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: JSON.stringify({ prospect_id: p.id, vendor_id: v.id, to_email: email, subject, body: JSON.stringify({ text, html }), status: 'queued', call_id: callId }) });
  }
}

exports.applyCallData = applyCallData;
