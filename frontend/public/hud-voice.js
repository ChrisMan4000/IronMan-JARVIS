/* The voice of the HUD: whether it is on, what it is doing, and the recorded path (record a sentence, transcribe it, play
   the answer sentence by sentence). A live engine (hud-voice2.js, the client of the voice engine) can take over listening and
   speaking: it registers itself as backend and is asked first. Other scripts read the variables below, but change them only
   through the functions here. */
/* exported voiceLevelSource, startVoice, setAnalysers, askAfterTurn, speak, muteMicrophone, closeMicrophone, listMicrophones,
   recentSpokenLanguage, startVoiceControls */
let voiceOn = false;
/** @type {VoiceState} */
let voiceState = 'idle';
/** @type {?AudioContext} */
let audioContext = null;
/** @type {?SoundSource} the sound the ring and the audio box show while listening */
let micAnalyser = null;
/** @type {?SoundSource} ... and while speaking */
let voiceAnalyser = null;
/** @type {?MediaRecorder} */
let recorder = null;
/** @type {?{stop: () => void}} there while an answer is spoken */
let player = null;
let interrupted = false; // the answer being spoken was cut off
/** @type {?string} typed while Jarvis was listening or speaking: answered next */
let pendingText = null;
/** @type {?VoiceBackend} the live engine, see hud-shared.js */
let liveBackend = null;

const SPEECH_THRESHOLD = 0.02; // loudness that counts as speech
const SILENCE_MS = 900; // this much silence after speech ends the sentence
const NO_SPEECH_MS = 10000; // start a new recording when nobody spoke for this long
const BARGE_IN_LEVEL = 0.006; // loudness that is checked for a stop word while Jarvis speaks
/** @type {((on: boolean) => void)[]} */
const voiceListeners = [];

/** @param {VoiceState} state */
function setVoiceState(state) {
  voiceState = state;
}

/** @param {boolean} on */
function setVoiceOn(on) {
  voiceOn = on;
  voiceListeners.forEach((listener) => listener(on));
}

/** null: as before  @param {?SoundSource} mic  @param {?SoundSource} voice */
function setAnalysers(mic, voice) {
  if (mic) micAnalyser = mic;
  if (voice) voiceAnalyser = voice;
}

function ensureAudioContext() {
  audioContext = audioContext || new AudioContext();
  return audioContext;
}

/** @returns {?SoundSource} the sound to show now */
function voiceLevelSource() {
  if (voiceState === 'listening') return micAnalyser;
  return voiceState === 'speaking' ? voiceAnalyser : null;
}

function stopRecording() {
  if (recorder && recorder.state === 'recording') recorder.stop();
}

function stopPlayer() {
  if (player) player.stop();
}

function interruptSpeech() {
  interrupted = true;
  stopPlayer();
}

function startVoice() {
  ensureAudioContext();
  setVoiceOn(true);
  listen();
}

function stopVoice() {
  voiceOn = false; // first, so that nothing restarts while recording and playback stop
  stopRecording();
  stopPlayer();
  setVoiceState('idle');
  setVoiceOn(false);
}

function toggleVoice() {
  if (voiceOn) stopVoice();
  else startVoice();
}

function continueListening() {
  if (voiceOn) listen();
  else setVoiceState('idle');
}

/** A typed question while Jarvis listens or speaks: ends that turn, then it is answered.  @param {string} text */
function askAfterTurn(text) {
  const speaking = voiceState === 'speaking';
  if (liveBackend && liveBackend.active()) {
    if (speaking) interruptSpeech();
    liveBackend.ask(text);
    return;
  }
  pendingText = text;
  if (speaking) interruptSpeech();
  else stopRecording();
}

/** For hud-voice2.js, hud-talk.js and optional local pages.
 * @typedef {{toggle: () => void, isOn: () => boolean, onChange: (listener: (on: boolean) => void) => void,
 *   setBackend: (backend: VoiceBackend) => void}} VoiceControl */
/** @type {VoiceControl} */
window.jvVoice = {
  toggle: toggleVoice,
  isOn: () => voiceOn,
  onChange(listener) {
    voiceListeners.push(listener);
  },
  setBackend(backend) {
    liveBackend = backend;
  },
};

