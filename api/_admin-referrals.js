// Round 84 Phase 3 — admin «Referral» panel (PLAN_round84_referrals.md).
// Actions on /api/admin-host-health (admin check, rate limit and admin log there):
//   referrals_list                    → every referral with referrer, contact,
//                                       status, qualifying check-in date, months
//   referrals_reject { id, reason }   → rejected with a reason; banked rewards voided
//                                       and unsent e-mails cancelled (Round 88)
//   referrals_retry { id }            → Round 88 (WBNB-Y010): «Riprova» on one
//                                       e-mail that failed or had no address
// The list carries each referral's two e-mails (alert to Daniele, e-mail to the
// referrer): status, tries, last error code — never an address or a body.
// Both first run public.referral_sync() so the list shows invitations sent
// and accounts registered since the last look. Service role only.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const inList = ids => `(${[...new Set(ids)].filter(id => UUID.test(String(id))).map(encodeURIComponent).join(',')})`;

export async function handleReferralsAction(action, body = {}, { actor = 'admin', deps } = {}) {
  if (action === 'referrals_list') {
    try { await deps.rpc('referral_sync', {}); } catch (_) { /* the list still shows the stored state */ }
    const refs = await deps.getAll('referrals?select=*&order=created_at.desc');
    const ids = refs.map(r => r.id);
    const contactIds = refs.map(r => r.contact_id).filter(Boolean);
    const userIds = refs.flatMap(r => [r.referrer_user_id, r.referred_user_id]).filter(Boolean);
    const checkinIds = refs.map(r => r.qualifying_checkin_id).filter(Boolean);
    const [contacts, accounts, rewards, checkins, notes] = await Promise.all([
      contactIds.length ? deps.getAll(`host_contacts?id=in.${inList(contactIds)}&select=id,full_name,email,phone,lead_stage`) : [],
      userIds.length ? deps.getAll(`host_contacts?user_id=in.${inList(userIds)}&select=id,user_id,full_name,email`) : [],
      ids.length ? deps.getAll(`referral_rewards?referral_id=in.${inList(ids)}&select=referral_id,user_id,role,months,status,applied_at`) : [],
      checkinIds.length ? deps.getAll(`checkins?id=in.${inList(checkinIds)}&select=id,filed_at,property_id`) : [],
      ids.length ? deps.getAll(`referral_notifications?referral_id=in.${inList(ids)}&select=id,referral_id,kind,status,attempts,next_attempt_at,last_error,sent_at&order=kind.asc`) : [],
    ]);
    const contactBy = new Map(contacts.map(c => [c.id, c]));
    const accountBy = new Map(accounts.map(c => [c.user_id, c]));
    const checkinBy = new Map(checkins.map(c => [c.id, c]));
    const person = uid => { const c = uid && accountBy.get(uid); return uid ? { user_id: uid, contact_id: c ? c.id : null, label: c ? (c.full_name || c.email || uid.slice(0, 8)) : uid.slice(0, 8) } : null; };
    const rows = refs.map(r => {
      const mine = rewards.filter(w => w.referral_id === r.id);
      const reward = role => { const w = mine.find(x => x.role === role); return w ? { months: w.months, status: w.status, applied_at: w.applied_at } : null; };
      const ck = r.qualifying_checkin_id ? checkinBy.get(r.qualifying_checkin_id) : null;
      return {
        id: r.id, status: r.status, first_name: r.first_name, created_at: r.created_at, updated_at: r.updated_at,
        contact: r.contact_id ? (contactBy.get(r.contact_id) || { id: r.contact_id }) : null,
        referrer: person(r.referrer_user_id), referred: person(r.referred_user_id),
        qualified_at: r.qualified_at, qualifying_filed_at: ck ? ck.filed_at : null,
        rejected_reason: r.rejected_reason, rejected_at: r.rejected_at,
        rewards: { referrer: reward('referrer'), referred: reward('referred') },
        notifications: notes.filter(n => n.referral_id === r.id).map(({ referral_id, ...n }) => n),
      };
    });
    const months = st => rewards.filter(w => w.status === st).reduce((a, w) => a + (w.months || 0), 0);
    const attention = notes.filter(n => n.status === 'failed' || n.status === 'no_address').length;
    return { status: 200, body: { referrals: rows, totals: { referrals: rows.length, qualified: rows.filter(r => r.status === 'qualified').length, months_banked: months('banked'), months_applied: months('applied'), emails_attention: attention } }, audit: { rows: rows.length } };
  }
  if (action === 'referrals_reject') {
    if (!UUID.test(String(body.id || ''))) return { status: 400, body: { error: 'Segnalazione non valida.' } };
    const reason = String(body.reason == null ? '' : body.reason).trim();
    if (reason.length < 3 || reason.length > 500) return { status: 400, body: { error: 'Scrivi il motivo (da 3 a 500 caratteri).' } };
    let out;
    try { out = await deps.rpc('referral_reject', { p_referral: body.id, p_reason: reason, p_actor: actor }); }
    catch (e) { if (/not found/i.test(String(e && e.message))) return { status: 404, body: { error: 'Segnalazione non trovata.' } }; throw e; }
    return { status: 200, body: out, audit: { target: body.id, voided: out && out.voided, applied_kept: out && out.applied_kept } };
  }
  if (action === 'referrals_retry') {
    if (!UUID.test(String(body.id || ''))) return { status: 400, body: { error: 'E-mail non valida.' } };
    let out;
    try { out = await deps.rpc('referral_notification_retry', { p_id: body.id, p_actor: actor }); }
    catch (e) { if (/not found/i.test(String(e && e.message))) return { status: 404, body: { error: 'E-mail non trovata.' } }; throw e; }
    if (!out || out.ok !== true) return { status: 409, body: { error: 'Questa e-mail non si può ritentare.', status: out && out.status }, audit: { target: body.id } };
    return { status: 200, body: out, audit: { target: body.id, previous_status: out.previous_status } };
  }
  return { status: 400, body: { error: 'Azione non valida.' } };
}
