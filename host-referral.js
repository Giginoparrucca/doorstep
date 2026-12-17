// host-referral.js — Round 84 Phase 5: «Invita un host, 2 mesi gratis a testa»
// (PLAN_round84_referrals.md). Vanilla JS, attaches window.HostReferral.
//
// • Dashboard card (#hostReferralCard, appended to #dashboardContent): personal
//   link, Copia, WhatsApp, each referral (first name + status), months earned.
// • Gift icon in the header of every page (#hostReferralGift) → opens the card.
// • Banner (#hostReferralBanner) with the rules: only for an established host
//   (Round 89: setup completed once on any property, or a real guest sent to
//   the police); never together with the billing banner or the full setup card
//   (a one-line setup reminder does not block it); dismissible; shown again at
//   most once every 30 days and only after a new automatically filed check-in
//   since the dismissal.
// • Admin view («?p=», Round 89): the same card, gift icon and banner with the
//   OWNER's data (admin-only server read, window.loadAdminHostState); Copia,
//   WhatsApp and closing the banner are locked; nothing is written or created.
// Data: rpc referral_my_summary() / referral_banner(action) (own row only).
// Before the launch the wording is «mesi gratuiti accumulati»: never «prova»,
// countdowns or prices. Every value from the server is set with textContent.
(function () {
  'use strict';
  var W = typeof window !== 'undefined' ? window : {};
  var T = {
    it: {
      card_title: 'Invita un host, 2 mesi gratis a testa',
      card_intro: 'Condividi il tuo link con un altro host. Quando inizia a usare WelcomeBnB, guadagnate 2 mesi gratuiti a testa, senza limiti.',
      rule: 'Valido quando il tuo invitato attiva l’invio automatico ad Alloggiati.',
      your_link: 'Il tuo link', copy: 'Copia', copied: 'Copiato ✓', whatsapp: 'WhatsApp',
      wa_text: 'Ciao! Uso WelcomeBnB per il check-in online e l’invio automatico ad Alloggiati. Se ti registri con il mio link abbiamo 2 mesi gratuiti a testa: ',
      none: 'Nessun invito ancora.',
      months_banked: 'mesi gratuiti accumulati', months_applied: 'mesi aggiunti al tuo abbonamento',
      st_requested: 'Richiesta inviata', st_invited: 'Invitato', st_registered: 'Registrato', st_qualified: 'Attivo ✓', st_rejected: 'Non valido',
      gift: 'Invita un host', banner: '🎁 Invita un host: 2 mesi gratuiti a testa per ogni host che inizia a usare WelcomeBnB con il tuo link.',
      banner_open: 'Scopri come', banner_close: 'Chiudi', disabled: 'Il tuo link di invito non è attivo. Scrivici se pensi sia un errore.',
      unavailable: 'Invito non disponibile in questo momento.',
      no_code: 'Questo host non ha ancora un link: si crea la prima volta che apre la console.'
    },
    en: {
      card_title: 'Invite a host, 2 free months each',
      card_intro: 'Share your link with another host. When they start using WelcomeBnB, you both earn 2 free months, with no limit.',
      rule: 'Valid once the host you invited turns on automatic filing to Alloggiati.',
      your_link: 'Your link', copy: 'Copy', copied: 'Copied ✓', whatsapp: 'WhatsApp',
      wa_text: 'Hi! I use WelcomeBnB for online check-in and automatic Alloggiati filing. If you sign up with my link we both get 2 free months: ',
      none: 'No invitations yet.',
      months_banked: 'free months accumulated', months_applied: 'months added to your subscription',
      st_requested: 'Request sent', st_invited: 'Invited', st_registered: 'Registered', st_qualified: 'Active ✓', st_rejected: 'Not valid',
      gift: 'Invite a host', banner: '🎁 Invite a host: 2 free months each for every host who starts using WelcomeBnB with your link.',
      banner_open: 'Find out how', banner_close: 'Close', disabled: 'Your invitation link is not active. Write to us if you think this is a mistake.',
      unavailable: 'Invitations are not available right now.',
      no_code: 'This host has no link yet: it is created the first time they open the console.'
    }
  };
  var DAY = 86400000;
  var summary = null, loading = null, lang = 'it', established = false;
  function t(k) { return (T[lang] || T.it)[k] || T.it[k] || k; }
  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { var v = attrs[k]; if (v === true) e.setAttribute(k, ''); else if (v != null && v !== false) e.setAttribute(k, v); });
    if (text != null) e.textContent = text;
    return e;
  }
  function isAdminView() { try { return !!new URLSearchParams(W.location.search).get('p'); } catch (_) { return false; } }
  function origin() { try { return (W.WELCOME_BNB_CONFIG && W.WELCOME_BNB_CONFIG.appOrigin) || W.location.origin; } catch (_) { return 'https://app.welcomebnb.it'; } }
  function link() { return summary && summary.code ? origin() + '/invito.html?ref=' + encodeURIComponent(summary.code) + (lang === 'en' ? '&lang=en' : '') : ''; }
  function waUrl() { return 'https://wa.me/?text=' + encodeURIComponent(t('wa_text') + link()); }

  function load(force) {
    if (summary && !force) return Promise.resolve(summary);
    if (loading) return loading;
    loading = (async function () {
      if (isAdminView()) {
        var st = null;
        try { st = typeof W.loadAdminHostState === 'function' ? await W.loadAdminHostState() : null; } catch (_) {}
        summary = st && st.referral || null; established = !!(st && st.established);
        loading = null; return summary;
      }
      try {
        var r = await W.sb.rpc('referral_my_summary');
        if (r.error) throw r.error;
        summary = r.data || null;
        // Banner rule (Round 89): an established host — setup completed once on
        // any own property, or a real guest of theirs sent to the police.
        try {
          var sess = await W.sb.auth.getSession();
          var uid = sess && sess.data && sess.data.session && sess.data.session.user && sess.data.session.user.id;
          var ob = uid ? await W.sb.from('host_onboarding').select('completed_at').eq('user_id', uid).not('completed_at', 'is', null).limit(1) : null;
          established = !!(ob && !ob.error && Array.isArray(ob.data) && ob.data.length);
          if (!established && uid) {
            var props = await W.sb.from('properties').select('id').eq('owner_id', uid).is('deleted_at', null);
            var ids = props && !props.error && Array.isArray(props.data) ? props.data.map(function (p) { return p.id; }) : [];
            if (ids.length) {
              var fq = await W.sb.from('checkins').select('id').in('property_id', ids).eq('is_test', false).is('deleted_at', null).eq('alloggiati_status', 'filed').limit(1);
              established = !!(fq && !fq.error && Array.isArray(fq.data) && fq.data.length);
            }
          }
        } catch (_) { established = false; }
      } catch (_) { summary = null; }
      loading = null; return summary;
    })();
    return loading;
  }

  function renderCard() {
    var host = document.getElementById('dashboardContent');
    if (!host) return;
    var old = document.getElementById('hostReferralCard'); if (old) old.remove();
    var card = el('section', { id: 'hostReferralCard', class: 'card', 'data-referral-card': true, style: 'margin-top:18px;max-width:920px;box-sizing:border-box;padding:18px 20px;border:1px solid rgba(0,91,255,0.18);border-radius:12px;background:#fff;max-width:100%;overflow-wrap:anywhere;' });
    card.appendChild(el('h3', { style: "margin:0 0 6px;font-family:'Playfair Display',serif;font-weight:500;font-size:1.1rem;" }, '🎁 ' + t('card_title')));
    if (!summary) { card.appendChild(el('p', { style: 'margin:0;color:var(--ink-soft);font-size:0.85rem;' }, t('unavailable'))); host.appendChild(card); return; }
    card.appendChild(el('p', { style: 'margin:0 0 6px;font-size:0.88rem;line-height:1.5;' }, t('card_intro')));
    card.appendChild(el('p', { 'data-referral-rule': true, style: 'margin:0 0 12px;font-size:0.8rem;color:var(--ink-soft);' }, t('rule')));
    if (summary.disabled) {
      card.appendChild(el('p', { style: 'margin:0;color:#B42318;font-size:0.85rem;' }, t('disabled')));
    } else if (!summary.code) {
      // Admin view only: the code is created the first time the host opens the console.
      card.appendChild(el('p', { 'data-referral-no-code': true, style: 'margin:0;color:var(--ink-soft);font-size:0.85rem;' }, t('no_code')));
    } else {
      card.appendChild(el('div', { style: 'font-size:0.75rem;font-weight:600;margin-bottom:4px;' }, t('your_link')));
      var row = el('div', { style: 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;' });
      var input = el('input', { type: 'text', readonly: true, 'data-referral-link': true, 'aria-label': t('your_link'), style: 'flex:1 1 220px;min-width:0;padding:9px 10px;border:1px solid var(--border,#d9e1ee);border-radius:8px;font:inherit;font-size:0.85rem;background:var(--cream-2,#faf6f0);' });
      input.value = link();
      var copy = el('button', { type: 'button', class: 'btn btn-secondary btn-sm', 'data-referral-copy': true, style: 'min-height:38px;' }, t('copy'));
      copy.addEventListener('click', function () {
        var done = function () { copy.textContent = t('copied'); setTimeout(function () { copy.textContent = t('copy'); }, 2000); };
        try { W.navigator.clipboard.writeText(input.value).then(done, function () { input.select(); done(); }); } catch (_) { input.select(); done(); }
      });
      var wa = el('a', { href: waUrl(), target: '_blank', rel: 'noopener', class: 'btn btn-primary btn-sm', 'data-referral-whatsapp': true, style: 'min-height:38px;display:inline-flex;align-items:center;text-decoration:none;' }, t('whatsapp'));
      row.appendChild(input); row.appendChild(copy); row.appendChild(wa);
      card.appendChild(row);
    }
    var months = el('div', { 'data-referral-months': true, style: 'margin:14px 0 8px;font-size:0.9rem;' });
    var banked = Number(summary.months_banked || 0), applied = Number(summary.months_applied || 0);
    var strong = el('strong', null, String(banked)); months.appendChild(strong); months.appendChild(document.createTextNode(' ' + t('months_banked')));
    if (applied) { months.appendChild(document.createTextNode(' · ')); months.appendChild(el('strong', null, String(applied))); months.appendChild(document.createTextNode(' ' + t('months_applied'))); }
    card.appendChild(months);
    var list = el('ul', { 'data-referral-list': true, style: 'list-style:none;margin:0;padding:0;font-size:0.85rem;' });
    var refs = Array.isArray(summary.referrals) ? summary.referrals : [];
    if (!refs.length) list.appendChild(el('li', { style: 'color:var(--ink-soft);' }, t('none')));
    refs.forEach(function (r) {
      var li = el('li', { 'data-referral-status': r.status, style: 'display:flex;justify-content:space-between;gap:8px;padding:6px 0;border-top:1px solid var(--border,#eef1f6);' });
      li.appendChild(el('span', { 'data-i18n-skip': true }, r.first_name || '—'));
      li.appendChild(el('span', { style: 'color:var(--ink-soft);white-space:nowrap;' }, t('st_' + r.status)));
      list.appendChild(li);
    });
    card.appendChild(list);
    host.appendChild(card);
    if (isAdminView() && typeof W.adminLockControls === 'function') {
      ['[data-referral-copy]', '[data-referral-whatsapp]'].forEach(function (q) { var n = card.querySelector(q); if (n) W.adminLockControls(n); });
    }
  }

  function renderGift() {
    var bar = document.getElementById('headerActions');
    if (!bar) return;
    var b = document.getElementById('hostReferralGift');
    if (!b) {
      b = el('button', { type: 'button', id: 'hostReferralGift', 'data-referral-gift': true, style: 'width:36px;height:36px;border-radius:50%;border:1px solid var(--border,#d9e1ee);background:#fff;cursor:pointer;font-size:1.05rem;line-height:1;flex:0 0 auto;' }, '🎁');
      b.addEventListener('click', openCard);
      bar.insertBefore(b, bar.firstChild);
    }
    b.title = t('gift'); b.setAttribute('aria-label', t('gift'));
  }

  async function openCard() {
    try { if (typeof W.showSection === 'function') await W.showSection('oggi'); } catch (_) {}
    await load();
    if (!document.getElementById('hostReferralCard')) renderCard();
    var c = document.getElementById('hostReferralCard');
    if (c) { c.scrollIntoView({ block: 'start', behavior: 'smooth' }); c.setAttribute('tabindex', '-1'); try { c.focus({ preventScroll: true }); } catch (_) {} }
  }

  // Banner decision: pure, exported for the tests.
  function bannerDecision(s, ctx, now) {
    if (!s || s.disabled) return false;
    if (!ctx.established) return false;
    if (ctx.billingBannerVisible || ctx.setupCardVisible) return false;
    var b = s.banner || {};
    if (!b.dismissed_at) return true;
    if (!b.autofiled_since_dismissal) return false;
    var last = Math.max(Date.parse(b.dismissed_at) || 0, Date.parse(b.last_shown_at || '') || 0);
    return now - last >= 30 * DAY;
  }
  function visible(id) { var e = document.getElementById(id); if (!e) return false; var cs = W.getComputedStyle ? W.getComputedStyle(e) : e.style; return cs.display !== 'none' && e.offsetParent !== null; }
  async function renderBanner(ctx) {
    var slot = document.getElementById('hostReferralBanner');
    if (!slot) return;
    // Only the full setup card blocks the banner; the one-line reminder does not.
    var setupCard = document.querySelector('#onboardingHostContainer .obx-card');
    var context = Object.assign({ established: established, billingBannerVisible: visible('hostBillingBanner'), setupCardVisible: !!(setupCard && setupCard.offsetParent !== null) || visible('onboardingBanner') }, ctx || {});
    var show = bannerDecision(summary, context, Date.now());
    slot.replaceChildren();
    if (!show) { slot.style.display = 'none'; return; }
    slot.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:10px;justify-content:space-between;margin:0 0 14px;padding:10px 14px;border-radius:10px;font-size:0.86rem;background:rgba(0,91,255,0.06);border:1px solid rgba(0,91,255,0.18);color:var(--ink,#061A3D);';
    slot.appendChild(el('span', { style: 'flex:1 1 220px;font-weight:600;' }, t('banner')));
    var open = el('button', { type: 'button', class: 'btn btn-primary btn-sm', 'data-referral-banner-open': true }, t('banner_open'));
    open.addEventListener('click', openCard);
    var close = el('button', { type: 'button', class: 'btn btn-secondary btn-sm', 'data-referral-banner-close': true, 'aria-label': t('banner_close') }, '✕');
    close.addEventListener('click', async function () {
      slot.style.display = 'none'; slot.replaceChildren();
      try { await W.sb.rpc('referral_banner', { p_action: 'dismiss' }); } catch (_) {}
      if (summary) { summary.banner = Object.assign({}, summary.banner, { dismissed_at: new Date().toISOString(), autofiled_since_dismissal: false }); }
    });
    slot.appendChild(open); slot.appendChild(close);
    if (isAdminView()) { if (typeof W.adminLockControls === 'function') W.adminLockControls(close); return; } // shown, never recorded or closed
    if (summary.banner && summary.banner.dismissed_at) { try { await W.sb.rpc('referral_banner', { p_action: 'shown' }); } catch (_) {} }
  }

  async function refresh(opts) {
    opts = opts || {};
    if (opts.lang) lang = opts.lang === 'en' ? 'en' : 'it';
    renderGift();
    await load(opts.force);
    if (opts.card !== false) renderCard();
    await renderBanner(opts.bannerContext);
  }
  function setLang(l) {
    lang = l === 'en' ? 'en' : 'it';
    renderGift();
    if (document.getElementById('hostReferralCard')) renderCard();
    var slot = document.getElementById('hostReferralBanner');
    if (slot && slot.style.display !== 'none') renderBanner();
  }
  W.HostReferral = { refresh: refresh, setLang: setLang, openCard: openCard, bannerDecision: bannerDecision, _T: T, _link: link };
})();