/* ---------- microphone ---------- */
/* On this PC every caller opens a microphone of its own and closes it with releaseMicrophone. Over the gateway (phone) all
   callers share one: iOS forgets the permission of a Home Screen app when the app closes, and asks again when no microphone was
   open for a while. So that one stays open while the page is open, muted when the voice is off; only closeMicrophone ends it. */
const ECHO_CANCELLED = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
/** @type {?MediaStream} */
let sharedMicrophone = null;
/** @type {?Promise<MediaStream>} while the browser asks */
let sharedMicrophoneOpening = null;

const chosenMicrophone = () => window.HUDS.mic || undefined;
/** @param {MediaStream} stream */
const stopTracks = (stream) => stream.getTracks().forEach((track) => track.stop());

async function requestSharedMicrophone() {
  if (!sharedMicrophone || sharedMicrophone.getAudioTracks()[0].readyState !== 'live') {
    sharedMicrophoneOpening ??= navigator.mediaDevices
      .getUserMedia({ audio: { deviceId: chosenMicrophone(), ...ECHO_CANCELLED } })
      .finally(() => {
        sharedMicrophoneOpening = null;
      });
    sharedMicrophone = await sharedMicrophoneOpening;
  }
  sharedMicrophone.getAudioTracks()[0].enabled = true;
  return sharedMicrophone;
}

/** @param {boolean|MediaTrackConstraints} [audio]  for a microphone on this PC  @returns {Promise<MediaStream>} */
async function requestMicrophone(audio = true) {
  return JarvisHud.overGateway ? requestSharedMicrophone() : navigator.mediaDevices.getUserMedia({ audio });
}

/** @param {MediaStream} stream */
function releaseMicrophone(stream) {
  if (!JarvisHud.overGateway) stopTracks(stream);
}

function muteMicrophone() {
  if (sharedMicrophone) sharedMicrophone.getAudioTracks()[0].enabled = false;
}

function closeMicrophone() {
  if (sharedMicrophone) stopTracks(sharedMicrophone);
  sharedMicrophone = null;
}

/** @returns {Promise<MediaDeviceInfo[]>} */
async function listMicrophones() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return []; // page without https
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((device) => device.kind === 'audioinput');
}

/** A browser that clears site data gives every microphone a new id: finds the saved one by its name again.
 *  @returns {Promise<boolean>} true = found under a new id, which is saved now */
async function findMicrophoneAgain() {
  const { mic, mic_label: name } = window.HUDS;
  if (!mic || !name) return false;
  try {
    const microphones = await listMicrophones();
    if (microphones.some((device) => device.deviceId === mic)) return false;
    const sameName = microphones.find((device) => device.label === name);
    if (!sameName) return false;
    JarvisSettings.set('mic', sameName.deviceId);
    return true;
  } catch (error) {
    console.warn('microphone list: ' + error.message);
    return false;
  }
}

/* ---------- hear a sentence ---------- */
/** @param {Float32Array} samples */
const rootMeanSquare = (samples) => Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);

async function openChosenMicrophone() {
  const open = () => {
    const deviceId = chosenMicrophone();
    return requestMicrophone(deviceId ? { deviceId } : true);
  };
  const stream = await open();
  if (!(await findMicrophoneAgain())) return stream;
  releaseMicrophone(stream);
  return open();
}

/** Reports it in the chat log; the voice is off then.  @param {Error} error */
function microphoneFailed(error) {
  add('sys', 'Microphone error: ' + error.message);
  setVoiceState('idle');
  setVoiceOn(false);
}

async function listen() {
  if (liveBackend && liveBackend.active() && (await liveBackend.listen())) return;
  if (!voiceOn) return;
  let stream = null;
  try {
    const context = ensureAudioContext();
    if (context.state === 'suspended') await context.resume();
    stream = await openChosenMicrophone();
    recordSentence(stream);
  } catch (error) {
    if (stream) releaseMicrophone(stream);
    microphoneFailed(error);
  }
}

