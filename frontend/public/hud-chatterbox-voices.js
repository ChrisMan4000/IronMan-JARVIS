/* The voices of Chatterbox in the settings panel (hud-settings.js): a card for each, with a sample to listen to. The main voices
   are in the VOICE section, the others and your own clips in the CHATTERBOX fold-out. */
/* exported startChatterboxVoices */
window.startChatterboxVoices = (() => {
  'use strict';
  /** @typedef {{id: string, label?: string, desc?: string, group?: string, sample?: boolean}} ChatterboxVoice */
  const RETRY_MS = 3000;
  const settings = window.HUDS;
  const byId = (/** @type {string} */ id) => document.getElementById(id);
  const { newElement } = JarvisHud;
  /** @type {?{audio: HTMLAudioElement, card: HTMLElement}} the voice sample that is heard now */
  let playing = null;

  /** @param {HTMLElement} card  @param {boolean} isPlaying */
  function showPlaying(card, isPlaying) {
    card.classList.toggle('playing', isPlaying);
    const button = card.querySelector('.jvplay');
    button.classList.toggle('on', isPlaying);
    button.firstElementChild.innerHTML = isPlaying ? '&#9632;' : '&#9654;';
  }

  function stopSample() {
    if (!playing) return;
    playing.audio.pause();
    showPlaying(playing.card, false);
    playing = null;
  }

  /** @param {HTMLElement} card  @param {string} voiceId */
  async function playSample(card, voiceId) {
    const audio = new Audio('/v1/speech/voice-sample/' + encodeURIComponent(voiceId));
    audio.volume = settings.vol / 100;
    audio.onended = stopSample;
    playing = { audio, card };
    showPlaying(card, true);
    try {
      await audio.play();
    } catch (error) {
      if (playing && playing.audio === audio) stopSample();
      if (error.name === 'AbortError') return; // stopped by a click before it started
      console.warn('voice sample: ' + error.message);
    }
  }

  /** @param {ChatterboxVoice} voice */
  function voiceCard(voice) {
    const card = newElement('div', 'jvv jvrug');
    card.dataset.id = voice.id;
    card.innerHTML = '<button class="jvplay"' + (voice.sample ? '' : ' disabled style="opacity:.3"') +
      '><span>&#9654;</span></button><div><div class="jvvn"></div><div class="jvvd"></div>' +
      '<div class="jvwave">' + '<i></i>'.repeat(24) + '</div></div><span class="jvbadge">SELECT</span>';
    card.querySelector('.jvvn').textContent = voice.label || voice.id.toUpperCase();
    card.querySelector('.jvvd').textContent = voice.desc || '';
    /** @type {NodeListOf<HTMLElement>} */ (card.querySelectorAll('.jvwave i')).forEach((bar) => {
      bar.style.animationDelay = Math.random() * 0.45 + 's';
    });
    /** @type {HTMLElement} */ (card.querySelector('.jvplay')).onclick = (event) => {
      event.stopPropagation();
      const wasPlaying = playing && playing.card === card;
      stopSample();
      if (!wasPlaying && voice.sample) playSample(card, voice.id);
    };
    card.onclick = () => JarvisSettings.set('voice', voice.id);
    return card;
  }

  function showSelected() {
    /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.jvv[data-id]')).forEach((card) => {
      const isActive = card.dataset.id === settings.voice;
      card.classList.toggle('sel', isActive);
      card.querySelector('.jvbadge').textContent = isActive ? 'ACTIVE' : 'SELECT';
    });
    const activeName = document.querySelector('#jvFly .jvv.sel .jvvn');
    byId('jvCb').classList.toggle('sel', Boolean(activeName));
    byId('jvCbSub').textContent = activeName ? 'Active: ' + activeName.textContent : 'More voices · male and female';
  }

  /** @param {ChatterboxVoice[]} voices */
  function showVoices(voices) {
    const cardsOf = (/** @type {string} */ group) => voices.filter((voice) => voice.group === group).map(voiceCard);
    const ownClips = voices.filter((voice) => voice.group !== 'main' && voice.group !== 'chatterbox');
    ownClips.push({ id: 'default', label: 'BUILT-IN', desc: 'Chatterbox own voice', sample: true });
    const title = newElement('h2', '', 'OWN CLIPS');
    title.style.margin = '10px 0 8px';
    byId('jvMain').replaceChildren(...cardsOf('main'));
    byId('jvCbList').replaceChildren(...cardsOf('chatterbox'));
    byId('jvOwn').replaceChildren(title, ...ownClips.map(voiceCard));
    showSelected();
    requestAnimationFrame(panelFrame.drawAll);
  }

  async function loadVoices() {
    let answer;
    try {
      const response = await fetch('/v1/speech/voices');
      if (!response.ok) throw new Error('HTTP ' + response.status);
      answer = await response.json();
    } catch {
      byId('jvMain').textContent = 'Voice list: waiting for the server...';
      setTimeout(loadVoices, RETRY_MS);
      return;
    }
    showVoices(answer.voices || []);
  }

  JarvisSettings.onChange(showSelected);
  window.JarvisPanel.onClose(stopSample);
  return () => {
    showSelected();
    loadVoices();
  };
})();
