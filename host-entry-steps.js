// Round 78 Phase 2 — «Steps with photos» in Property → Check-in instructions.
// Vanilla script (no modules, no build). One instance per console, mounted in
// #entryStepsSection. Draft-based like the rest of the property page: changes
// stay in memory until the page-wide «Save Property Details», which calls
// save(). Files go to the PRIVATE bucket entry-media at
// {property_id}/{step_id}.jpg|.mp4|.mov (+ -poster.jpg); rows to
// public.property_entry_steps (owner RLS + explicit grants, Phase 1).
//   Photos: re-encoded in the browser (canvas → JPEG, longest side 1600 px,
//           quality 0.8) — this drops EXIF, GPS included.
//   Videos: MP4/MOV only, ≤ 60 s, ≤ 50 MB. Round 79: the length is read from
//           the file itself (no playback, so HEVC works on every phone); the
//           ORIGINAL is uploaded as {property}/{step}-source.mp4|.mov and the
//           server (/api/entry-media-convert) converts it to H.264 MP4 with a
//           poster and no metadata. The step shows «Processing…» until then;
//           a conversion left unfinished restarts when the page opens.
//   Captions: one line IT + EN (≤ 200), rendered with textContent only and
//           marked data-i18n-skip / translate="no".
//   Limits: 10 shared + 5 per room (also enforced in SQL).
(function (root) {
  'use strict';
  const MAX_SHARED = 10, MAX_ROOM = 5, MAX_VIDEO_BYTES = 50 * 1024 * 1024, MAX_VIDEO_SECONDS = 60, MAX_CAPTION = 200;
  const PHOTO_MAX_SIDE = 1600, PHOTO_QUALITY = 0.8;
  const BUCKET = 'entry-media';

  // Photo → JPEG ≤ 1600 px through a canvas (no EXIF survives a canvas).
  async function reencodePhoto(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image(); img.src = url; await img.decode();
      const w = img.naturalWidth, h = img.naturalHeight;
      if (!w || !h) throw new Error('empty');
      const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(w, h));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w * scale)); canvas.height = Math.max(1, Math.round(h * scale));
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', PHOTO_QUALITY));
      if (!blob) throw new Error('encode');
      return blob;
    } finally { URL.revokeObjectURL(url); }
  }
  // Duration (and a poster frame at ~1 s when the browser can decode it).
  function probeVideo(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const v = document.createElement('video');
      v.preload = 'metadata'; v.muted = true; v.playsInline = true;
      // Some Android browsers only load media attached to the page.
      v.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:-10px;top:-10px;';
      try { document.body.appendChild(v); } catch (_) {}
      let done = false;
      const finish = (val, err) => { if (done) return; done = true; try { v.remove(); } catch (_) {} URL.revokeObjectURL(url); err ? reject(err) : resolve(val); };
      const timer = setTimeout(() => finish(null, new Error('timeout')), 15000);
      v.onerror = () => { clearTimeout(timer); finish(null, new Error('decode')); };
      v.onloadedmetadata = () => {
        const duration = v.duration;
        if (duration === Infinity && !v._seekedEnd) {
          // Chrome on Android reports Infinity for some phone recordings until it
          // seeks to the end; the real length then arrives with durationchange.
          v._seekedEnd = true;
          v.ondurationchange = () => { if (Number.isFinite(v.duration) && v.duration > 0) { v.ondurationchange = null; v.onloadedmetadata(); } };
          try { v.currentTime = 1e7; } catch (_) {}
          return;
        }
        if (!Number.isFinite(duration)) { clearTimeout(timer); return finish(null, new Error('duration')); }
        v.onseeked = () => {
          let poster = null;
          try {
            const c = document.createElement('canvas'), s = Math.min(1, PHOTO_MAX_SIDE / Math.max(v.videoWidth || 1, v.videoHeight || 1));
            c.width = Math.max(1, Math.round((v.videoWidth || 1) * s)); c.height = Math.max(1, Math.round((v.videoHeight || 1) * s));
            c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
            c.toBlob(b => { clearTimeout(timer); finish({ duration, poster: b }); }, 'image/jpeg', PHOTO_QUALITY);
            return;
          } catch (_) { poster = null; }
          clearTimeout(timer); finish({ duration, poster });
        };
        // Metadata is enough when the frame cannot be decoded (e.g. HEVC on desktop).
        try { v.currentTime = Math.min(1, duration / 2); } catch (_) { clearTimeout(timer); finish({ duration, poster: null }); }
        setTimeout(() => { clearTimeout(timer); finish({ duration, poster: null }); }, 4000);
      };
      v.src = url;
    });
  }

  // Round 79: length from the MP4/MOV container (moov → mvhd), reading only box
  // headers with Blob.slice. No decoding, so any codec works. null if not found.
  async function mp4Duration(file) {
    const view = async (o, n) => new DataView(await file.slice(o, o + n).arrayBuffer());
    const type = (dv, at) => String.fromCharCode(dv.getUint8(at), dv.getUint8(at + 1), dv.getUint8(at + 2), dv.getUint8(at + 3));
    async function box(o, end) {
      if (o + 8 > end) return null;
      const dv = await view(o, 16); if (dv.byteLength < 8) return null;
      let size = dv.getUint32(0), hdr = 8;
      if (size === 1) { if (dv.byteLength < 16) return null; size = Number(dv.getBigUint64(8)); hdr = 16; }
      else if (size === 0) size = end - o;
      return size >= hdr ? { type: type(dv, 4), size, hdr } : null;
    }
    let off = 0;
    for (let guard = 0; guard < 64; guard++) {
      const b = await box(off, file.size); if (!b) return null;
      if (b.type === 'moov') {
        let o = off + b.hdr;
        for (let g2 = 0; g2 < 64; g2++) {
          const c = await box(o, off + b.size); if (!c) return null;
          if (c.type === 'mvhd') {
            const m = await view(o + c.hdr, 32); const v = m.getUint8(0);
            const ts = v === 1 ? m.getUint32(20) : m.getUint32(12);
            const dur = v === 1 ? Number(m.getBigUint64(24)) : m.getUint32(16);
            return ts > 0 && dur > 0 ? dur / ts : null;
          }
          o += c.size;
        }
        return null;
      }
      off += b.size;
    }
    return null;
  }
  // Why a video could not be read, and what to do, for the phone in hand.
  function unreadableVideo(reason, ua) {
    ua = ua || (typeof navigator !== 'undefined' ? navigator.userAgent : '');
    const code = /^(decode|timeout|duration)$/.test(reason || '') ? reason : 'decode';
    const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && typeof document !== 'undefined' && 'ontouchend' in document);
    const android = /Android/.test(ua);
    const why = code === 'timeout' ? ['Il video non si è caricato in tempo.', 'The video did not load in time.']
      : code === 'duration' ? ['Non riesco a leggere la durata del video.', 'The video length cannot be read.']
      : ['Questo telefono o browser non riesce ad aprire questo video.', 'This phone or browser cannot open this video.'];
    // Round 79: the server converts any phone format (HEVC included), so hosts
    // are never asked to change camera settings.
    const fix = ios || android ? ['Scegli un altro video registrato con la fotocamera del telefono (MP4 o MOV).', 'Choose another video recorded with the phone camera (MP4 or MOV).']
      : ['Prova un video MP4 o MOV registrato con un telefono, oppure una foto.', 'Try an MP4 or MOV video recorded on a phone, or a photo.'];
    return { it: `${why[0]} ${fix[0]} (codice: ${code})`, en: `${why[1]} ${fix[1]} (code: ${code})` };
  }

  function create(opts) {
    const { container, lang, canEdit, client, propertyId, rooms } = opts;
    const probe = opts.probeVideo || probeVideo, reencode = opts.reencodePhoto || reencodePhoto;
    const uuid = opts.uuid || (() => crypto.randomUUID());
    const readDuration = opts.readDuration || mp4Duration;
    // Round 79: ask the server to convert one step; answers { status }.
    const convert = opts.convert || (async stepId => {
      const { data } = await client().auth.getSession();
      const token = data && data.session && data.session.access_token;
      if (!token) return { status: 'processing' };
      const r = await fetch('/api/entry-media-convert', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ step_id: stepId }) });
      const body = await r.json().catch(() => ({}));
      return r.status === 409 ? { status: 'processing', busy: true } : r.ok ? body : { status: 'processing', error: r.status };
    });
    const converting = new Set();
    let uploading = false;
    let saved = [], draft = [], editing = false, busy = 0, baseline = '[]', loadedFor = null, generation = 0, status = { msg: '', bad: false };
    const it = () => lang() === 'it';
    const t = (a, b) => (it() ? a : b);
    const objectUrls = new Set();
    const keyOf = s => s.room_id || '';
    const groupOrder = () => ['', ...(rooms() || []).filter(r => !r.deleted_at).map(r => r.id)];
    const snapshot = list => JSON.stringify(list.map(s => [s.id, s.room_id || null, s.media_type, s.caption_it || '', s.caption_en || '', !!s.file, s._removed ? 1 : 0, s._ord]));
    function ordered(list) {
      const groups = groupOrder();
      return list.filter(s => !s._removed).sort((a, b) => (groups.indexOf(keyOf(a)) - groups.indexOf(keyOf(b))) || (a._ord - b._ord));
    }
    function renumber() {
      const by = new Map();
      for (const s of ordered(draft)) { const k = keyOf(s); by.set(k, (by.get(k) || 0) + 1); s._ord = by.get(k); }
    }
    function countIn(roomId, except) { return draft.filter(s => !s._removed && keyOf(s) === (roomId || '') && s !== except).length; }
    function paintStatus() {
      const el = container && container.querySelector('[data-steps-status]');
      if (el) { const m = status.msg; el.textContent = (m && typeof m === 'object' ? t(m.it, m.en) : m) || ''; el.style.color = status.bad ? '#b03939' : 'var(--ink-soft)'; }
    }
    // Messages keep both languages and are shown in the current one, so a language
    // switch after the message (the console starts in IT, then applies the host's
    // language) never leaves it in the other language.
    function setStatus(msg, bad) { status = { msg: msg || '', bad: !!bad }; paintStatus(); }
    const L = (a, b) => ({ it: a, en: b });
    async function signedUrl(path) {
      if (!path) return null;
      const { data, error } = await client().storage.from(BUCKET).createSignedUrl(path, 3600);
      return error ? null : (data && data.signedUrl) || null;
    }
    async function load(pid) {
      const token = ++generation;
      loadedFor = pid || null; saved = []; draft = []; editing = false;
      if (!pid) { baseline = snapshot(draft); render(); return; }
      let data = null, error = null;
      try {
        ({ data, error } = await client().from('property_entry_steps')
          .select('id,property_id,room_id,position,media_type,media_path,poster_path,caption_it,caption_en,media_status')
          .eq('property_id', pid).order('position', { ascending: true }));
      } catch (e) { error = e; }
      if (token !== generation) return;
      if (error) { baseline = snapshot(draft); render(); setStatus(L('Passaggi non disponibili: ricarica la pagina.', 'Steps unavailable: reload the page.'), true); return; }
      saved = (data || []).map(s => ({ ...s, _ord: s.position }));
      await Promise.all(saved.map(async s => {
        if (s.media_type === 'video' && s.media_status && s.media_status !== 'ready') { s._url = null; s._video = null; return; } // not converted yet: no file to show
        s._url = await signedUrl(s.media_type === 'video' ? (s.poster_path || null) : s.media_path); s._video = s.media_type === 'video' ? await signedUrl(s.media_path) : null;
      }));
      if (token !== generation) return;
      draft = saved.map(s => ({ ...s }));
      renumber(); baseline = snapshot(draft); render();
      for (const st of saved) if (st.media_type === 'video' && st.media_status === 'processing') runConversion(pid, st.id);
    }
    // Round 79: start (or resume) the server conversion of one step, then show
    // the result. A busy step (another tab converting) is asked again later.
    async function runConversion(pid, stepId, attempt = 0) {
      if (!canEdit() || converting.has(stepId)) return;
      converting.add(stepId);
      let out = null;
      try { out = await convert(stepId); } catch (_) { out = null; } finally { converting.delete(stepId); }
      if (loadedFor !== pid) return;
      const status = out && out.status;
      if (status === 'ready' || status === 'failed') {
        if (!editing) return load(pid);
        for (const list of [saved, draft]) { const x = list.find(y => y.id === stepId); if (x) x.media_status = status; }
        if (status === 'failed') setStatus(failedMsg, true);
        return render();
      }
      if (out && out.busy && attempt < 20) setTimeout(() => runConversion(pid, stepId, attempt + 1), 15000);
    }
    const failedMsg = L('Un video non si è potuto convertire: elimina quel passaggio e aggiungi di nuovo il video, oppure scegline un altro.', 'A video could not be converted: delete that step and add the video again, or choose another one.');
    function begin() { if (!editing) { draft = saved.map(s => ({ ...s })); renumber(); baseline = snapshot(draft); editing = true; render(); } }
    function reset() {
      editing = false; draft = saved.map(s => ({ ...s })); renumber(); baseline = snapshot(draft);
      for (const u of objectUrls) URL.revokeObjectURL(u); objectUrls.clear();
      setStatus(''); render();
    }
    const dirty = () => editing && snapshot(draft) !== baseline;
    const pending = () => busy > 0;

    async function addFiles(fileList, roomId) {
      if (!editing || !canEdit()) return;
      const files = [...(fileList || [])];
      let added = null;
      for (const file of files) {
        if (countIn(roomId) >= (roomId ? MAX_ROOM : MAX_SHARED)) {
          setStatus(roomId ? L('Massimo 5 passaggi per camera.', 'Up to 5 steps per room.') : L('Massimo 10 passaggi per tutti gli ospiti.', 'Up to 10 steps for all guests.'), true); break;
        }
        busy++; render();
        try {
          const step = { id: uuid(), room_id: roomId || null, caption_it: '', caption_en: '', _new: true, _ord: countIn(roomId) + 1 };
          if (/^image\//.test(file.type)) {
            let jpeg;
            try { jpeg = await reencode(file); } catch (_) { setStatus(L('Impossibile aprire la foto. Scegli un altro file (JPG o PNG).', 'Cannot open this photo. Choose another file (JPG or PNG).'), true); continue; }
            Object.assign(step, { media_type: 'photo', file: jpeg, ext: 'jpg' });
          } else if (file.type === 'video/mp4' || file.type === 'video/quicktime' || /\.(mp4|mov)$/i.test(file.name || '')) {
            if (file.size > MAX_VIDEO_BYTES) { setStatus(L('Video troppo grande: massimo 50 MB.', 'Video too large: up to 50 MB.'), true); continue; }
            // Round 79: the length comes from the file; playback is only a fallback.
            let duration = null;
            try { duration = await readDuration(file); } catch (_) { duration = null; }
            if (!(duration > 0)) {
              try { duration = (await probe(file)).duration; } catch (e) { setStatus(unreadableVideo(e && e.message), true); continue; }
            }
            if (!(duration > 0) || duration > MAX_VIDEO_SECONDS + 0.5) { setStatus(L('Video troppo lungo: massimo 60 secondi.', 'Video too long: up to 60 seconds.'), true); continue; }
            const ext = file.type === 'video/quicktime' || /\.mov$/i.test(file.name || '') ? 'mov' : 'mp4';
            Object.assign(step, { media_type: 'video', file, ext, poster: null, duration });
          } else {
            setStatus(L('Formato non supportato: foto, oppure video MP4/MOV.', 'Unsupported format: a photo, or an MP4/MOV video.'), true); continue;
          }
          const preview = step.media_type === 'photo' ? step.file : step.poster;
          if (preview) { step._url = URL.createObjectURL(preview); objectUrls.add(step._url); }
          if (step.media_type === 'video') { step._video = URL.createObjectURL(step.file); objectUrls.add(step._video); }
          draft.push(step); renumber(); setStatus(L('Passaggio pronto: aggiungi una didascalia, poi premi Salva Dettagli Proprietà.', 'Step ready: add a caption, then press Save Property Details.'));
          added = step.id;
        } finally { busy--; render(); }
        if (added) { const card = container && container.querySelector(`[data-step="${added}"]`); if (card && card.scrollIntoView) card.scrollIntoView({ block: 'center', behavior: 'smooth' }); added = null; }
      }
    }
    function move(id, delta) {
      const s = draft.find(x => x.id === id); if (!s || !editing) return;
      const group = ordered(draft).filter(x => keyOf(x) === keyOf(s));
      const i = group.indexOf(s), j = i + delta;
      if (j < 0 || j >= group.length) return;
      const other = group[j]; [s._ord, other._ord] = [other._ord, s._ord]; renumber(); render();
    }
    function remove(id) {
      const s = draft.find(x => x.id === id); if (!s || !editing) return;
      if (s._new) draft = draft.filter(x => x !== s); else s._removed = true;
      renumber(); render();
    }
    function setRoom(id, roomId) {
      const s = draft.find(x => x.id === id); if (!s || !editing) return;
      const target = roomId || null;
      if ((s.room_id || null) === target) return;
      if (countIn(target, s) >= (target ? MAX_ROOM : MAX_SHARED)) { setStatus(target ? L('Quella camera ha già 5 passaggi.', 'That room already has 5 steps.') : L('Ci sono già 10 passaggi per tutti gli ospiti.', 'There are already 10 steps for all guests.'), true); render(); return; }
      s.room_id = target; s._ord = countIn(target, s) + 1; renumber(); render();
    }
    function setCaption(id, lg, value) {
      const s = draft.find(x => x.id === id); if (!s || !editing) return;
      s['caption_' + lg] = String(value || '').replace(/[\r\n]+/g, ' ').slice(0, MAX_CAPTION);
    }

    // Save: deletions first (frees the limits), then updates, then uploads +
    // inserts. Uploaded files of a failed insert are removed again.
    async function save(pidArg) {
      if (!editing) return true;
      const pid = pidArg || propertyId();
      const sb = client();
      const rows = ordered(draft);
      busy++; render();
      try {
        const removed = draft.filter(s => s._removed && !s._new);
        if (removed.length) {
          const { data, error } = await sb.from('property_entry_steps').delete().in('id', removed.map(s => s.id)).select('id');
          if (error) throw new Error(error.message);
          if ((data || []).length !== removed.length) throw new Error(t('Eliminazione non consentita.', 'Delete not permitted.'));
        }
        for (const s of rows.filter(x => !x._new)) {
          const before = saved.find(x => x.id === s.id) || {};
          const patch = { position: s._ord, room_id: s.room_id || null, caption_it: s.caption_it || null, caption_en: s.caption_en || null };
          if (patch.position === before.position && patch.room_id === (before.room_id || null) && patch.caption_it === (before.caption_it || null) && patch.caption_en === (before.caption_en || null)) continue;
          const { data, error } = await sb.from('property_entry_steps').update(patch).eq('id', s.id).select('id');
          if (error) throw new Error(error.message);
          if (!data || data.length !== 1) throw new Error(t('Modifica non consentita.', 'Update not permitted.'));
        }
        for (const s of rows.filter(x => x._new)) {
          // Round 79: a video is uploaded as its original; the server writes {step}.mp4 and the poster.
          const video = s.media_type === 'video';
          const media = video ? `${pid}/${s.id}-source.${s.ext}` : `${pid}/${s.id}.${s.ext}`, poster = null;
          const contentType = s.media_type === 'photo' ? 'image/jpeg' : (s.ext === 'mov' ? 'video/quicktime' : 'video/mp4');
          if (video) { uploading = true; render(); }
          let up;
          try { up = await sb.storage.from(BUCKET).upload(media, s.file, { contentType, upsert: false }); } finally { if (video) { uploading = false; render(); } }
          if (up.error) throw new Error(t('Caricamento non riuscito: ', 'Upload failed: ') + up.error.message);
          const uploaded = [media];
          try {
            const { data, error } = await sb.from('property_entry_steps').insert({ id: s.id, property_id: pid, room_id: s.room_id || null, position: s._ord, media_type: s.media_type,
              media_path: video ? `${pid}/${s.id}.mp4` : media, poster_path: poster, source_path: video ? media : null, caption_it: s.caption_it || null, caption_en: s.caption_en || null }).select('id');
            if (error) throw new Error(/limit/.test(error.message) ? t('Limite di passaggi raggiunto.', 'Step limit reached.') : error.message);
            if (!data || data.length !== 1) throw new Error(t('Salvataggio non consentito.', 'Save not permitted.'));
          } catch (e) {
            await sb.storage.from(BUCKET).remove(uploaded).catch(() => {});
            throw e;
          }
        }
        return true;
      } finally { busy--; }
    }
    async function afterSave(pid) { editing = false; await load(pid || propertyId()); }

    // ── rendering (textContent for everything the host typed) ──
    const elx = (tag, attrs, text) => {
      const e = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs || {})) { if (v === true) e.setAttribute(k, ''); else if (v !== false && v != null) e.setAttribute(k, v); }
      if (text != null) e.textContent = text;
      return e;
    };
    function stepCard(s, n, groupLen) {
      const card = elx('div', { class: 'entry-step', 'data-step': s.id, style: 'display:flex;flex-wrap:wrap;gap:10px;align-items:flex-start;padding:10px;border:1px solid var(--border);border-radius:10px;margin-top:8px;background:var(--white);' });
      card.append(elx('div', { style: 'font-weight:700;min-width:22px;' }, String(n)));
      const media = elx('div', { style: 'flex:0 0 96px;height:72px;border-radius:8px;overflow:hidden;background:var(--cream-2,#eef2f7);display:flex;align-items:center;justify-content:center;position:relative;' });
      if (s._url) media.append(elx('img', { src: s._url, alt: '', style: 'width:100%;height:100%;object-fit:cover;' }));
      else media.append(elx('span', { style: 'font-size:0.7rem;color:var(--ink-soft);' }, s.media_type === 'video' ? '🎬' : '📷'));
      if (s.media_type === 'video') media.append(elx('span', { style: 'position:absolute;right:4px;bottom:2px;color:#fff;text-shadow:0 0 3px #000;font-size:0.8rem;' }, '▶'));
      card.append(media);
      // Edit mode: captions on their own full-width row under the photo, with
      // labels (on a phone they were ~100 px wide and easy to miss, 1 Dec 2026).
      const body = elx('div', { 'data-step-body': true, style: editing ? 'flex:1 1 100%;order:4;min-width:0;' : 'flex:1;min-width:0;' });
      if (s.media_status === 'processing') body.append(elx('div', { 'data-step-state': 'processing', style: 'font-size:0.78rem;color:var(--ink-soft);margin-bottom:4px;' }, t('⏳ Video in preparazione (fino a un minuto). Gli ospiti lo vedranno appena pronto.', '⏳ Preparing the video (up to a minute). Guests will see it when it is ready.')));
      if (s.media_status === 'failed') body.append(elx('div', { 'data-step-state': 'failed', style: 'font-size:0.78rem;color:#b03939;margin-bottom:4px;' }, t('⚠️ Video non convertito: gli ospiti non lo vedono. Elimina questo passaggio e aggiungi di nuovo il video, oppure scegline un altro.', '⚠️ The video could not be converted, so guests do not see it. Delete this step and add the video again, or choose another one.')));
      const capIt = elx('input', { type: 'text', maxlength: String(MAX_CAPTION), 'data-caption': 'it', 'data-i18n-skip': true, translate: 'no', placeholder: 'IT — es. Il cancello verde: spingi forte', 'aria-label': t('Didascalia in italiano', 'Italian caption'), class: 'form-input', style: 'width:100%;margin-bottom:4px;' });
      const capEn = elx('input', { type: 'text', maxlength: String(MAX_CAPTION), 'data-caption': 'en', 'data-i18n-skip': true, translate: 'no', placeholder: 'EN — e.g. The green gate: push hard', 'aria-label': t('Didascalia in inglese', 'English caption'), class: 'form-input', style: 'width:100%;' });
      capIt.value = s.caption_it || ''; capEn.value = s.caption_en || '';
      if (!editing) {
        body.append(elx('div', { 'data-i18n-skip': true, translate: 'no', style: 'font-size:0.85rem;' }, (it() ? (s.caption_it || s.caption_en) : (s.caption_en || s.caption_it)) || t('(senza didascalia)', '(no caption)')));
      } else {
        capIt.addEventListener('input', () => setCaption(s.id, 'it', capIt.value));
        capEn.addEventListener('input', () => setCaption(s.id, 'en', capEn.value));
        const lab = (forId, text) => elx('label', { for: forId, style: 'display:block;font-size:0.78rem;font-weight:600;margin:4px 0 2px;' }, text);
        capIt.id = 'step-cap-it-' + s.id; capEn.id = 'step-cap-en-' + s.id;
        body.append(lab(capIt.id, t('Didascalia (italiano)', 'Caption (Italian)')), capIt, lab(capEn.id, t('Didascalia (inglese)', 'Caption (English)')), capEn);
        const list = (rooms() || []).filter(r => !r.deleted_at);
        if (list.length) {
          const sel = elx('select', { 'data-step-room': true, class: 'form-select', 'aria-label': t('Per', 'For'), style: 'margin-top:4px;max-width:100%;' });
          sel.append(elx('option', { value: '' }, t('Per: tutti gli ospiti', 'For: all guests')));
          for (const r of list) { const o = elx('option', { value: r.id, 'data-i18n-skip': true }, t('Per: ', 'For: ') + (r.name || '')); sel.append(o); }
          sel.value = s.room_id || '';
          sel.addEventListener('change', () => setRoom(s.id, sel.value));
          body.append(sel);
        }
      }
      card.append(body);
      if (editing) {
        const tools = elx('div', { style: 'display:flex;flex-direction:column;gap:4px;margin-left:auto;order:3;' });
        const btn = (label, aria, fn, dis) => { const b = elx('button', { type: 'button', class: 'btn btn-secondary btn-sm', 'aria-label': aria, disabled: !!dis, style: 'min-width:44px;min-height:36px;padding:2px 8px;' }, label); b.addEventListener('click', fn); return b; };
        tools.append(btn('↑', t('Sposta su', 'Move up'), () => move(s.id, -1), n === 1), btn('↓', t('Sposta giù', 'Move down'), () => move(s.id, 1), n === groupLen), btn('🗑', t('Elimina passaggio', 'Delete step'), () => remove(s.id)));
        card.append(tools);
      }
      return card;
    }
    function render() {
      if (!container) return;
      // Keep the section's height while it is rebuilt, so the page does not
      // shrink and jump (seen after picking a video on Android, 1 Dec 2026).
      const keep = container.offsetHeight;
      if (keep) container.style.minHeight = keep + 'px';
      container.textContent = '';
      const head = elx('div', { class: 'form-label', style: 'margin-top:14px;' }, t('Passaggi con foto', 'Steps with photos'));
      container.append(head);
      container.append(elx('div', { class: 'form-hint' }, t('Una foto o un breve video per ogni punto dell’arrivo: strada, cancello, cassetta, scale, porta. Gli ospiti li vedono solo dopo il check-in online.', 'A photo or short video for each point of the arrival: street, gate, lockbox, stairs, door. Guests see them only after the online check-in.')));
      const groups = groupOrder(), roomsList = (rooms() || []).filter(r => !r.deleted_at);
      const list = ordered(draft);
      if (!list.length && !editing) container.append(elx('div', { class: 'form-hint', 'data-steps-empty': true, style: 'margin-top:6px;' }, t('Nessun passaggio. Premi Modifica per aggiungerne.', 'No steps yet. Press Edit to add some.')));
      for (const g of groups) {
        const inGroup = list.filter(s => keyOf(s) === g);
        if (!inGroup.length && !(editing && g === '')) continue;
        if (roomsList.length) {
          const room = roomsList.find(r => r.id === g);
          container.append(elx('div', { 'data-steps-group': g || 'shared', 'data-i18n-skip': true, style: 'font-weight:600;font-size:0.8rem;margin-top:10px;' }, g ? t('Camera: ', 'Room: ') + (room ? room.name : '') : t('Per tutti gli ospiti', 'For all guests')));
        }
        inGroup.forEach((s, i) => container.append(stepCard(s, i + 1, inGroup.length)));
      }
      if (editing && canEdit()) {
        const bar = elx('div', { style: 'display:flex;flex-wrap:wrap;gap:8px;margin-top:10px;' });
        const pick = (label, accept, capture) => {
          const lab = elx('label', { class: 'btn btn-secondary btn-sm', style: 'min-height:44px;display:inline-flex;align-items:center;cursor:pointer;' }, label);
          const inp = elx('input', { type: 'file', accept, ...(capture ? { capture: 'environment' } : {}), multiple: !capture, 'data-steps-file': capture ? 'camera' : 'gallery', style: 'position:absolute;left:-9999px;width:1px;height:1px;' });
          inp.addEventListener('change', () => { const files = inp.files; addFiles(files, null).finally(() => { inp.value = ''; }); });
          lab.append(inp); return lab;
        };
        const full = countIn(null) >= MAX_SHARED;
        if (!full) {
          bar.append(pick(t('📷 Scatta foto', '📷 Take photo'), 'image/*', true), pick(t('🎬 Registra video', '🎬 Record video'), 'video/mp4,video/quicktime', true), pick(t('🖼 Scegli dalla galleria', '🖼 Choose from gallery'), 'image/*,video/mp4,video/quicktime', false));
        } else bar.append(elx('div', { class: 'form-hint' }, t('Hai raggiunto 10 passaggi per tutti gli ospiti.', 'You reached 10 steps for all guests.')));
        container.append(bar);
        if (roomsList.length) container.append(elx('div', { class: 'form-hint', style: 'margin-top:4px;' }, t('Nuovi passaggi: per tutti gli ospiti. Scegli «Per: Camera…» sul passaggio per mostrarlo solo a quella camera (massimo 5 per camera).', 'New steps are for all guests. Choose «For: Room…» on a step to show it only to that room (up to 5 per room).')));
      }
      if (list.length) {
        // A link styled as a button: the property form is a <fieldset> disabled in
        // view mode, which would disable a <button> (preview must work in both modes).
        const pv = elx('a', { href: '#', role: 'button', class: 'btn btn-secondary btn-sm', 'data-steps-preview': true, style: 'margin-top:10px;min-height:44px;display:inline-flex;align-items:center;text-decoration:none;' }, t('👁 Anteprima come ospite', '👁 Preview as guest'));
        pv.addEventListener('click', e => { e.preventDefault(); preview(); });
        pv.addEventListener('keydown', e => { if (e.key === ' ') { e.preventDefault(); preview(); } });
        container.append(pv);
      }
      container.append(elx('div', { class: 'form-hint', 'data-steps-privacy': true, style: 'margin-top:8px;' }, t('Non fotografare il codice: i codici cambiano. Evita persone e targhe.', 'Do not photograph the code itself — codes change. Avoid people and car plates.')));
      container.append(elx('div', { 'data-steps-status': true, role: 'status', style: 'font-size:0.78rem;margin-top:6px;' }));
      if (busy) { const el = container.querySelector('[data-steps-status]'); el.textContent = uploading ? t('⏳ Caricamento del video… Con i dati mobili può volerci un minuto.', '⏳ Uploading the video… On mobile data this can take a minute.') : t('Elaborazione…', 'Processing…'); el.style.color = 'var(--ink-soft)'; }
      else paintStatus();
      container.style.minHeight = '';
    }
    // Preview: the guest's numbered list (shared first, then each room).
    function preview(roomId) {
      document.getElementById('entryStepsPreview')?.remove();
      const m = elx('div', { id: 'entryStepsPreview', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('Anteprima come ospite', 'Preview as guest'), style: 'position:fixed;inset:0;z-index:10050;background:rgba(0,0,0,0.6);display:flex;justify-content:center;align-items:flex-start;overflow-y:auto;padding:24px 12px;' });
      const box = elx('div', { style: 'background:var(--white,#fff);border-radius:14px;max-width:440px;width:100%;padding:16px;' });
      const top = elx('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;' });
      top.append(elx('strong', null, t('Come lo vede l’ospite', 'What the guest sees')));
      const x = elx('button', { type: 'button', 'aria-label': t('Chiudi', 'Close'), 'data-preview-close': true, style: 'border:0;background:none;font-size:1.4rem;min-width:44px;min-height:44px;cursor:pointer;' }, '×');
      top.append(x); box.append(top);
      const roomsList = (rooms() || []).filter(r => !r.deleted_at);
      let current = roomId || '';
      if (roomsList.length) {
        const sel = elx('select', { class: 'form-select', 'data-preview-room': true, 'aria-label': t('Ospite di', 'Guest of'), style: 'margin:8px 0;max-width:100%;' });
        sel.append(elx('option', { value: '' }, t('Ospite senza camera assegnata', 'Guest without an assigned room')));
        for (const r of roomsList) sel.append(elx('option', { value: r.id, 'data-i18n-skip': true }, t('Ospite di ', 'Guest of ') + (r.name || '')));
        sel.value = current; sel.addEventListener('change', () => { m.remove(); preview(sel.value); });
        box.append(sel);
      }
      const ol = elx('ol', { style: 'list-style:none;margin:8px 0 0;padding:0;' });
      const shown = ordered(draft).filter(s => !s.room_id || s.room_id === current);
      shown.forEach((s, i) => {
        const li = elx('li', { 'data-preview-step': true, style: 'margin-bottom:14px;' });
        li.append(elx('div', { style: 'font-weight:700;margin-bottom:4px;' }, String(i + 1)));
        if (s.media_type === 'video' && s.media_status && s.media_status !== 'ready') li.append(elx('div', { 'data-preview-pending': s.media_status, class: 'form-hint' }, s.media_status === 'failed' ? t('Video non convertito: gli ospiti non lo vedono.', 'Video not converted: guests do not see it.') : t('Video in preparazione: gli ospiti lo vedranno appena pronto.', 'Video being prepared: guests will see it when it is ready.')));
        else if (s.media_type === 'video' && s._video) li.append(elx('video', { src: s._video, poster: s._url || false, controls: true, playsinline: true, preload: 'none', style: 'width:100%;border-radius:10px;background:#000;' }));
        else if (s._url) li.append(elx('img', { src: s._url, alt: '', loading: 'lazy', style: 'width:100%;border-radius:10px;' }));
        const cap = (it() ? (s.caption_it || s.caption_en) : (s.caption_en || s.caption_it)) || '';
        li.append(elx('div', { 'data-i18n-skip': true, translate: 'no', style: 'margin-top:6px;' }, cap));
        ol.append(li);
      });
      if (!shown.length) box.append(elx('div', { class: 'form-hint' }, t('Nessun passaggio per questo ospite.', 'No steps for this guest.')));
      box.append(ol); m.append(box);
      const close = () => { m.remove(); document.removeEventListener('keydown', onKey, true); };
      const onKey = e => { if (e.key === 'Escape') close(); };
      x.addEventListener('click', close); m.addEventListener('click', e => { if (e.target === m) close(); });
      document.addEventListener('keydown', onKey, true);
      document.body.append(m); x.focus();
    }
    render();
    return { load, begin, reset, dirty, pending, save, afterSave, addFiles, move, remove, setRoom, setCaption, preview, render, loadedFor: () => loadedFor,
      _state: () => ({ editing, draft: ordered(draft).map(s => ({ id: s.id, room_id: s.room_id || null, media_type: s.media_type, ord: s._ord, caption_it: s.caption_it, caption_en: s.caption_en, isNew: !!s._new, media_status: s.media_status || null })), loadedFor }) };
  }
  root.HostEntrySteps = { create, unreadableVideo, mp4Duration, reencodePhoto, probeVideo, MAX_SHARED, MAX_ROOM, MAX_VIDEO_BYTES, MAX_VIDEO_SECONDS };
})(typeof window !== 'undefined' ? window : globalThis);