/** Records until the speaker pauses, then answers.  @param {MediaStream} stream */
function recordSentence(stream) {
  const analyser = audioContext.createAnalyser();
  analyser.fftSize = 1024;
  micAnalyser = analyser;
  const source = audioContext.createMediaStreamSource(stream);
  source.connect(analyser);
  /** @type {Blob[]} */
  const chunks = [];
  const samples = new Float32Array(1024);
  const started = Date.now();
  let lastSound = started;
  let heardSpeech = false;
  const sentence = new MediaRecorder(stream);
  recorder = sentence;
  const levelTimer = setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    const now = Date.now();
    if (rootMeanSquare(samples) > SPEECH_THRESHOLD) {
      heardSpeech = true;
      lastSound = now;
    }
    const finished = heardSpeech ? now - lastSound > SILENCE_MS : now - started > NO_SPEECH_MS;
    if (finished && sentence.state === 'recording') sentence.stop();
  }, 100);
  sentence.ondataavailable = (event) => {
    if (event.data.size) chunks.push(event.data);
  };
  sentence.onstop = () => {
    clearInterval(levelTimer);
    source.disconnect();
    releaseMicrophone(stream);
    answerRecording(new Blob(chunks, { type: sentence.mimeType || 'audio/webm' }), heardSpeech);
  };
  sentence.start();
  setVoiceState('listening');
}

/** @param {Blob} blob  @param {string} fileName  @param {{language?: string, signal?: AbortSignal}} options
 *  @returns {Promise<{text?: string, language?: string}>} */
async function transcribe(blob, fileName, options) {
  const form = new FormData();
  form.append('file', blob, fileName);
  if (options.language) form.append('language', options.language);
  const response = await fetch('/v1/speech/transcribe', { method: 'POST', body: form, signal: options.signal });
  if (!response.ok) throw new Error('Transcribe failed: ' + response.status);
  return response.json();
}

const SPOKEN_LANGUAGE_MS = 90000; // how long the language of the last spoken question counts
/** @type {{language: ?string, at: number}} */
let lastSpoken = { language: null, at: 0 };

/** @param {string} [language] */
function rememberSpokenLanguage(language) {
  lastSpoken = { language: String(language || '').toLowerCase() || null, at: Date.now() };
}

/** @returns {?string} the language of the question that is answered now, null = typed or unknown */
const recentSpokenLanguage = () => (Date.now() - lastSpoken.at < SPOKEN_LANGUAGE_MS ? lastSpoken.language : null);

/* answers what was typed meanwhile; true when there was something */
async function answerPendingText() {
  const answered = pendingText !== null;
  while (pendingText !== null) {
    const text = pendingText;
    pendingText = null;
    await askSafely(text);
  }
  return answered;
}

/** @param {Blob} blob  @param {boolean} heardSpeech */
async function answerRecording(blob, heardSpeech) {
  const answeredText = await answerPendingText();
  if (answeredText || !voiceOn || !heardSpeech) {
    continueListening();
    return;
  }
  setVoiceState('thinking');
  try {
    const heard = await transcribe(blob, 'speech.webm', { language: window.HUDS.stt_language });
    rememberSpokenLanguage(heard.language);
    const text = (heard.text || '').trim();
    if (/^\W*thanks(\W+jarvis)?\W*$/i.test(text)) {
      stopVoice();
      return;
    }
    if (text) await ask(text, window.jvMoodClip ? await window.jvMoodClip(blob) : null);
  } catch (error) {
    add('sys', error.message);
  }
  await answerPendingText();
  continueListening();
}

/* ---------- stop word while Jarvis speaks ---------- */
let stopWordChecks = 0; // transcriptions on their way, at most three

