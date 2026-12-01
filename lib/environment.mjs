// Round 50: one public configuration contract for build and server (production only since the demo was retired, 1 Dec 2026).
export const PRODUCTION_REF = 'jcjwaqqabgwqhhzhfbts';
export const PRODUCTION_ORIGIN = 'https://app.welcomebnb.it';
export const LEGACY_ORIGIN = 'https://welcomebnb.vercel.app';
export const PRODUCTION_PUBLIC_KEY = 'sb_publishable_zXfjwCSgVc5qUHfo-w47IA_RBcO_o98';
function origin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.origin !== value || url.username || url.password) throw new Error('Invalid HTTPS origin');
  return url.origin;
}
function keyMatches(key, ref, role, modernPrefix) {
  if (key?.startsWith(modernPrefix) && key.length > 30) return true;
  try {
    const p = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString());
    return p.ref === ref && p.role === role;
  } catch { return false; }
}
export function readEnvironment(env = process.env) {
  // The demo environment was retired on 1 Dec 2026: production is the only mode.
  const mode = env.APP_ENV || 'production';
  if (mode !== 'production') throw new Error('APP_ENV must be production');
  const ref = PRODUCTION_REF;
  const supabaseUrl = env.SUPABASE_URL || `https://${PRODUCTION_REF}.supabase.co`;
  const publicKey = env.SUPABASE_ANON_KEY || PRODUCTION_PUBLIC_KEY;
  // Production links have one canonical origin, even when an old deployment
  // still carries APP_BASE_URL=welcomebnb.vercel.app.
  const appOrigin = PRODUCTION_ORIGIN;
  if (supabaseUrl !== `https://${ref}.supabase.co`) throw new Error('Supabase URL does not match environment project');
  if (!keyMatches(publicKey, ref, 'anon', 'sb_publishable_')) throw new Error('Public key does not match environment project/role');
  origin(appOrigin);
  const hostConsoleUrl = env.HOST_CONSOLE_URL || `${appOrigin}/host-console.html`;
  const consoleOrigin = new URL(hostConsoleUrl).origin;
  if (![appOrigin, PRODUCTION_ORIGIN, LEGACY_ORIGIN].includes(consoleOrigin)) throw new Error('Host console URL crosses environments');
  const allowedOrigins = new Set([appOrigin, PRODUCTION_ORIGIN, LEGACY_ORIGIN]);
  for (const value of [env.VERCEL_PROJECT_PRODUCTION_URL, env.VERCEL_BRANCH_URL, env.VERCEL_URL]) {
    if (!value) continue;
    allowedOrigins.add(origin(value.startsWith('https://') ? value : `https://${value}`));
  }
  // Round 51 Phase 3 — contact-widget channels. Each is optional; a
  // channel without a value is hidden in the UI. Email falls back to
  // `info@welcomebnb.it`.
  // WelcomeBnB support WhatsApp (Daniele, 4 Nov 2026). Production default;
  // SUPPORT_WHATSAPP_E164 overrides it.
  const supportWhatsapp = _supportWhatsapp(env.SUPPORT_WHATSAPP_E164 || PRODUCTION_SUPPORT_WHATSAPP);
  const supportEmail = _supportEmail(env.SUPPORT_EMAIL || 'info@welcomebnb.it');
  const supportCalendly = _supportCalendly(env.SUPPORT_CALENDLY_URL);
  return Object.freeze({ mode, projectRef: ref, supabaseUrl, publicKey, appOrigin,
    entryReleaseUiEnabled: env.ENTRY_RELEASE_UI_ENABLED == null || env.ENTRY_RELEASE_UI_ENABLED === 'true',
    hostConsoleUrl, allowedOrigins: Object.freeze([...allowedOrigins]),
    support: Object.freeze({ whatsapp: supportWhatsapp, email: supportEmail, calendly: supportCalendly }) });
}
// E.164 phone (+ then 7-15 digits). Returns null for anything invalid.
const PRODUCTION_SUPPORT_WHATSAPP = '+393509398782';
function _supportWhatsapp(raw) {
  if (!raw) return null;
  const s = String(raw).replace(/\s+/g, '');
  return /^\+[0-9]{7,15}$/.test(s) ? s : null;
}
function _supportEmail(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s) ? s.toLowerCase() : null;
}
function _supportCalendly(raw) {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return null;
    if (!/(^|\.)calendly\.com$/i.test(u.hostname)) return null;
    return u.toString();
  } catch { return null; }
}
// Explicit allowlist: server secrets can never enter the generated browser file.
export function publicConfiguration(config) {
  return { mode: config.mode, projectRef: config.projectRef, supabaseUrl: config.supabaseUrl,
    publicKey: config.publicKey, appOrigin: config.appOrigin, allowedOrigins: config.allowedOrigins,
    support: config.support, entryReleaseUiEnabled: config.entryReleaseUiEnabled };
}
