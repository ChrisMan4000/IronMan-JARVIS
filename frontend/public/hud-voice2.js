/* The client of the optional live voice engine (tools\voice-engine, ws://127.0.0.1:8767, NVIDIA only). It works together with
   hud-voice.js, which owns the state of the voice and has the recorded voice; this file is its backend while the engine is there.
   With ENGINE = QWEN LIVE in the settings the engine is the HUD's ears and mouth: it hears you (echo cancelled, you can talk over
   Jarvis), the HUD brain answers as before (shortcuts, tools, chat log), and the engine speaks the answer. Jarvis has one voice
   only: with the engine chosen, the settings offer no way back to Chatterbox, and Chatterbox does not stand in while the engine
   is offline. PCs that never had the engine (remembered in localStorage) use the recorded voice and do not see the ENGINE switch.
   The settings are in hud-voice-settings.js.
   Over the gateway (phone, port 8443) the engine's ears and mouth are the phone's: the same socket also carries the sound
   (/voice/phone, hud-phone-audio.js). The phone's own echo canceller runs first, so you can talk over Jarvis there too.

   Messages to the engine:   settings {settings}, on, off, say {id, text, lang, mood_style}, stop, and the phone's sound
   Messages from the engine: lvl {mic, out} loudness, spec {src: mic|out, db} loudness per frequency band, hello {voices, styles},
     voices {voices}, voice {ok, msg} a voice was loaded, state {state}, hearing {on}, heard {text, lang, mood}, stopword,
     said {id, interrupted}, mood_status {status, msg}, and for the phone flush, pause, play and sound */
/* exported liveVoice */
/** @typedef {{id: string, label: string, desc: string, kind: 'design'|'custom'|'clone'}} EngineVoice */
/** @typedef {{type: string, status?: string, msg?: string, [field: string]: any}} EngineMessage  the fields per type are listed above */
/**
 * What hud-voice-settings.js needs of the engine.
 * @typedef {object} LiveVoice
 * @property {() => boolean} isOnline  @property {() => boolean} isKnownHere  online now, or once on this PC
 * @property {() => string} message  about loading a voice, '' = nothing to say
 * @property {() => readonly EngineVoice[]} voices  @property {(voice: EngineVoice) => void} addVoice
 * @property {() => ?EngineVoice['kind']} chosenKind  @property {() => readonly string[]} styles
 * @property {() => void} engineChosen  the live voice was chosen in the settings, maybe while the voice is on
 * @property {(listener: () => void) => void} onChange  @property {(listener: () => void) => void} onVoices  new list
 */