/** The recorded blocks as a 16-bit mono WAV file.  @param {Float32Array[]} blocks  @param {number} sampleRate */
function wavBlob(blocks, sampleRate) {
  const sampleCount = blocks.reduce((sum, block) => sum + block.length, 0);
  const bytes = sampleCount * 2;
  const view = new DataView(new ArrayBuffer(44 + bytes));
  const putText = (/** @type {number} */ offset, /** @type {string} */ text) => [...text].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));
  putText(0, 'RIFF');
  view.setUint32(4, 36 + bytes, true);
  putText(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); // size of the format block
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // bytes per second
  view.setUint16(32, 2, true); // bytes per sample
  view.setUint16(34, 16, true); // bits per sample
  putText(36, 'data');
  view.setUint32(40, bytes, true);
  let offset = 44;
  for (const block of blocks) {
    for (const sample of block) {
      const limited = Math.max(-1, Math.min(1, sample));
      view.setInt16(offset, limited < 0 ? limited * 32768 : limited * 32767, true);
      offset += 2;
    }
  }
  return new Blob([view.buffer], { type: 'audio/wav' });
}

/** Listens while Jarvis speaks: a sound starts a short clip (with the moment before it), and a stop word in it interrupts him.
 *  @returns {Promise<?(() => void)>} a function that ends this, or null without a microphone */
async function watchForStopWord() {
  let stream;
  try {
    stream = await requestMicrophone({ deviceId: chosenMicrophone(), ...ECHO_CANCELLED });
  } catch {
    return null; // no microphone: he can still be stopped with Escape or the ring
  }
  const BLOCKS_BEFORE = 6;
  const BLOCKS_IN_CLIP = 9;
  let closed = false;
  /** @type {?Float32Array[]} */
  let clip = null;
  /** @type {Float32Array[]} */
  const recent = [];
  const analyser = audioContext.createAnalyser();
  analyser.fftSize = 1024;
  const source = audioContext.createMediaStreamSource(stream);
  source.connect(analyser);

  const checkClip = async (/** @type {Float32Array[]} */ blocks) => {
    stopWordChecks++;
    try {
      const wav = wavBlob(blocks, audioContext.sampleRate);
      const heard = await transcribe(wav, 'speech.wav', { signal: AbortSignal.timeout(8000) });
      if (!closed && isInterruption((heard.text || '').trim())) interruptSpeech();
    } catch {
      /* transcription failed: keep speaking */
    } finally {
      stopWordChecks--;
    }
  };

  const tap = audioContext.createScriptProcessor(4096, 1, 1);
  tap.onaudioprocess = (event) => {
    const block = new Float32Array(event.inputBuffer.getChannelData(0));
    recent.push(block);
    if (recent.length > BLOCKS_BEFORE) recent.shift();
    if (!clip) return;
    clip.push(block);
    if (clip.length < BLOCKS_IN_CLIP) return;
    checkClip(clip);
    clip = null;
  };
  source.connect(tap);
  tap.connect(audioContext.destination);

  const samples = new Float32Array(1024);
  const levelTimer = setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    if (!clip && stopWordChecks < 3 && rootMeanSquare(samples) > BARGE_IN_LEVEL) clip = recent.slice();
  }, 50);
  return () => {
    closed = true;
    clearInterval(levelTimer);
    tap.disconnect();
    source.disconnect();
    releaseMicrophone(stream);
  };
}

/* ---------- speak an answer ---------- */
const SPEECH_RATE = 24000; // samples per second from the voice engine

/** @template {Int16Array|Uint8Array} T  @param {T} first  @param {T} second  @returns {T} */
function mergeArrays(first, second) {
  const merged = new /** @type {new (length: number) => T} */ (first.constructor)(first.length + second.length);
  merged.set(first);
  merged.set(second, first.length);
  return merged;
}

/** Plays many small sounds back to back.
   2026-12-17: Chatterbox makes speech at about real time (measured on an RTX 5090: 5 s of speech in 4.4-5.2 s), so a busy
   graphics card (the language model writing the next sentence) made the voice cut in and out. Start with a 1 s cushion; if it
   still runs dry, wait 0.45 s once instead of stuttering chunk by chunk.
   @param {number} volume  percent */
