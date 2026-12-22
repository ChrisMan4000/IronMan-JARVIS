/* J.A.R.V.I.S. HUD: mood. The live voice engine (tools\voice-engine, emotion2vec+) hears the mood in the sound of your voice and
   sends it with the words. The HUD puts it in front of the question as [mood: sad]; the rules in ~/.openjarvis/SOUL.md say which
   tone goes with which mood. The tone boxes in the settings read and write those SOUL.md lines (/v1/speech/mood-tones).
   Hooks: jvMoodHeard + jvMoodMsg (hud-voice2.js), jvMoodClip + jvMoodTag (hud.html). */
(function () {
  'use strict';
  const S = window.HUDS = window.HUDS || {};
  const DEF = { qm: false, qm_show: true, qm_min: 60, qm_voice: true };
  for (const k in DEF) if (S[k] === undefined) S[k] = DEF[k];
  if (window.jvQvDef) Object.assign(window.jvQvDef, DEF);   // RESET in the settings panel
  const MOODS = ['angry', 'disgusted', 'fearful', 'happy', 'neutral', 'other', 'sad', 'surprised', 'unknown'];
  /* how Jarvis should SOUND back (not a copy of the mood). Only the built-in Qwen characters can change style per sentence. */
  const VOICE = { angry: 'Speak calmly, steady and low.', disgusted: 'Speak dry and matter-of-fact.', fearful: 'Speak slowly, calm and reassuring.',
    happy: 'Speak cheerful and lively.', sad: 'Speak softly, warm and gentle.', surprised: 'Speak lively and curious.' };
  let heard = null, used = null, est = { status: 'off', msg: '' }, tones = {}, tonesT = 0;
  /* the tones Jarvis is told to use (SOUL.md), for the chat line; read again with every spoken question */
  const readTones = () => { tonesT = Date.now(); return fetch('/v1/speech/mood-tones', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(j => { if (!j || !j.tones) return; tones = j.tones;
    if (S.qm && j.saved === false) return send(tones) }).catch(() => {}) };   // switched on, but SOUL.md has no mood rules yet: write them
  const reply = m => tones[m] ? '  -  REPLY  ' + tones[m].replace(/^your (?=normal tone)/i, '') : '';

  window.jvMoodHeard = m => { heard = S.qm && m && MOODS.includes(m.mood) ? { mood: m.mood, score: +m.score || 0 } : null; used = null; if (heard) readTones() };
  window.jvMoodMsg = m => { est = { status: m.status, msg: m.msg || '' }; status() };
  window.jvMoodClip = async blob => {   // Chatterbox path: the browser recorded the clip, the engine only listens to it
    window.jvMoodHeard(null);
    if (!S.qm || est.status !== 'ready') return;
    try {
      const r = await fetch((location.port === '8443' ? '/voice' : 'http://127.0.0.1:8767') + '/mood', { method: 'POST', body: blob, signal: AbortSignal.timeout(1500) });
      if (r.ok) window.jvMoodHeard(await r.json());
    } catch (e) { /* no mood: the question still goes out */ }
  };
  /* fear and sadness sound the same to the model (2026-12-21: real and acted fear came back as sad, 80-100%), so clear words decide */
  const FEAR = /(?<![\p{L}])(worried|worrying|afraid|scared|frightened|terrified|anxious|nervous|panicking|fear|angst|besorgt|sorgen?|ängstlich|nervös|panik|fürchte|befürchte)(?![\p{L}])/giu;
  const NOT = /(?<![\p{L}])(not|no|never|without|nothing|nobody|\p{L}+n['’]t|nicht|kein\p{L}*|nie|ohne)(?:\s+[\p{L}'’]+){0,2}\s*$/iu;
  const fears = t => [...String(t || '').matchAll(FEAR)].some(m => !NOT.test(t.slice(0, m.index)) && !(/^afraid$/i.test(m[0]) && /^\s+(that|so|not|we|you|i|it|there)(?![\p{L}])/iu.test(t.slice(m.index + 6))));
  /* once per spoken question: the tag for the chat model ('' = none) */
  window.jvMoodTag = text => {
    const h = heard; heard = null; if (!h) return '';
    if (['sad', 'neutral', 'other', 'unknown'].includes(h.mood) && fears(text)) {
      if (S.qm_show && window.add) window.add('sys', 'MOOD  fearful  (from your words; voice: ' + h.mood + ' ' + Math.round(h.score * 100) + '%)' + reply('fearful'));
      used = { mood: 'fearful', score: 1 }; return '[mood: fearful] ';
    }
    const real = h.mood !== 'other' && h.mood !== 'unknown', ok = real && h.score * 100 >= S.qm_min;
    if (S.qm_show && window.add) window.add('sys', 'MOOD  ' + h.mood + '  ' + Math.round(h.score * 100) + '%' + (real && !ok ? '  (too unsure, not used)' : reply(h.mood)));
    if (!ok && real) return '';
    used = h; return '[mood: ' + h.mood + '] ';
  };
  window.jvMoodVoice = () => (S.qm && S.qm_voice && used && VOICE[used.mood]) || '';

  /* ---- settings ---- */
  const css = '#jvMood input[type=text]{background:#061520;color:rgb(60,190,235);border:1px solid rgba(60,190,235,.35);font:inherit;font-size:11px;padding:3px 5px;width:100%;box-sizing:border-box}#jvMood .jvtone{grid-template-columns:150px 1fr}#jvMoodG{display:grid;grid-template-columns:1fr 1fr;column-gap:22px}#jvMoodMore{display:contents}#jvTones{grid-column:1/-1}#jvMood .jvc{grid-template-columns:1fr 44px 24px;gap:8px;margin:3px 0}#jvMood .jvc label{white-space:nowrap}#jvMoodSt{float:right;margin:0;letter-spacing:.06em}#jvMoodSt.bad{color:#ff9a3d;opacity:.9}#jvMoodSt.ok{color:#8fe6b8;opacity:.9}';
  const $ = id => document.getElementById(id);
  function status() {
    const e = $('jvMoodSt'); if (!e) return;
    const on = !!S.qm, T = { ready: 'LISTENING FOR YOUR MOOD', loading: 'LOADING (FIRST TIME: 2 GB DOWNLOAD)', error: 'NOT WORKING: ' + est.msg };
    e.textContent = !on ? 'Angry, sad, happy ... in any language \u00b7 0.9 GB GPU' : T[est.status] || 'VOICE ENGINE STARTING / OFFLINE';
    e.className = 'jvhint' + (on ? est.status === 'ready' ? ' ok' : ' bad' : '');
    $('jvMoodMore').style.display = on ? '' : 'none';
    const ch = window.jvQvKind && window.jvQvKind() === 'custom' && S.qv_style === 'neutral';
    $('jvMoodVr').style.opacity = ch ? '' : '.35';
    $('jvMoodVr').title = ch ? 'His voice gets softer, livelier ... with your mood' : 'Only with VOICE = RYAN or AIDEN and STYLE = NEUTRAL. Other voices change the words only';
  }
  const note = t => { $('jvMoodMsg').textContent = t };
  const jget = r => { if (!r.ok) throw new Error('http ' + r.status); return r.json() };
  const fill = j => { tones = j.tones || {}; MOODS.forEach(m => { const i = $('jvTone_' + m); if (i && document.activeElement !== i) i.value = tones[m] || '' }) };
  const load = () => fetch('/v1/speech/mood-tones', { cache: 'no-store' }).then(jget).then(j => { fill(j); note('Saved in SOUL.md, used from the next question') }).catch(() => note('Waiting for the Jarvis server...'));
  const send = tones => fetch('/v1/speech/mood-tones', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tones }) })
    .then(jget).then(j => { fill(j); note('SAVED IN SOUL.md') }).catch(() => note('NOT SAVED: the Jarvis server did not answer'));
  function build() {
    const vs = $('jvMain') && $('jvMain').closest('.jvsec'); if (!vs) return false;
    if ($('jvMood')) return true;
    const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    const row = (l, c, v) => '<div class="jvrow"><label>' + l + '</label>' + c + '<span class="val">' + (v || '') + '</span></div>', cell = (l, c) => '<div class="jvrow jvc"><label>' + l + '</label>' + c + '<span class="val"></span></div>', tg = k => '<div class="jvtg" data-k="' + k + '"></div>';
    const s = document.createElement('div'); s.className = 'jvsec'; s.id = 'jvMood';
    s.innerHTML = '<h2>MOOD<span class="jvhint" id="jvMoodSt"></span></h2><div id="jvMoodG">' + cell('READ MY MOOD', tg('qm')) + '<div id="jvMoodMore">' +
      '<div title="One line in the chat per spoken question: mood and reply style">' + cell('SHOW IN CHAT', tg('qm_show')) + '</div>' +
      '<div id="jvMoodVr">' + cell('VOICE FOLLOWS', tg('qm_voice')) + '</div>' +
      '<div class="jvrow jvc" id="jvToneB" style="cursor:pointer"><label>TONES, CERTAINTY</label><span></span><span class="val">&#9656;</span></div><div id="jvTones" style="display:none">' +
      row('MINIMUM CERTAINTY', '<input type="range" data-k="qm_min" data-f="%" min="30" max="95">') + '<div class="jvhint">Below this the mood is ignored</div>' +
      MOODS.map(m => '<div class="jvrow jvtone"><label>' + m.toUpperCase() + '</label><input type="text" maxlength="200" id="jvTone_' + m + '"></div>').join('') +
      '<div class="jvrow jvtone"><label></label><div class="jvseg"><button id="jvToneDef">DEFAULT TONES</button></div></div><div class="jvhint" id="jvMoodMsg"></div></div></div></div>';
    vs.after(s);
    const set = (k, v) => { window.jvHudSet(k, v); sync(); if (window.jvQvPush) window.jvQvPush() };
    s.querySelectorAll('.jvtg').forEach(t => { t.onclick = () => set(t.dataset.k, !S[t.dataset.k]) });
    const r = s.querySelector('input[type=range]'); r.oninput = () => { r.nextElementSibling.textContent = r.value + '%' }; r.onchange = () => set('qm_min', +r.value);
    $('jvToneB').onclick = () => { const b = $('jvTones'), o = b.style.display === 'none'; b.style.display = o ? '' : 'none'; $('jvToneB').querySelector('.val').innerHTML = o ? '&#9662;' : '&#9656;'; if (o) load() };
    MOODS.forEach(m => { $('jvTone_' + m).onchange = e => send({ [m]: e.target.value.trim() }) });
    $('jvToneDef').onclick = () => send(null);
    function sync() {
      s.querySelectorAll('.jvtg').forEach(t => { t.classList.toggle('on', !!S[t.dataset.k]); t.nextElementSibling.textContent = S[t.dataset.k] ? 'ON' : 'OFF' });
      r.value = S.qm_min; r.nextElementSibling.textContent = S.qm_min + '%'; status();
    }
    sync(); setInterval(() => { status(); if (S.qm && !Object.keys(tones).length && Date.now() - tonesT > 5000) readTones() }, 1000);   // voice or saved settings changed elsewhere; the server starts after the HUD
    return true;
  }
  (function tryBuild(n) { if (!build() && n < 50) setTimeout(() => tryBuild(n + 1), 200) })(0);
})();
