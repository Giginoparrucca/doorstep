// Refresh only from server projections. Timers/signals invalidate; they never unlock.
// Round 78 Phase 5 (D4 = A, Daniele 30 Nov 2026): a view the server allowed is
// no longer wiped by app switch, page hide, offline or a failed/timed-out
// refresh — those only cancel pending requests (pause) and report «stale».
// It is still cleared by: a server reply without allow_entry (apply), a scope
// change (session/booking/property/URL), invalidate() (lookup, popstate), and
// the page's checkout + 2 h timer. Nothing is persisted.
(function(root) {
  function create(o) {
    let generation = 0, timer = null, shownScope = null;
    const clock = o.clock || Date.now;
    const later = o.setTimer || setTimeout, cancel = o.clearTimer || clearTimeout;
    function stop() {
      generation++;
      if (timer !== null) cancel(timer);
      timer = null;
    }
    // Explicit end of the current view (scope change, popstate, lookup).
    function invalidate() {
      stop();
      shownScope = null;
      o.clear();
    }
    // Hidden / pagehide / offline: cancel pending work, keep what is shown.
    function pause() { stop(); }
    function schedule(releaseAt) {
      const until = Date.parse(releaseAt) - clock();
      const delay = Number.isFinite(until) && until > 0 ? Math.min(60000, Math.max(1000, until + 250)) : 60000;
      timer = later(() => { timer = null; refresh(); }, delay);
    }
    async function refresh() {
      stop();
      const mine = generation, scope = o.scope();
      // A view shown for another session/booking/property/URL never survives.
      if (shownScope !== null && scope !== shownScope) { shownScope = null; o.clear(); }
      if (!scope || !o.visible()) return false;
      let timeout;
      try {
        const result = await Promise.race([o.load(), new Promise((_, reject) => {
          timeout = later(() => reject(new Error('entry_refresh_timeout')), 15000);
        })]);
        if (mine !== generation || scope !== o.scope() || !o.visible()) return false;
        if (!result?.ok || !result.data?.property || !result.data.entry_release) throw new Error('entry_refresh_failed');
        o.apply(result);  // a reply without allow_entry clears the entry surfaces
        shownScope = scope;
        schedule(result.data.entry_release.release_at);
        return true;
      } catch (_) {
        if (mine === generation && scope === o.scope() && o.visible()) {
          if (o.stale) o.stale();  // keep the last allowed view, say it may be old
          schedule(null);
        }
        return false;
      } finally { if (timeout !== undefined) cancel(timeout); }
    }
    return { refresh, invalidate, pause };
  }
  root.GuestEntryRefresh = Object.freeze({ create });
})(typeof window === 'undefined' ? globalThis : window);