function createStreamPlayer(volume) {
  const FIRST_CUSHION = 1.0;
  const LATER_CUSHION = 0.45;
  const HELD_BACK = Math.floor(SPEECH_RATE * 0.55);
  const SILENT_SAMPLE = 400;
  /** @type {AudioBufferSourceNode[]} */
  const sources = [];
  let nextStart = 0;
  let cancelled = false;
  let heldBack = new Int16Array(0);
  const analyser = audioContext.createAnalyser();
  analyser.fftSize = 1024;
  voiceAnalyser = analyser;
  const gain = audioContext.createGain();
  gain.gain.value = Math.max(0, Math.min(1, volume / 100));
  analyser.connect(gain);
  gain.connect(audioContext.destination);

  const isOver = () => cancelled || !voiceOn || interrupted;
  /** @param {AudioBuffer} buffer */
  function playBuffer(buffer) {
    if (isOver()) return;
    const source = audioContext.createBufferSource();
    source.buffer = buffer;
    source.connect(analyser);
    const now = audioContext.currentTime;
    if (nextStart < now + 0.03) nextStart = now + (sources.length ? LATER_CUSHION : FIRST_CUSHION);
    source.start(nextStart);
    nextStart += buffer.duration;
    sources.push(source);
    setVoiceState('speaking');
  }
  /** @param {Int16Array} samples */
  function playSamples(samples) {
    const buffer = audioContext.createBuffer(1, samples.length, SPEECH_RATE);
    buffer.copyToChannel(
      Float32Array.from(samples, (sample) => sample / 32768),
      0,
    );
    playBuffer(buffer);
  }
  return {
    isOver,
    playBuffer,
    /** The voice engine ends every piece with 0.1-0.5 s of silence (measured): the last 0.55 s is held back and the silent
     *  end is cut, so pieces join without a gap.  @param {Int16Array} samples */
    push(samples) {
      const all = mergeArrays(heldBack, samples);
      const ready = Math.max(0, all.length - HELD_BACK);
      if (ready) playSamples(all.slice(0, ready));
      heldBack = all.slice(ready);
    },
    endPiece() {
      let end = heldBack.length;
      while (end > 0 && Math.abs(heldBack[end - 1]) < SILENT_SAMPLE) end--;
      end = Math.min(heldBack.length, end + Math.floor(SPEECH_RATE * 0.05));
      if (end > 0) playSamples(heldBack.slice(0, end));
      heldBack = new Int16Array(0);
    },
    async finished() {
      while (!isOver() && audioContext.currentTime < nextStart - 0.01) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
    stop() {
      cancelled = true;
      sources.forEach((source) => source.stop());
    },
  };
}

/** @param {string} path  @param {object} body  @param {AbortSignal} signal */
const postSpeech = (path, body, signal) =>
  fetch('/v1/speech/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });

/** @param {string} text */
const spokenLanguage = (text) => speechLanguage(text, window.HUDS, recentSpokenLanguage());

/** @typedef {ReturnType<typeof createStreamPlayer>} StreamPlayer */
/** Plays one piece while it is still being made.
 *  @param {StreamPlayer} stream  @param {string} text  @param {Promise<Response>} request */
async function playPiece(stream, text, request) {
  const response = await request;
  if (response.status === 501 || response.status === 404) {
    // voice engine without streaming (e.g. Kokoro): whole piece
    const whole = await postSpeech('synthesize', { text }, AbortSignal.timeout(45000));
    if (!whole.ok) throw new Error('Speech failed: ' + whole.status);
    stream.playBuffer(await audioContext.decodeAudioData(await whole.arrayBuffer()));
    return;
  }
  if (!response.ok) throw new Error('Speech failed: ' + response.status);
  const reader = response.body.getReader();
  let oddByte = new Uint8Array(0);
  let hasSound = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (stream.isOver()) {
      reader.cancel().catch(() => {}); // the connection may be closed already
      break;
    }
    const bytes = mergeArrays(oddByte, value);
    const evenLength = bytes.length & ~1;
    oddByte = bytes.slice(evenLength);
    hasSound = hasSound || evenLength > 0;
    if (evenLength) stream.push(new Int16Array(bytes.slice(0, evenLength).buffer));
  }
  // the server has already answered 200 when the voice fails, so an empty answer is the only sign
  if (!hasSound && !stream.isOver()) add('sys', '(the voice failed, the reason is in voice.log)');
  stream.endPiece();
}

/** The pieces one after the other. The next one is requested while the current one plays: the voice engine queues it and
   starts it the moment the last one ends. A piece that never comes back must not leave the HUD on SPEAKING, hence the time limit.
   @param {StreamPlayer} stream  @param {string[]} pieces  @param {string} language  @param {AbortSignal} cancelSignal */
async function playPieces(stream, pieces, language, cancelSignal) {
  const { voice, speed, exaggeration, temperature } = window.HUDS;
  const request = (/** @type {string} */ text) => {
    const body = { text, voice: voice || undefined, speed, exaggeration, temperature, language_id: language };
    const answer = postSpeech('synthesize_stream', body, AbortSignal.any([cancelSignal, AbortSignal.timeout(60000)]));
    answer.catch(() => {}); // reported when its turn comes, in playPiece
    return answer;
  };
  let next = request(pieces[0]);
  for (let i = 0; i < pieces.length && !stream.isOver(); i++) {
    const current = next;
    next = i + 1 < pieces.length ? request(pieces[i + 1]) : null;
    await playPiece(stream, pieces[i], current);
  }
  await stream.finished();
}

/** The live engine speaks it, if it can.  @param {string} text  @param {string} [style]
 *  @returns {Promise<boolean>} false = left to the recorded voice */
async function speakWithBackend(text, style) {
  interrupted = false;
  player = liveBackend;
  let spoken;
  try {
    spoken = await liveBackend.speak(text, style);
  } finally {
    player = null;
  }
  if (spoken && spoken.interrupted) {
    interrupted = true;
    add('sys', '(interrupted)');
  }
  return Boolean(spoken);
}

/** Reads an answer aloud, in full, and returns when he is done or was interrupted.
 *  @param {string} text  @param {string} [style]  tone for the live engine */
async function speak(text, style) {
  if (liveBackend && (await speakWithBackend(text, style))) return;
  const clean = cleanForSpeech(text);
  if (!clean || !voiceOn) return;
  const spoken = sayable(clean, spokenLanguage(clean));
  if (!spoken) return;
  interrupted = false;
  const stopWatching = await watchForStopWord();
  const stream = createStreamPlayer(window.HUDS.vol);
  const requests = new AbortController();
  player = stream;
  try {
    // shorter first pieces on a PC without a graphics card, where the voice is slower
    await playPieces(stream, speechPieces(spoken, noGpu ? 30 : 45), spokenLanguage(spoken), requests.signal);
  } catch (error) {
    if (error.name !== 'TimeoutError' && error.name !== 'AbortError') throw error;
    add('sys', '(voice did not answer in time, listening again)');
    return;
  } finally {
    stream.stop();
    requests.abort();
    if (stopWatching) stopWatching();
    player = null;
    if (voiceState === 'speaking') setVoiceState('idle');
  }
  if (interrupted) add('sys', '(interrupted)');
  else await new Promise((resolve) => setTimeout(resolve, 100));
}

/* ---------- switches: keys, microphone button, wake word ---------- */
/** @type {?number} */
let lastWakeCount = null;
async function pollWakeWord() {
  let count;
  try {
    count = (await (await fetch(JarvisHud.wakeUrl())).json()).wake_count;
  } catch {
    return; // wake service offline: try again next poll
  }
  const heard = lastWakeCount !== null && count > lastWakeCount;
  lastWakeCount = count;
  if (heard && window.HUDS.wake && !voiceOn) startVoice();
}

function startVoiceControls() {
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && voiceState === 'speaking') interruptSpeech();
    if (event.key !== 'F6') return;
    event.preventDefault();
    toggleVoice();
  });

  const micButton = document.getElementById('tMic');
  micButton.onclick = toggleVoice;
  window.jvVoice.onChange((on) => {
    micButton.classList.toggle('on', on);
    micButton.title = on ? 'Voice is on (click or F6 to stop)' : 'Two-way voice (F6). The wake word works too';
  });
  setInterval(pollWakeWord, 700);
}
