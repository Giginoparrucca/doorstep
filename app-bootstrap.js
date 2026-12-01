// Loaded before every app initializes Supabase. Never fall back to defaults.
window.getWelcomeBnbConfig = function () {
  const c = window.WELCOME_BNB_CONFIG;
  if (!c || c.mode !== 'production' || !c.publicKey ||
      !/^[a-z0-9]{20}$/.test(c.projectRef) ||
      c.supabaseUrl !== `https://${c.projectRef}.supabase.co`) {
    throw new Error('Application environment configuration is missing or invalid');
  }
  const current = location.origin;
  const local = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(current);
  if (!Array.isArray(c.allowedOrigins) || (!c.allowedOrigins.includes(current) && !local)) {
    throw new Error('Application configuration belongs to a different deployment');
  }
  return c;
};