/** @type {LiveVoice} */
const liveVoice = (function () {
  'use strict';
  const settings = window.HUDS;
  const ON_PHONE = JarvisHud.overGateway;
  const SOCKET_URL = ON_PHONE ? 'wss://' + location.host + '/voice/phone' : 'ws://127.0.0.1:8767/ws';
  const RECONNECT_MS = ON_PHONE ? 1500 : 3000;
  const ANSWER_TIMEOUT_MS = 180000;
  const SEEN_KEY = 'jvQvSeen';

  /** @type {?WebSocket} */
  let socket = null;
  let engineOnline = false;
  /** @type {EngineVoice[]} */
  let voices = [];
  /** @type {string[]} */
  let styles = [];
  let voiceMessage = ''; // LOADING VOICE... or an error
  let busy = false; // an answer to heard text is on its way
  /** @type {{text: string, mood: ?HeardMood}[]} waiting for their answer */
  const heardTexts = [];
  /** @type {Map<number, (interrupted: boolean) => void>} by the id of the `say` message */
  const answersSpoken = new Map();
  let lastAnswerId = 0;
  /** @type {(() => void)[]} */
  const changeListeners = [];
  /** @type {(() => void)[]} */
  const voiceListListeners = [];

  const seenOnThisPc = () => Boolean(JarvisHud.readStorage(SEEN_KEY));
  const isActive = () => Boolean(settings.qv && engineOnline && !phoneSound.impossible);
  const connected = () => socket !== null && socket.readyState === 1;
  const notifyChange = () => changeListeners.forEach((listener) => listener());
  const notifyVoiceList = () => voiceListListeners.forEach((listener) => listener());
  /** @param {EngineMessage} message */
  function send(message) {
    if (connected()) socket.send(JSON.stringify(message));
  }

  /* ---------- settings sent to the engine ---------- */
  /** @type {Record<HudSettings['qv_speed'], number>} */
  const SPEED_CHUNK = { FAST: 4, BAL: 8, QUALITY: 12 };
  /** ms of speech, times louder than the echo  @type {Record<HudSettings['qv_sens'], [number, number]>} */
  const INTERRUPT = { LOW: [400, 3], MED: [250, 2], HIGH: [150, 1.5] };
  let lastSettings = '';
  let lastVoice = '';

  function engineSettings() {
    const [bargeMs, echo] = INTERRUPT[settings.qv_sens] || INTERRUPT.MED;
    return {
      style: settings.qv_style,
      style_text: settings.qv_style_text,
      temperature: settings.qv_temp,
      chunk: SPEED_CHUNK[settings.qv_speed] || SPEED_CHUNK.BAL,
      barge_ms: bargeMs,
      echo,
      stop_words: settings.qv_stop,
      volume: settings.vol,
      mood: settings.qm,
    };
  }

  /* sends the settings when something changed; the voice only when it is another one, because the engine loads it again */
  function pushSettings(forceVoice = false) {
    if (!engineOnline) return;
    const voiceChanged = forceVoice || settings.qv_voice !== lastVoice;
    /** @type {ReturnType<typeof engineSettings> & {voice?: string}} */
    const values = engineSettings();
    const text = JSON.stringify(values);
    if (!voiceChanged && text === lastSettings) return;
    lastSettings = text;
    if (voiceChanged) {
      lastVoice = settings.qv_voice;
      values.voice = settings.qv_voice;
    }
    send({ type: 'settings', settings: values });
  }

  /* ---------- phone: microphone and speaker of this page ---------- */
  const phoneSound = {
    impossible: false, // this browser cannot do it: the recorded voice stays
    /** @type {?AudioWorkletNode} of hud-phone-audio.js */
    node: null,
    /** @type {?MediaStreamAudioSourceNode} the microphone, connected to the node */
    source: null,
    /** @type {?AnalyserNode} */
    micAnalyser: null,
    /** @type {?AnalyserNode} */
    voiceAnalyser: null,
  };
  /** @param {'flush'|'pause'|'play'|ArrayBuffer} message */
  const tellPhone = (message) => {
    if (phoneSound.node) phoneSound.node.port.postMessage(message);
  };

  /** @param {AudioContext} context */
  async function createPhoneNode(context) {
    await context.audioWorklet.addModule('hud-phone-audio.js');
    if (phoneSound.node) return; // a second call was faster
    const node = new AudioWorkletNode(context, 'jv-phone', { outputChannelCount: [1] });
    const analyser = () => Object.assign(context.createAnalyser(), { fftSize: 1024 });
    node.port.onmessage = (event) => {
      if (voiceOn && isActive() && connected()) socket.send(event.data);
    };
    phoneSound.node = node;
    phoneSound.micAnalyser = analyser();
    phoneSound.voiceAnalyser = analyser();
    node.connect(phoneSound.voiceAnalyser);
    phoneSound.voiceAnalyser.connect(context.destination);
  }

  /** @returns {Promise<boolean>} true = the sound goes to and comes from the engine */
  async function connectPhoneSound() {
    if (!phoneSound.node) {
      try {
        const context = ensureAudioContext();
        if (context.state !== 'running') context.resume();
        await createPhoneNode(context);
      } catch (error) {
        phoneSound.impossible = true;
        phoneSound.node = null;
        add('sys', 'LIVE VOICE NOT POSSIBLE HERE: ' + error.message);
        return false;
      }
    }
    if (audioContext.state !== 'running') audioContext.resume();
    const stream = await requestMicrophone();
    if (phoneSound.source && phoneSound.source.mediaStream === stream) return true;
    if (phoneSound.source) phoneSound.source.disconnect();
    phoneSound.source = audioContext.createMediaStreamSource(stream);
    phoneSound.source.connect(phoneSound.micAnalyser);
    phoneSound.source.connect(phoneSound.node);
    return true;
  }

  function startPhoneSound() {
    // refused: asked again when the voice is switched on
    requestMicrophone().then(
      () => {
        if (!voiceOn) muteMicrophone();
      },
      () => {},
    );
    // iOS stops sound and socket in the background
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      if (audioContext && audioContext.state !== 'running') audioContext.resume();
      if (voiceOn && phoneSound.source && isActive()) listen();
    });
  }

  /* ---------- what the ring and the audio box show ---------- */
  /* The PC's microphone belongs to the engine, so the page has no real analysers. These imitate the parts of AnalyserNode the
     HUD reads, fed by the engine's loudness; bands() gives the real loudness per frequency for hud-terrain.js. */
  const loudness = { mic: 0, out: 0 };
  /** @type {{mic: ?number[], out: ?number[], time: number}} */
  const spectrum = { mic: null, out: null, time: 0 };
  /** @param {'mic'|'out'} channel  @returns {SoundSource} */
  function levelAnalyser(channel) {
    const wave = (/** @type {number} */ i) => {
      const height = Math.min(1, loudness[channel] * 6) * (0.6 + 0.4 * Math.random());
      return height * Math.sin(i * 0.3 + performance.now() / 40);
    };
    return {
      frequencyBinCount: 128,
      fftSize: 256,
      getByteFrequencyData(bins) {
        const level = 255 * Math.min(1, loudness[channel] * 9);
        for (let i = 0; i < bins.length; i++) {
          bins[i] = Math.min(255, level * (1 - i / bins.length) * (0.75 + 0.5 * Math.random()));
        }
      },
      getFloatTimeDomainData(samples) {
        for (let i = 0; i < samples.length; i++) samples[i] = wave(i);
      },
      getByteTimeDomainData(samples) {
        for (let i = 0; i < samples.length; i++) samples[i] = 128 + 127 * wave(i);
      },
      bands: () => (performance.now() - spectrum.time < 250 ? spectrum[channel] : null),
    };
  }
  const engineMic = levelAnalyser('mic');
  const engineOutput = levelAnalyser('out');

  /* ---------- connection ---------- */
  function connect() {
    try {
      socket = new WebSocket(SOCKET_URL);
    } catch {
      setTimeout(connect, 3000); // address refused, e.g. blocked by the browser: try again
      return;
    }
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => {
      engineOnline = true;
      JarvisHud.writeStorage(SEEN_KEY, '1');
      notifyChange();
    };
    socket.onclose = () => {
      engineOnline = false;
      socket = null;
      if (window.jvMoodMsg) window.jvMoodMsg({ status: 'offline' });
      notifyChange();
      const waiting = [...answersSpoken.values()];
      answersSpoken.clear();
      waiting.forEach((resolve) => resolve(true));
      tellPhone('flush');
      setTimeout(connect, RECONNECT_MS);
    };
    socket.onmessage = ({ data }) => {
      if (typeof data !== 'string') {
        if (isActive()) tellPhone(data);
        return;
      }
      let message;
      try {
        message = JSON.parse(data);
      } catch {
        return; // not a message of this engine version
      }
      handleEngineMessage(message);
    };
  }

  /** messages that count even while the recorded voice is chosen  @type {Record<string, (message: EngineMessage) => void>} */
  const statusMessages = {
    lvl(message) {
      loudness.mic = message.mic;
      loudness.out = message.out;
    },
    spec(message) {
      spectrum[message.src] = message.db;
      spectrum.time = performance.now();
    },
    mood_status(message) {
      if (window.jvMoodMsg) window.jvMoodMsg(message);
    },
    hello(message) {
      if (message.voices && message.voices.length) voices = message.voices;
      styles = message.styles || styles;
      notifyVoiceList();
      lastSettings = '';
      pushSettings(true);
      if (settings.qv && voiceOn) {
        if (!ON_PHONE) send({ type: 'on' });
        else if (phoneSound.source) listen();
      }
      notifyChange();
    },
    voices(message) {
      voices = message.voices || voices;
      notifyVoiceList();
      notifyChange();
    },
    voice(message) {
      voiceMessage = message.ok ? '' : 'LOADING VOICE...';
      if (message.ok === false) voiceMessage = 'VOICE ERROR: ' + message.msg;
      notifyChange();
    },
    flush: () => tellPhone('flush'),
    pause: () => tellPhone('pause'),
    play: () => tellPhone('play'),
  };
  /** @type {Record<string, (message: EngineMessage) => void>} */
  const talkMessages = {
    said({ id, interrupted: wasInterrupted }) {
      const resolve = answersSpoken.get(id);
      answersSpoken.delete(id);
      if (resolve) resolve(wasInterrupted);
    },
    state({ state }) {
      if (!voiceOn) return;
      const known = state === 'speaking' || (!busy && (state === 'thinking' || state === 'listening'));
      if (known) setVoiceState(state);
    },
    // you talk over Jarvis: show your voice at once, back to his when it was only echo
    hearing({ on }) {
      if (!voiceOn) return;
      if (on) setVoiceState('listening');
      else if (voiceState === 'listening' && answersSpoken.size) setVoiceState('speaking');
    },
    stopword: () => add('sys', '(stopped)'),
    heard({ text, lang, mood }) {
      if (!voiceOn) return;
      rememberSpokenLanguage(lang);
      heardTexts.push({ text, mood });
      answerHeardTexts();
    },
  };
  /** @param {EngineMessage} message */
  function handleEngineMessage(message) {
    if (Object.hasOwn(statusMessages, message.type)) statusMessages[message.type](message);
    else if (isActive() && Object.hasOwn(talkMessages, message.type)) talkMessages[message.type](message);
  }

  /* askSafely is the HUD's normal path: shortcuts, tools, chat log, then speak() */
  async function answerHeardTexts() {
    if (busy) return;
    busy = true;
    try {
      while (heardTexts.length && voiceOn) {
        const { text, mood } = heardTexts.shift();
        await askSafely(text, window.jvMoodHeard ? window.jvMoodHeard(mood) : null);
      }
    } finally {
      busy = false;
      if (voiceOn && isActive()) setVoiceState('listening');
    }
  }

  /* ---------- the backend for hud-voice.js ---------- */
  /** @returns {Promise<boolean>} false = the recorded voice takes over */
  async function listenLive() {
    if (ON_PHONE) {
      try {
        if (!(await connectPhoneSound())) return false;
      } catch (error) {
        microphoneFailed(error);
        return true;
      }
      if (!voiceOn) {
        muteMicrophone();
        return true;
      }
      if (busy) {
        send({ type: 'on' }); // connected again in the middle of an answer
        return true;
      }
    }
    setAnalysers(phoneSound.micAnalyser || engineMic, phoneSound.voiceAnalyser || engineOutput);
    setVoiceState('listening');
    send({ type: 'on' });
    return true;
  }

  /** @param {string} text  @param {string} [moodStyle]
   *  @returns {Promise<?{interrupted: boolean}>} null = the recorded voice takes over */
  async function speakLive(text, moodStyle) {
    // 2026-12-20: Qwen chosen = no Chatterbox stand-in while the engine starts or is offline (one voice only)
    if (settings.qv && !ON_PHONE && !engineOnline && seenOnThisPc()) return { interrupted: false };
    if (!isActive() || (ON_PHONE && !phoneSound.source)) return null;
    const spoken = cleanForSpeech(text);
    if (!voiceOn || !spoken) return { interrupted: false };
    const id = ++lastAnswerId;
    setAnalysers(null, phoneSound.voiceAnalyser || engineOutput);
    /** @type {Promise<boolean>} */
    const finished = new Promise((resolve) => {
      answersSpoken.set(id, resolve);
      setTimeout(() => answersSpoken.delete(id) && resolve(false), ANSWER_TIMEOUT_MS);
    });
    send({ type: 'say', id, text: spoken, lang: spokenLanguage(spoken), mood_style: moodStyle || '' });
    return { interrupted: await finished };
  }

  function stopSpeaking() {
    tellPhone('flush');
    send({ type: 'stop' });
  }

  window.jvVoice.setBackend({
    active: isActive,
    listen: listenLive,
    speak: speakLive,
    stop: stopSpeaking,
    ask(text) {
      heardTexts.push({ text, mood: null });
      answerHeardTexts();
    },
  });
  window.jvVoice.onChange((on) => {
    if (on) return;
    send({ type: 'off' });
    tellPhone('flush');
    muteMicrophone();
  });

  function engineChosen() {
    if (!voiceOn || ON_PHONE || !engineOnline) return; // on the phone the next listen() takes the live voice
    setAnalysers(engineMic, null);
    send({ type: 'on' });
    setVoiceState('listening');
  }

  const chosenVoice = () => voices.find((voice) => voice.id === settings.qv_voice);
  const chosenKind = () => (chosenVoice() || {}).kind || null;
  window.jvQvLive = () => Boolean(settings.qv && engineOnline);
  window.jvQvKind = () => (window.jvQvLive() ? chosenKind() : null);

  JarvisSettings.onChange(() => {
    pushSettings();
    notifyChange();
  });

  window.startLiveVoice = () => {
    if (ON_PHONE) startPhoneSound();
    connect();
  };

  return {
    engineChosen,
    chosenKind,
    isOnline: () => engineOnline,
    isKnownHere: () => engineOnline || seenOnThisPc(),
    message: () => voiceMessage,
    voices: () => voices,
    addVoice(voice) {
      if (voices.some(({ id }) => id === voice.id)) return;
      voices.push(voice);
      notifyVoiceList();
    },
    styles: () => styles,
    onChange: (listener) => changeListeners.push(listener),
    onVoices: (listener) => voiceListListeners.push(listener),
  };
})();
