/* J.A.R.V.I.S. HUD: mood. The live voice engine (tools\voice-engine, emotion2vec+) hears the mood in the sound of your voice and
   sends it with the words. The HUD puts it in front of the question as [mood: sad]; the rules in ~/.openjarvis/SOUL.md say which
   tone goes with which mood. The tone boxes in the settings read and write those SOUL.md lines (/v1/speech/mood-tones).
   Hooks: a heard mood {mood, score} comes from jvMoodHeard (live voice, hud-voice2.js) or jvMoodClip (recorded voice,
   hud-voice.js), travels with the question, and jvMoodTag (hud-chat.js) turns it into the tag and the tone of the voice.
   jvMoodMsg takes the engine's status messages. */
/** @typedef {'angry'|'disgusted'|'fearful'|'happy'|'neutral'|'other'|'sad'|'surprised'|'unknown'} Mood */
/** @typedef {{mood: Mood, score: number}} HeardMood  score: 0..1, how sure the model is */
/** @typedef {{tag: string, voiceStyle: string}} MoodUse  in front of the question, and how he should sound; '' = nothing */
(function () {
  'use strict';
  const settings = window.HUDS;
  /** @type {Mood[]} */
  const MOODS = ['angry', 'disgusted', 'fearful', 'happy', 'neutral', 'other', 'sad', 'surprised', 'unknown'];
  /** How Jarvis should SOUND back (not a copy of the mood). Only the built-in Qwen characters can change style per sentence.
   *  @type {Partial<Record<Mood, string>>} */
  const VOICE_STYLES = {
    angry: 'Speak calmly, steady and low.',
    disgusted: 'Speak dry and matter-of-fact.',
    fearful: 'Speak slowly, calm and reassuring.',
    happy: 'Speak cheerful and lively.',
    sad: 'Speak softly, warm and gentle.',
    surprised: 'Speak lively and curious.',
  };
  const TONES_URL = '/v1/speech/mood-tones';
  const NO_MOOD = { tag: '', voiceStyle: '' };
  /** @param {string} id  @returns {any} an element of the settings panel; its kind is known from the HTML below */
  const byId = (id) => document.getElementById(id);
  let engine = { status: 'off', message: '' }; // the mood model: off, loading, ready, error or offline

  /* ---------- the tones Jarvis is told to use (SOUL.md) ---------- */
  /** @type {Partial<Record<Mood, string>>} */
  let tones = {};
  let tonesRead = 0; // time of the last try
  /** @param {string} text */
  const say = (text) => {
    const message = byId('jvMoodMsg');
    if (message) message.textContent = text; // no settings panel: nobody asks for the tones there
  };

  /** @param {RequestInit} options  @returns {Promise<{tones?: Partial<Record<Mood, string>>, saved?: boolean}>} */
  async function requestTones(options) {
    const response = await fetch(TONES_URL, options);
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const answer = await response.json();
    tones = answer.tones || {};
    return answer;
  }

  function showTones() {
    for (const mood of MOODS) {
      const input = byId('jvTone_' + mood);
      if (input && document.activeElement !== input) input.value = tones[mood] || '';
    }
  }

  /** @param {?Partial<Record<Mood, string>>} changed  null = the default tones */
  async function saveTones(changed) {
    try {
      const body = JSON.stringify({ tones: changed });
      await requestTones({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      showTones();
      say('SAVED IN SOUL.md');
    } catch (error) {
      console.warn('mood tones: ' + error.message);
      say('NOT SAVED: ' + (error instanceof TypeError ? 'the Jarvis server did not answer' : error.message));
    }
  }

  async function loadTones() {
    try {
      await requestTones({ cache: 'no-store' });
      showTones();
      say('Saved in SOUL.md, used from the next question');
    } catch {
      say('Waiting for the Jarvis server...');
    }
  }

  /* for the chat line; read again with every spoken question, because SOUL.md can be edited by hand */
  async function refreshTones() {
    tonesRead = Date.now();
    try {
      const { saved } = await requestTones({ cache: 'no-store' });
      if (settings.qm && saved === false) await saveTones(tones); // switched on, but SOUL.md has no mood rules yet
    } catch {
      /* server not up yet: the timer below tries again */
    }
  }

  /* ---------- hearing ---------- */
  /** @param {?{mood: Mood, score?: number}} message  @returns {?HeardMood} */
  function heardMood(message) {
    if (!settings.qm || !message || !MOODS.includes(message.mood)) return null;
    refreshTones();
    return { mood: message.mood, score: Number(message.score) || 0 };
  }

  /** Recorded voice: the browser recorded the clip, the engine only listens to it.
   *  @param {Blob} clip  @returns {Promise<?HeardMood>} */
  async function moodOfClip(clip) {
    if (!settings.qm || engine.status !== 'ready') return null;
    try {
      const options = { method: 'POST', body: clip, signal: AbortSignal.timeout(1500) };
      const response = await fetch(JarvisHud.voiceUrl('/mood'), options);
      return response.ok ? heardMood(await response.json()) : null;
    } catch {
      return null; // no mood: the question still goes out
    }
  }

  /* fear and sadness sound the same to the model (2026-12-21: real and acted fear came back as sad, 80-100%), so clear words
     decide */
  const FEAR_WORDS =
    /(?<![\p{L}])(worried|worrying|afraid|scared|frightened|terrified|anxious|nervous|panicking|fear|angst|besorgt|sorgen?|ängstlich|nervös|panik|fürchte|befürchte)(?![\p{L}])/giu;
  const NEGATED =
    /(?<![\p{L}])(not|no|never|without|nothing|nobody|\p{L}+n['’]t|nicht|kein\p{L}*|nie|ohne)(?:\s+[\p{L}'’]+){0,2}\s*$/iu;
  const POLITE_AFRAID = /^\s+(that|so|not|we|you|i|it|there)(?![\p{L}])/iu; // "I'm afraid that ..." is no fear

  /** @param {string} text */
  function saysFear(text) {
    return [...String(text || '').matchAll(FEAR_WORDS)].some(({ 0: word, index }) => {
      const polite = /^afraid$/i.test(word) && POLITE_AFRAID.test(text.slice(index + word.length));
      return !polite && !NEGATED.test(text.slice(0, index));
    });
  }

  /** @param {Mood} mood */
  const replyTone = (mood) => (tones[mood] ? '  -  REPLY  ' + tones[mood].replace(/^your (?=normal tone)/i, '') : '');

  /** @param {string} text */
  function showInChat(text) {
    if (settings.qm_show) add('sys', 'MOOD  ' + text);
  }

  /** @param {Mood} mood  @returns {MoodUse} */
  const useMood = (mood) => ({
    tag: '[mood: ' + mood + '] ',
    voiceStyle: (settings.qm && settings.qm_voice && VOICE_STYLES[mood]) || '',
  });

  /** For a spoken question.  @param {string} text  @param {?HeardMood} [heard]  @returns {MoodUse} */
  function moodForQuestion(text, heard) {
    if (!heard) return NO_MOOD;
    const { mood, score } = heard;
    const percent = Math.round(score * 100) + '%';
    if (['sad', 'neutral', 'other', 'unknown'].includes(mood) && saysFear(text)) {
      showInChat('fearful  (from your words; voice: ' + mood + ' ' + percent + ')' + replyTone('fearful'));
      return useMood('fearful');
    }
    const isMood = mood !== 'other' && mood !== 'unknown';
    const tooUnsure = isMood && score * 100 < settings.qm_min;
    showInChat(mood + '  ' + percent + (tooUnsure ? '  (too unsure, not used)' : replyTone(mood)));
    return tooUnsure ? NO_MOOD : useMood(mood);
  }

  window.jvMoodHeard = heardMood;
  window.jvMoodClip = moodOfClip;
  window.jvMoodTag = moodForQuestion;
  /** @param {{status?: string, msg?: string}} message */
  window.jvMoodMsg = ({ status = '', msg }) => {
    engine = { status, message: msg || '' };
    showStatus();
  };

  /* ---------- settings ---------- */
  const css = `
#jvMood .jvtone{grid-template-columns:150px 1fr}
#jvMoodG{display:grid;grid-template-columns:1fr 1fr;column-gap:22px}
#jvMoodMore{display:contents}
#jvTones{grid-column:1/-1}
#jvMood .jvc{grid-template-columns:1fr 44px 24px;gap:8px;margin:3px 0}
#jvMood .jvc label{white-space:nowrap}
#jvMoodSt{float:right;margin:0;letter-spacing:.06em}
#jvMoodSt.bad{color:#ff9a3d;opacity:.9}
#jvMoodSt.ok{color:#8fe6b8;opacity:.9}`;

  /** @param {string} label  @param {keyof HudSettings} key */
  const toggleCell = (label, key) =>
    `<div class="jvrow jvc"><label>${label}</label><div class="jvtg" data-k="${key}"></div><span class="val"></span></div>`;
  /** @param {Mood} mood */
  const toneRow = (mood) =>
    `<div class="jvrow jvtone"><label>${mood.toUpperCase()}</label>` +
    `<input type="text" maxlength="200" id="jvTone_${mood}"></div>`;
  /** @param {SettingsPanel} panel */
  const sectionHtml = ({ row, hint, slider }) =>
    '<h2>MOOD<span class="jvhint" id="jvMoodSt"></span></h2><div id="jvMoodG">' +
    toggleCell('READ MY MOOD', 'qm') +
    '<div id="jvMoodMore"><div title="One line in the chat per spoken question: mood and reply style">' +
    toggleCell('SHOW IN CHAT', 'qm_show') +
    '</div><div id="jvMoodVr">' +
    toggleCell('VOICE FOLLOWS', 'qm_voice') +
    '</div><div class="jvrow jvc" id="jvToneB" style="cursor:pointer"><label>TONES, CERTAINTY</label><span></span>' +
    '<span class="val">\u25B8</span></div><div id="jvTones" style="display:none">' +
    row('MINIMUM CERTAINTY', slider('qm_min', 30, 95, '%')) +
    hint('Below this the mood is ignored') +
    MOODS.map(toneRow).join('') +
    '<div class="jvrow jvtone"><label></label><div class="jvseg"><button id="jvToneDef">DEFAULT TONES</button></div></div>' +
    '<div class="jvhint" id="jvMoodMsg"></div></div></div></div>';

  function showStatus() {
    const label = byId('jvMoodSt');
    if (!label) return;
    const on = settings.qm;
    /** @type {Record<string, string>} */
    const texts = {
      ready: 'LISTENING FOR YOUR MOOD',
      loading: 'LOADING (FIRST TIME: 2 GB DOWNLOAD)',
      error: 'NOT WORKING: ' + engine.message,
    };
    label.textContent = on
      ? texts[engine.status] || 'VOICE ENGINE STARTING / OFFLINE'
      : 'Angry, sad, happy ... in any language \u00b7 0.9 GB GPU';
    label.classList.toggle('ok', on && engine.status === 'ready');
    label.classList.toggle('bad', on && engine.status !== 'ready');
    byId('jvMoodMore').style.display = on ? '' : 'none';
    const canFollow = Boolean(window.jvQvKind) && window.jvQvKind() === 'custom' && settings.qv_style === 'neutral';
    const follows = byId('jvMoodVr');
    follows.style.opacity = canFollow ? '' : '.35';
    follows.title = canFollow
      ? 'His voice gets softer, livelier ... with your mood'
      : 'Only with VOICE = RYAN or AIDEN and STYLE = NEUTRAL. Other voices change the words only';
  }

  function build() {
    const panel = window.JarvisPanel;
    JarvisHud.addStyleSheet(css);
    const section = JarvisHud.newElement('div', 'jvsec');
    section.id = 'jvMood';
    section.innerHTML = sectionHtml(panel);
    byId('jvVoice').after(section);
    panel.bindControls(section);
    panel.renderControls(section);
    byId('jvToneB').onclick = () => {
      if (panel.toggleFold(byId('jvToneB'), byId('jvTones'))) loadTones();
    };
    for (const mood of MOODS) {
      byId('jvTone_' + mood).onchange = (event) => saveTones({ [mood]: event.target.value.trim() });
    }
    byId('jvToneDef').onclick = () => saveTones(null);
    JarvisSettings.onChange(showStatus);
    showStatus();
  }
  if (window.JarvisPanel) build(); // else hud-settings.js failed: the mood works, without its settings

  window.startMood = () => {
    // the engine can tell its voices late, and the server starts after the HUD
    setInterval(() => {
      showStatus();
      if (settings.qm && !Object.keys(tones).length && Date.now() - tonesRead > 5000) refreshTones();
    }, 1000);
  };
})();
