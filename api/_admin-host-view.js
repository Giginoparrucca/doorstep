// Round 89 Phase 3 — «Vista come host» shows exactly what the host sees.
// Action `host_view_state` on /api/admin-host-health (admin check and admin log
// there). For one property it returns the OWNER's state that the console
// otherwise reads with the host's own session (and therefore cannot read in the
// admin view):
//   access        host_access_state(owner): subscription / billing banner
//   referral      the same shape as referral_my_summary(), built read-only from
//                 the tables (no code is created when the host has none yet)
//   established   setup completed once on any own property, or a real guest of
//                 theirs sent to the police (Round 89 referral-banner rule)
//   notifications settings + devices (label and dates only: never the push
//                 endpoint or its keys)
//   account       the login e-mail and a pending change
//   onboarding    the host_onboarding row for this property (+ in_use)
// Read-only: nothing here writes. Service role only (callers: the admin endpoint).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const enc = encodeURIComponent;
const NOTIF_FIELDS = 'notify_scope,push_enabled,telegram_chat_id,telegram_enabled,email_mode,notify_email,throttle_minutes,updated_at';
const ONBOARDING_FIELDS = 'first_seen_at,completed_at,test_checkin_done_at,skips,checklist_dismissed_at,updated_at';

// deps: { get(path) → rows, rpc(name, args) → json, authUser(id) → { email, new_email } | null }
export async function buildHostViewState(body = {}, deps) {
  const propertyId = String(body.property_id || '');
  if (!UUID.test(propertyId)) return { status: 400, body: { error: 'Struttura non valida.' } };
  const prop = (await deps.get(`properties?id=eq.${enc(propertyId)}&select=id,owner_id,deleted_at&limit=1`))[0];
  if (!prop || !UUID.test(String(prop.owner_id || ''))) return { status: 404, body: { error: 'Struttura non trovata.' } };
  const owner = prop.owner_id;

  const [access, code, referrals, rewards, ownProps, settings, devices, onboardingRows, account] = await Promise.all([
    deps.rpc('host_access_state', { p_user: owner }).catch(() => null),
    deps.get(`referral_codes?user_id=eq.${enc(owner)}&select=code,disabled_at,banner_dismissed_at,banner_last_shown_at&limit=1`).then(r => r[0] || null),
    deps.get(`referrals?referrer_user_id=eq.${enc(owner)}&select=first_name,status,created_at,qualified_at&order=created_at.desc`),
    deps.get(`referral_rewards?user_id=eq.${enc(owner)}&select=months,status`),
    deps.get(`properties?owner_id=eq.${enc(owner)}&deleted_at=is.null&select=id`),
    deps.get(`host_notification_settings?host_id=eq.${enc(owner)}&select=${NOTIF_FIELDS}&limit=1`).then(r => r[0] || null),
    deps.get(`push_subscriptions?host_id=eq.${enc(owner)}&select=id,device_label,last_success_at,created_at&order=created_at.desc`),
    deps.get(`host_onboarding?user_id=eq.${enc(owner)}&select=property_id,${ONBOARDING_FIELDS}`),
    deps.authUser(owner).catch(() => null),
  ]);

  const ids = ownProps.map(p => p.id).filter(id => UUID.test(String(id)));
  const inList = `(${ids.map(enc).join(',')})`;
  const filedHere = (await deps.get(`checkins?property_id=eq.${enc(propertyId)}&is_test=eq.false&deleted_at=is.null&alloggiati_status=eq.filed&select=id&limit=1`)).length > 0;
  const filedAny = filedHere || (ids.length ? (await deps.get(`checkins?property_id=in.${inList}&is_test=eq.false&deleted_at=is.null&alloggiati_status=eq.filed&select=id&limit=1`)).length > 0 : false);
  const onboarding = onboardingRows.find(r => r.property_id === propertyId) || null;
  let autofiledSince = false;
  if (code && code.banner_dismissed_at && ids.length) {
    autofiledSince = (await deps.get(`checkins?property_id=in.${inList}&is_test=eq.false&deleted_at=is.null&filing_method=eq.portal_autofile&filed_at=gt.${enc(code.banner_dismissed_at)}&select=id&limit=1`)).length > 0;
  }
  const months = st => rewards.filter(w => w.status === st).reduce((a, w) => a + (Number(w.months) || 0), 0);
  const referral = {
    code: code ? code.code : null,
    disabled: !!(code && code.disabled_at),
    referrals: referrals.map(r => ({ first_name: r.first_name, status: r.status, requested_at: r.created_at, qualified_at: r.qualified_at })),
    months_banked: months('banked'),
    months_applied: months('applied'),
    banner: { dismissed_at: code ? code.banner_dismissed_at : null, last_shown_at: code ? code.banner_last_shown_at : null, autofiled_since_dismissal: !!(code && code.banner_dismissed_at && autofiledSince) },
  };
  return {
    status: 200,
    body: {
      property_id: propertyId, owner_id: owner,
      access: access || null,
      referral,
      established: onboardingRows.some(r => r.completed_at) || filedAny,
      notifications: { settings, devices },
      account: account ? { email: account.email || null, new_email: account.new_email || null } : null,
      onboarding: onboarding ? Object.fromEntries(Object.entries(onboarding).filter(([k]) => k !== 'property_id')) : null,
      in_use: !!(onboarding && onboarding.completed_at) || filedHere,
    },
    audit: { property: propertyId },
  };
}
