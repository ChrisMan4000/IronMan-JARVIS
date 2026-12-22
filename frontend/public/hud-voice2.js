/* J.A.R.V.I.S. HUD <-> optional live voice engine (tools\voice-engine, ws://127.0.0.1:8767, NVIDIA only).
   When VOICE ENGINE is ON in settings, the engine is the HUD's ears and mouth: it hears you (echo
   cancelled, you can talk over Jarvis), the HUD brain answers as before (shortcuts, tools, chat log),
   and the engine speaks the answer. OFF or engine offline = the old voice, unchanged. The ENGINE switch only shows once the engine has
   answered on this PC (remembered in localStorage), so PCs without it never see it.
   Over the gateway (phone, port 8443) the engine's ears and mouth are the phone's: the same socket also carries the sound (REMOTE,
   /voice/phone, hud-phone-audio.js). The phone's own echo canceller runs first, so you can talk over Jarvis there too. */
(function () {
  'use strict';
  const S = window.HUDS = window.HUDS || {};
  const DEF = { qv: true, qv_voice: 'jarvis', qv_style: 'neutral', qv_style_text: '', qv_temp: 0.9, qv_speed: 'BAL', qv_sens: 'MED', qv_stop: 'thanks, thank you, danke, stop, stopp' };
  for (const k in DEF) if (S[k] === undefined) S[k] = DEF[k];
  window.jvQvDef = DEF;   // RESET in the settings panel
  const REMOTE = location.port === '8443', URL_WS = REMOTE ? 'wss://' + location.host + '/voice/phone' : 'ws://127.0.0.1:8767/ws', HTTP = REMOTE ? '/voice' : 'http://127.0.0.1:8767';
  let ws = null, online = false, voices = [], styles = [], vstat = '', sid = 0, waits = new Map(), busy = false, queue = [], lvlM = 0, lvlO = 0, wasOn = false;
  const origListen = window.listen, origSpeak = window.speak;
  const seen = () => { try { return !!localStorage.getItem('jvQvSeen') } catch (e) { return false } };
  let noLive = false, node = null, micSrc = null, pMic = null, pOut = null;   // phone only; noLive: this browser cannot do it, the old voice stays
  const active = () => S.qv && online && !noLive;
  const tx = m => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)) };

  /* ---- settings sent to the engine ---- */
  const CH = { FAST: 4, BAL: 8, QUALITY: 12 }, SENS = { LOW: [400, 3], MED: [250, 2], HIGH: [150, 1.5] };
  function engineSettings(withVoice) {
    const s = SENS[S.qv_sens] || SENS.MED;
    const o = { style: S.qv_style, style_text: S.qv_style_text, temperature: S.qv_temp, chunk: CH[S.qv_speed] || 8,
      barge_ms: s[0], echo: s[1], stop_words: S.qv_stop, volume: S.vol ?? 100, mood: !!S.qm };
    if (withVoice) o.voice = S.qv_voice;
    return o;
  }
  let lastSent = '', sentVoice = '';
  function pushSettings(withVoice) { if (S.qv_voice !== sentVoice) withVoice = true; if (withVoice) sentVoice = S.qv_voice; const o = engineSettings(withVoice); const j = JSON.stringify(o); if (!withVoice && j === lastSent) return; lastSent = j; tx({ type: 'settings', settings: o }) }
  window.jvQvPush = () => { if (online) pushSettings(false) }; window.jvQvKind = () => S.qv && online ? (voices.find(v => v.id === S.qv_voice) || {}).kind : null;   // hud-mood.js
  setInterval(() => { if (online) pushSettings(false); status() }, 1000);   // also picks up the saved settings once the server sent them   // e.g. VOICE VOLUME changed in the panel

  /* ---- phone: microphone and speaker of this page ---- */
  const toNode = m => { if (node) node.port.postMessage(m) };
  let micRest = () => { };
  if (REMOTE && navigator.mediaDevices) {
    /* iOS forgets the permission of a Home Screen app when the app closes, and asks again when no microphone was open for a while.
       So the page asks once at the start and keeps that microphone while it is open, muted when the voice is off. */
    const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    let base = null, asking = null;
    const tr = () => base && base.getAudioTracks()[0];
    navigator.mediaDevices.getUserMedia = async c => {
      if (!c || !c.audio || c.video) return gum(c);
      if (!tr() || tr().readyState !== 'live') {
        asking = asking || gum({ audio: { deviceId: S.mic || undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).finally(() => { asking = null });
        base = await asking; tr().stop = () => { };   // the old listen() stops it after every sentence
      }
      tr().enabled = true; return base;
    };
    micRest = () => { const t = tr(); if (t) t.enabled = false };
    navigator.mediaDevices.getUserMedia({ audio: true }).then(() => { if (!on) micRest() }, () => { /* refused: asked again when the voice is switched on */ });
  }
  async function phoneAudio() {   // true = the sound goes to and comes from the engine
    if (!node) {
      try {
        ctx = ctx || new AudioContext(); if (ctx.state !== 'running') ctx.resume();
        await ctx.audioWorklet.addModule('hud-phone-audio.js');
        if (!node) {
          node = new AudioWorkletNode(ctx, 'jv-phone', { outputChannelCount: [1] });
          node.port.onmessage = e => { if (on && active() && ws && ws.readyState === 1) ws.send(e.data) };
          pMic = ctx.createAnalyser(); pMic.fftSize = 1024; pOut = ctx.createAnalyser(); pOut.fftSize = 1024;
          node.connect(pOut); pOut.connect(ctx.destination);
        }
      } catch (e) { noLive = true; node = null; add('sys', 'LIVE VOICE NOT POSSIBLE HERE: ' + e.message); return false }
    }
    if (ctx.state !== 'running') ctx.resume();
    const st = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (!micSrc || micSrc.mediaStream !== st) { if (micSrc) micSrc.disconnect(); micSrc = ctx.createMediaStreamSource(st); micSrc.connect(pMic); micSrc.connect(node) }
    return true;
  }
  if (REMOTE) document.addEventListener('visibilitychange', () => {   // iOS stops sound and socket in the background
    if (document.hidden) return;
    if (ctx && ctx.state !== 'running') ctx.resume();
    if (on && micSrc && active()) window.listen();
  });

  /* ---- connection ---- */
  function connect() {
    try { ws = new WebSocket(URL_WS) } catch (e) { setTimeout(connect, 3000); return }
    ws.onopen = () => { online = true; try { localStorage.setItem('jvQvSeen', '1') } catch (e) { } status() };
    ws.onclose = () => { online = false; ws = null; if (window.jvMoodMsg) window.jvMoodMsg({ status: 'offline' }); status(); const open = [...waits.values()]; waits.clear(); open.forEach(w => w(true)); toNode('flush'); setTimeout(connect, REMOTE ? 1500 : 3000) };
    ws.onerror = () => { };
    ws.binaryType = 'arraybuffer';
    ws.onmessage = ev => { if (typeof ev.data !== 'string') { if (active()) toNode(ev.data); return } let m; try { m = JSON.parse(ev.data) } catch (e) { return } on_(m) };
  }
  function on_(m) {
    if (m.type === 'lvl') { lvlM = m.mic; lvlO = m.out; return }
    if (m.type === 'spec') { spec[m.src] = m.db; spec.t = performance.now(); return }   // loudness per frequency band, for the 3D spectrogram (hud-terrain.js)
    if (m.type === 'mood_status') { if (window.jvMoodMsg) window.jvMoodMsg(m); return }
    if (m.type === 'hello') { if (m.voices && m.voices.length) voices = m.voices; styles = m.styles || styles; fillVoices(); lastSent = ''; sentVoice = ''; pushSettings(true); if (S.qv && on) { if (!REMOTE) tx({ type: 'on' }); else if (micSrc) window.listen() } status(); return }
    if (m.type === 'flush' || m.type === 'pause' || m.type === 'play') { toNode(m.type); return }
    if (m.type === 'voices') { voices = m.voices || voices; fillVoices(); status(); if (window.jvVmFill) window.jvVmFill(); return }
    if (m.type === 'voice') { vstat = m.ok === false ? 'VOICE ERROR: ' + m.msg : m.ok ? '' : 'LOADING VOICE...'; status(); return }
    if (!active()) return;
    if (m.type === 'said') { const w = waits.get(m.id); if (w) { waits.delete(m.id); w(m.interrupted) } return }
    if (m.type === 'state') { if (!on) return; if (m.state === 'speaking') state = 'speaking'; else if (m.state === 'thinking' && !busy) state = 'thinking'; else if (m.state === 'listening' && !busy) state = 'listening'; return }
    if (m.type === 'hearing') { if (on) { if (m.on) state = 'listening'; else if (state === 'listening' && playing) state = 'speaking' } return }   // you talk over Jarvis: show your voice at once, back to his when it was only echo
    if (m.type === 'stopword') { if (typeof add === 'function') add('sys', '(stopped)'); return }
    if (m.type === 'heard') { if (!on) return; window.jvAskLang = String(m.lang || '').toLowerCase() || null; window.jvAskT = Date.now(); queue.push({ text: m.text, mood: m.mood }); pump(); return }
  }
  async function pump() {
    if (busy) return; busy = true;
    try { while (queue.length && on) { const t = queue.shift(); if (window.jvMoodHeard) window.jvMoodHeard(t.mood); await runText(t.text) } }   // runText = the HUD's normal path: shortcuts, tools, chat log, then speak()
    finally { busy = false; if (window.jvMoodHeard) window.jvMoodHeard(null); if (on && active()) { state = 'listening' } }
  }
  /* the brain animation reads analysers: fake ones fed by the engine's levels */
  const fake = get => ({ frequencyBinCount: 128, fftSize: 256,
    getByteFrequencyData(a) { const v = Math.min(1, get() * 9); for (let i = 0; i < a.length; i++) a[i] = Math.min(255, 255 * v * (1 - i / a.length) * (0.75 + 0.5 * Math.random())) },
    getFloatTimeDomainData(a) { const v = Math.min(1, get() * 6); for (let i = 0; i < a.length; i++) a[i] = v * Math.sin(i * 0.3 + performance.now() / 40) * (0.6 + 0.4 * Math.random()) },
    getByteTimeDomainData(a) { const v = Math.min(1, get() * 6); for (let i = 0; i < a.length; i++) a[i] = 128 + 127 * v * Math.sin(i * 0.3 + performance.now() / 40) } });
  const fMic = fake(() => lvlM), fOut = fake(() => lvlO), spec = { mic: null, out: null, t: 0 };
  fMic.bands = () => performance.now() - spec.t < 250 ? spec.mic : null; fOut.bands = () => performance.now() - spec.t < 250 ? spec.out : null;

  /* ---- overrides: listen + speak ---- */
  window.listen = async function () {
    if (!active()) return origListen.apply(this, arguments);
    if (REMOTE) {
      try { if (!await phoneAudio()) return origListen.apply(this, arguments) } catch (e) { add('sys', 'Microphone error: ' + e.message); on = false; state = 'idle'; return }
      if (!on) { micRest(); return }
      if (busy) { tx({ type: 'on' }); return }   // connected again in the middle of an answer
    }
    micAn = pMic || fMic; outAn = pOut || fOut; state = 'listening'; tx({ type: 'on' });
  };
  window.speak = async function (t) {
    // 2026-12-20: Qwen chosen = no Chatterbox stand-in while the engine starts or is offline (one voice only)
    if (S.qv && !REMOTE && !noLive && !online && seen()) return;
    if (!active() || (REMOTE && !micSrc)) return origSpeak.apply(this, arguments);
    if (!on) return;
    let x = (typeof spokenTemp === 'function' ? spokenTemp(t) : t).replace(/\[([^\]]*)\]\(\s*[^)\s]*\)/g, '$1').replace(/(?:https?:\/\/|www\.)\S+/gi, '')
      .replace(/[*#`_>~]/g, '').replace(/\s+/g, ' ').replace(/(\d+\s?%\s*confidence)\s*,/gi, '$1').replace(/\s*\bSources?:.*$/i, '').trim();
    if (!x) return;
    const lang = window.jvSpeakLang ? window.jvSpeakLang(x) : 'en', id = ++sid;
    outAn = pOut || fOut; interrupted = false;
    playing = { stop() { toNode('flush'); tx({ type: 'stop' }) } };
    const done = new Promise(r => { waits.set(id, r); setTimeout(() => { if (waits.delete(id)) r(false) }, 180000) });
    tx({ type: 'say', id, text: x, lang, mood_style: window.jvMoodVoice ? window.jvMoodVoice() : '' });
    const intr = await done; playing = null;
    if (intr) { interrupted = true; add('sys', '(interrupted)') }
  };
  setInterval(() => { if (wasOn && !on) { if (online) tx({ type: 'off' }); toNode('flush'); micRest() } wasOn = on }, 200);   // ring / F6 turned the voice off

  /* ---- settings panel: VOICE ENGINE box ---- */
  const css = '#jvQv select,#jvQv input[type=text]{background:#061520;color:rgb(60,190,235);border:1px solid rgba(60,190,235,.35);font:inherit;font-size:11px;padding:3px 5px;width:100%;box-sizing:border-box}#jvQvSt{font-size:10px;letter-spacing:1px;margin:-2px 0 6px 162px}#jvQvSt.ok{color:#8fe6b8}#jvQvSt.bad{color:#ff9a3d}';
  function fillVoices() {
    const sel = document.getElementById('jvQvVoice'); if (!sel) return;
    const grp = { design: 'DESIGNED', custom: 'CHARACTERS (QWEN)', clone: 'YOUR CLIPS (CLONED)' };
    sel.innerHTML = '';
    for (const k of ['design', 'custom', 'clone']) {
      const vs = voices.filter(v => v.kind === k && !/^qwen_(vivian|serena|uncle_fu|dylan|eric|ono_anna|sohee)$/.test(v.id));   // English only
      if (!vs.length) continue;
      const og = document.createElement('optgroup'); og.label = grp[k];
      vs.forEach(v => { const o = document.createElement('option'); o.value = v.id; o.textContent = v.label.replace(/_/g, ' ') + (k === 'clone' || /^(designed voice|character)$/i.test(v.desc) ? '' : ' \u00b7 ' + v.desc); og.appendChild(o) });
      sel.appendChild(og);
    }
    sel.value = S.qv_voice;
    const st = document.getElementById('jvQvStyle');
    if (st && styles.length) { st.replaceChildren(...styles.map(s => new Option(String(s).toUpperCase(), s)));   // text only, never HTML
      st.value = S.qv_style }
  }
  /* ---- X next to VOICE: fold-out to rename or delete YOUR clip voices (built-in voices stay) ---- */
  function vmBuild() {
    const b = document.getElementById('jvVmB'), pn = document.getElementById('jvSet'); if (!b || !pn || document.getElementById('jvVm')) return;
    const st = document.createElement('style');
    st.textContent = '#jvVm{position:fixed;z-index:59;width:252px;font-size:10px !important;max-height:calc(100vh - 24px);overflow:auto;color:rgb(60,190,235);font:12px/1.4 Consolas,"Segoe UI Mono",monospace;letter-spacing:.06em;transition:opacity .25s,transform .25s;scrollbar-width:thin}' +
      '#jvVm.hide{opacity:0;transform:translateX(-16px);pointer-events:none}#jvVm input[type=text]{background:#061520;color:rgb(60,190,235);border:1px solid rgba(60,190,235,.35);font:inherit;font-size:10px;padding:2px 4px;flex:1;min-width:0;box-sizing:border-box}' +
      '#jvVm .jvph{padding:9px 10px 6px}#jvVm .jvph h1{font-size:11px}#jvVm .jvsec{padding:6px 10px 4px}#jvVm .jvvr{border-left:1px solid rgba(60,190,235,.35);padding:4px 0 4px 7px;margin-bottom:6px}#jvVm .jvvr .jvshr{gap:4px;margin:0}#jvVm .jvbtn{padding:2px 5px;font-size:8px;letter-spacing:.1em}#jvVm .jvshmsg:empty{display:none}' +
      '#jvQv .val:has(#jvVmB){text-align:left}#jvVmB{padding:1px 7px;font-size:10px}#jvVmB.on{color:#8fe6b8;border-color:#8fe6b8}';
    document.head.appendChild(st);
    const f = document.createElement('div'); f.id = 'jvVm'; f.className = 'jvrug hide';
    f.innerHTML = '<div class="jvph"><h1>VOICES</h1><small>YOUR CLIPS</small></div><div class="jvln"></div><div class="jvsec"><div id="jvVmList"></div>' +
      '<div class="jvhint2">Only your uploaded clip voices can be changed. Designed voices and characters are built in.</div></div>';
    const ln = document.createElement('div'); ln.className = 'jvshlink';
    document.body.append(f, ln);
    const list = f.querySelector('#jvVmList'), el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e };
    const api = (q) => fetch(HTTP + '/voice?' + q, { method: 'POST' }).then(r => r.json());
    function fill() {
      list.textContent = '';
      const mine = voices.filter(v => v.kind === 'clone' && /^clip_/.test(v.id));
      if (!mine.length) list.append(el('div', 'jvhint2', 'No clip voices yet. Add one with UPLOAD AUDIO.'));
      mine.forEach(v => {
        const c = el('div', 'jvvr'), r = el('div', 'jvshr'), inp = el('input'), msg = el('div', 'jvshmsg jvhint2', v.id === S.qv_voice ? 'IN USE' : '');
        inp.type = 'text'; inp.maxLength = 22; inp.spellcheck = false; inp.value = v.label;
        const say = t => { msg.textContent = t; redraw() };
        const ren = el('button', 'jvbtn', 'RENAME'), del = el('button', 'jvbtn', 'DELETE'); let armed = 0;
        ren.onclick = () => { if (!online) return say('ENGINE OFFLINE'); say('...'); api('action=rename&id=' + encodeURIComponent(v.id) + '&label=' + encodeURIComponent(inp.value.trim())).then(j => say(j.msg)).catch(() => say('ENGINE NOT REACHABLE')) };
        inp.onkeydown = e => { if (e.key === 'Enter') ren.click() };
        del.onclick = () => {
          if (!armed) { del.textContent = 'SURE?'; armed = setTimeout(() => { armed = 0; del.textContent = 'DELETE' }, 4000); return }
          clearTimeout(armed); armed = 0; del.textContent = 'DELETE'; if (!online) return say('ENGINE OFFLINE');
          say('...'); api('action=delete&id=' + encodeURIComponent(v.id)).then(j => say(j.msg)).catch(() => say('ENGINE NOT REACHABLE'));
        };
        r.append(inp, ren, del); c.append(r, msg); list.append(c);
      });
      redraw();
    }
    function redraw() { requestAnimationFrame(() => { place(); if (window.jvRug) window.jvRug(f) }); setTimeout(() => { if (window.jvRug && !f.classList.contains('hide')) window.jvRug(f) }, 300) }   // after the slide-in: a frame drawn at another size looks stretched
    function place() {
      if (f.classList.contains('hide')) return;
      const r = b.getBoundingClientRect(), pr = pn.getBoundingClientRect();
      f.style.left = (pr.right + 24) + 'px'; f.style.top = Math.max(12, Math.min(r.top - 40, innerHeight - f.offsetHeight - 12)) + 'px';
      ln.style.left = r.right + 'px'; ln.style.top = (r.top + r.height / 2) + 'px'; ln.style.width = (pr.right + 24 - r.right) + 'px';
    }
    const open = o => {
      if (o) { if (window.jvShClose) window.jvShClose(); const fl = document.getElementById('jvFly'); if (fl && !fl.classList.contains('hide')) document.getElementById('jvCb').click() }
      f.classList.toggle('hide', !o); ln.style.display = o ? 'block' : 'none'; b.classList.toggle('on', o); if (o) fill()
    };
    b.onclick = () => open(f.classList.contains('hide'));
    window.jvVmClose = () => open(false); window.jvVmFill = () => { if (!f.classList.contains('hide')) fill() };
    const scr = pn.querySelector('.scr'); if (scr) scr.addEventListener('scroll', place);
    new MutationObserver(() => { if (pn.classList.contains('hide')) open(false) }).observe(pn, { attributes: true, attributeFilter: ['class'] });
  }
  function status() {
    const e = document.getElementById('jvQvSt'); if (!e) return;
    const has = online || seen(), useQ = S.qv && has;   // no engine on this PC = old voice section only
    const er = document.getElementById('jvQvEngRow'); if (er) er.style.display = has ? '' : 'none';
    // Qwen on: no CHATTERBOX button in the ENGINE switch and an open Chatterbox voice list closes (button is back when the engine is missing)
    const cbOpt = document.querySelector('#jvSet .jvseg[data-k="qv"] button[data-v="false"]'); if (cbOpt) cbOpt.style.display = useQ ? 'none' : '';
    const fl2 = document.getElementById('jvFly'), cbb = document.getElementById('jvCb'); if (useQ && fl2 && cbb && !fl2.classList.contains('hide')) cbb.click();
    const msg = !useQ ? '' : !online ? 'ENGINE STARTING / OFFLINE' : vstat;
    e.className = online && !vstat ? 'ok' : 'bad'; e.textContent = msg; e.style.display = msg ? '' : 'none';
    const q = document.getElementById('jvQv'), c = document.getElementById('jvCbGrp');
    if (q) q.style.display = useQ ? '' : 'none'; if (c) c.style.display = useQ ? 'none' : '';
    const vk = (voices.find(v => v.id === S.qv_voice) || {}).kind, styleOk = vk !== 'clone';   // clones copy a recording: no style control
    const sr = document.getElementById('jvQvStyleRow'), sn = document.getElementById('jvQvStyleNo'), ss = document.getElementById('jvQvStyle');
    if (sr) sr.style.opacity = styleOk ? '' : '.35'; if (ss) ss.disabled = !styleOk; if (sn) sn.style.display = styleOk ? 'none' : '';
    const cu = document.getElementById('jvQvCustom'); if (cu) cu.style.display = styleOk && S.qv_style === 'custom' ? '' : 'none';
  }

  function build() {
    /* one VOICE section: ENGINE picker on top, shared volume, then only the chosen engine's rows */
    const scr = document.querySelector('#jvSet .scr'); if (!scr || document.getElementById('jvQv')) return !!scr;
    const main = document.getElementById('jvMain'); if (!main) return false;
    const vsec = main.closest('.jvsec');
    const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    const row = (l, c, v) => '<div class="jvrow"><label>' + l + '</label>' + c + '<span class="val">' + (v || '') + '</span></div>';
    const hint = t => '<div class="jvhint">' + t + '</div>';
    const seg = (k, o, lab) => '<div class="jvseg" data-k="' + k + '">' + o.map((x, i) => '<button data-v="' + x + '">' + (lab ? lab[i] : x) + '</button>').join('') + '</div>';
    const volRow = (vsec.querySelector('[data-k="vol"]') || { closest() { return null } }).closest('.jvrow');
    const cbg = document.createElement('div'); cbg.id = 'jvCbGrp';
    [...vsec.children].filter(c => c.tagName !== 'H2' && c !== volRow).forEach(c => cbg.appendChild(c));
    const top = document.createElement('div'); top.id = 'jvQvEngRow';
    top.innerHTML = row('ENGINE', seg('qv', ['true', 'false'], ['QWEN LIVE', 'CHATTERBOX'])) + '<div id="jvQvSt"></div>';
    const sec = document.createElement('div'); sec.id = 'jvQv';
    sec.innerHTML = row('VOICE', '<select data-k="qv_voice" id="jvQvVoice"><option value="jarvis">JARVIS</option></select>', '<button class="jvbtn" id="jvVmB" title="Rename or delete your voices">X</button>') +
      '<div id="jvQvStyleRow">' + row('STYLE', '<select data-k="qv_style" id="jvQvStyle"><option value="neutral">NEUTRAL</option></select>') + '</div><div class="jvhint" id="jvQvStyleNo">Clip voices keep the style of their recording</div>' +
      row('ADD VOICE', '<div class="jvseg"><button id="jvQvUp">UPLOAD AUDIO</button></div><input type="file" id="jvQvFile" accept="audio/*,.wav,.mp3,.flac,.ogg" style="display:none">') + '<div class="jvhint" id="jvQvUpH">10-20 s of one person talking, no music · becomes a clone voice · <a href="https://movie-sounds.org/" target="_blank" rel="noopener" style="color:inherit">actors voice</a> · <a href="https://katana.video/cleanup-audio" target="_blank" rel="noopener" style="color:inherit">cleanup</a></div>' +
      '<div id="jvQvCustom">' + row('OWN STYLE', '<input type="text" id="jvQvText" maxlength="200" placeholder="e.g. sports commentator">') + '</div>' +
      row('EXPRESSIVENESS', '<input type="range" data-k="qv_temp" data-f="d" min="30" max="130" id="jvQvTemp">') + hint('0.9 = natural · new voice or style loads once (10-30 s)') +
      '<div class="jvrow" id="jvQvMoreB" style="cursor:pointer"><label>MORE</label><span></span><span class="val">&#9656;</span></div>' +
      '<div id="jvQvMore" style="display:none">' +
      row('START SPEED', seg('qv_speed', ['FAST', 'BAL', 'QUALITY'])) + row('INTERRUPT', seg('qv_sens', ['LOW', 'MED', 'HIGH'])) + hint('How easily your voice cuts him off') +
      row('STOP WORDS', '<input type="text" maxlength="200" id="jvQvStop">') + '</div>';
    vsec.appendChild(top); if (volRow) vsec.appendChild(volRow); vsec.append(sec, cbg);
    const set = (k, v, voice) => { window.jvHudSet(k, v); status(); pushSettings(!!voice); sync() };
    const mb = document.getElementById('jvQvMoreB'), mo = document.getElementById('jvQvMore');
    mb.onclick = () => { const o = mo.style.display === 'none'; mo.style.display = o ? '' : 'none'; mb.querySelector('.val').innerHTML = o ? '&#9662;' : '&#9656;' };
    document.getElementById('jvQvVoice').onchange = e => set('qv_voice', e.target.value, true);
    document.getElementById('jvQvStyle').onchange = e => set('qv_style', e.target.value);
    const up = document.getElementById('jvQvUp'), uf = document.getElementById('jvQvFile'), uh = document.getElementById('jvQvUpH');
    up.onclick = () => { if (!online) { uh.textContent = 'Engine offline - start it first'; return } uf.click() };
    uf.onchange = () => {
      const f = uf.files[0]; uf.value = ''; if (!f) return;
      up.textContent = 'UPLOADING...'; up.disabled = true;
      fetch(HTTP + '/upload?name=' + encodeURIComponent(f.name), { method: 'POST', body: f }).then(r => r.json()).then(j => {
        if (!j.ok) { uh.textContent = 'FAILED: ' + j.msg; return }
        if (!voices.find(v => v.id === j.id)) voices.push({ id: j.id, label: j.label, desc: 'Clone of your clip ' + j.file, kind: 'clone' });
        uh.textContent = 'ADDED: ' + j.label + ' · first use loads 10-30 s'; set('qv_voice', j.id, true); fillVoices();
      }).catch(() => { uh.textContent = 'FAILED: engine not reachable' }).finally(() => { up.textContent = 'UPLOAD AUDIO'; up.disabled = false });
    };
    vmBuild();
    const tt = document.getElementById('jvQvText'); tt.value = S.qv_style_text; tt.onchange = () => set('qv_style_text', tt.value.trim());
    const sw = document.getElementById('jvQvStop'); sw.value = S.qv_stop; sw.onchange = () => set('qv_stop', sw.value);
    const r = document.getElementById('jvQvTemp'); r.oninput = () => { r.nextElementSibling.textContent = (r.value / 100).toFixed(2) }; r.onchange = () => set('qv_temp', r.value / 100);
    vsec.querySelectorAll('#jvQv .jvseg[data-k], [data-k="qv"]').forEach(s => s.querySelectorAll('button').forEach(b => b.onclick = () => {
      if (s.dataset.k !== 'qv') return set(s.dataset.k, b.dataset.v);
      set('qv', b.dataset.v === 'true');
      const fl = document.getElementById('jvFly'); if (S.qv && fl && !fl.classList.contains('hide')) document.getElementById('jvCb').click();
      if (REMOTE) { if (on && !S.qv && micSrc) { tx({ type: 'off' }); toNode('flush'); window.listen() } }   // to the live voice: the next listen() takes it
      else if (on) { if (S.qv && online) { micAn = fMic; tx({ type: 'on' }); state = 'listening' } else { tx({ type: 'off' }) } }
    }));
    function sync() {
      r.value = Math.round(S.qv_temp * 100); r.nextElementSibling.textContent = (+S.qv_temp).toFixed(2);
      vsec.querySelectorAll('.jvseg[data-k^="qv"]').forEach(s => s.querySelectorAll('button').forEach(b => b.classList.toggle('on', String(S[s.dataset.k]) === b.dataset.v)));
    }
    window.jvQvSync = () => { tt.value = S.qv_style_text; sw.value = S.qv_stop; sync(); fillVoices(); status() };   // settings file read again, or RESET
    window.jvQvSync();
    return true;
  }
  (function tryBuild(n) { if (!build() && n < 50) setTimeout(() => tryBuild(n + 1), 200) })(0);
  connect();
})();
