/* IronMan J.A.R.V.I.S. HUD settings panel (gear top left): its controls show the settings and change them with
   JarvisSettings.set (hud-settings-store.js). hud-chatterbox-voices.js, hud-smart-home.js, hud-voice-settings.js and hud-mood.js
   add their parts with window.JarvisPanel, see below. */
/**
 * @typedef {object} Foldout  @property {() => void} place  @property {() => void} close  @property {() => boolean} isOpen
 *
 * offset: how far the box begins above its button; onToggle(open) shows the state on the button; onOpen fills the box.
 * @typedef {{button: HTMLElement, box: HTMLElement, line: HTMLElement, offset?: number, onToggle: (open: boolean) => void,
 *   onOpen?: () => void}} FoldoutParts
 */
/** @typedef {(key: string, value: any) => void} SettingChange */
/**
 * What the scripts that add a part to the panel build it with.
 * @typedef {object} SettingsPanel
 * @property {(label: string, control: string, value?: string) => string} row  HTML of a line: label, control, value
 * @property {(id: string, label: string, className?: string) => string} foldRow  a line with an arrow button
 * @property {(text: string) => string} hint
 * @property {(key: string, options: string[], labels?: string[]) => string} segments  HTML of a row of buttons
 * @property {(key: string, min: number, max: number, format: SliderFormat) => string} slider
 * @property {(title: string, subtitle: string) => string} header
 * @property {(symbol: string, title: string, subtitle: string, ids: {subtitle: string, arrow: string}) => string} foldoutButton
 * @property {(parts: FoldoutParts) => Foldout} makeFoldout
 * @property {(arrow: HTMLElement) => (open: boolean) => void} turnArrow
 * @property {(foldHeader: HTMLElement, rows: HTMLElement) => boolean} toggleFold
 * @property {(root: Element, change?: SettingChange) => void} bindControls
 * @property {(root: Element) => void} renderControls  @property {() => void} closeChatterboxVoices
 * @property {(listener: () => void) => void} onClose
 */
(function () {
  'use strict';
  const model = JarvisSettingsModel;
  /** @type {HudSettings} */
  const settings = window.HUDS;
  /** @param {string} id  @returns {any} an element of this page; its kind is known from the HTML below */
  const byId = (id) => document.getElementById(id);
  const { newElement } = JarvisHud;

  /* ---------- panel ---------- */
  JarvisHud.addStyleSheet(`
#jvGear{position:fixed;left:14px;top:12px;width:40px;height:40px;display:grid;place-items:center;cursor:pointer;
  z-index:60;color:rgb(60,190,235)}
#jvGear svg{width:22px;height:22px;transition:transform .6s}
#jvGear:hover svg{transform:rotate(90deg)}
#jvGear.on{color:#8fe6b8}
.jvrug{position:relative;isolation:isolate}
.jvrug>canvas.jvbx{position:absolute;left:0;top:0;width:100%;height:100%;z-index:-1;pointer-events:none}
#jvSet,#jvFly{position:fixed;z-index:59;color:rgb(60,190,235);font:12px/1.4 "HUD Mono",Consolas,"Segoe UI Mono",monospace;
  letter-spacing:.06em;transition:opacity .25s,transform .25s}
#jvSet{left:14px;top:60px;width:520px}
#jvFly{width:330px}
#jvSet.hide,#jvFly.hide{opacity:0;transform:translateX(-16px);pointer-events:none}
#jvSet .scr{max-height:calc(100vh - 80px);overflow:auto;padding:4px 6px 22px;scrollbar-width:thin;
  scrollbar-color:rgba(60,190,235,.35) transparent}
.jvph{display:flex;justify-content:space-between;align-items:baseline;padding:12px 14px 8px}
.jvph h1{margin:0;font-size:14px;letter-spacing:.3em;font-weight:normal}
.jvph small{opacity:.45;font-size:9px}
.jvln{height:1px;margin:0 14px;background:linear-gradient(90deg,rgb(60,190,235),transparent)}
.jvsec{padding:10px 14px 6px}
.jvsec h2{margin:0 0 8px;font-size:10px;letter-spacing:.35em;font-weight:normal;color:rgb(235,160,95)}
.jvsec h2:before{content:"// ";opacity:.6}
.jvv{display:grid;grid-template-columns:36px 1fr auto;gap:12px;align-items:center;padding:9px 13px;margin-bottom:6px;
  cursor:pointer}
.jvv.sel{color:#8fe6b8}
.jvplay{width:34px;height:34px;border-radius:50%;border:1px solid currentColor;background:rgba(0,0,0,.3);color:inherit;
  cursor:pointer;font-size:11px}
.jvplay.on{background:currentColor}
.jvplay.on span{color:#02060a}
.jvvn{font-size:14px;letter-spacing:.22em}
.jvvd{font-size:9px;opacity:.55;letter-spacing:.04em}
.jvwave{display:flex;gap:2px;height:12px;align-items:center;margin-top:3px}
.jvwave i{width:3px;height:2px;background:currentColor;opacity:.35}
.playing .jvwave i{animation:jvwv .45s ease-in-out infinite alternate;opacity:.85}
@keyframes jvwv{to{height:12px}}
.jvbadge{font-size:9px;padding:3px 7px;border:1px solid currentColor;opacity:.6}
.sel .jvbadge{opacity:1}
.jvrow{display:grid;grid-template-columns:150px 1fr 54px;gap:12px;align-items:center;margin:7px 0}
.jvrow label{font-size:11px;opacity:.85}
.jvrow .val{text-align:right;font-size:10px;opacity:.7}
#jvSet input[type=range]{-webkit-appearance:none;appearance:none;width:100%;height:3px;background:rgba(60,190,235,.35);
  outline:none}
#jvSet input[type=range]::-moz-range-thumb{width:8px;height:16px;background:rgb(60,190,235);border:0;border-radius:0}
.jvseg{display:flex}
.jvseg button{flex:1;padding:4px 0;border:1px solid rgba(60,190,235,.35);background:rgba(0,0,0,.25);
  color:rgb(60,190,235);font:inherit;font-size:10px;cursor:pointer;margin-left:-1px}
.jvseg button.on{background:rgba(60,190,235,.75);color:#02060a}
.jvtri .val{display:none}
.jvtri label{white-space:nowrap}
.jvtri{display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px 10px;margin:7px 0}
.jvtc{display:flex;align-items:center;gap:8px}
.jvtc label{font-size:11px;opacity:.85}
.jvtc .val{font-size:10px;opacity:.6;min-width:24px}
.jvtg{width:42px;height:18px;border:1px solid rgba(60,190,235,.35);position:relative;cursor:pointer;justify-self:start;
  background:rgba(0,0,0,.3)}
.jvtg:after{content:"";position:absolute;top:3px;left:3px;width:10px;height:10px;background:rgba(60,190,235,.35);
  transition:.2s}
.jvtg.on{border-color:#8fe6b8}
.jvtg.on:after{left:27px;background:#8fe6b8}
.jvfold{cursor:pointer}
.jvexp{width:42px;height:18px;padding:0;border:1px solid rgba(60,190,235,.6);background:rgba(0,0,0,.3);cursor:pointer;
  justify-self:start;display:grid;place-items:center}
.jvexp:after{content:"";width:6px;height:6px;border:solid rgb(60,190,235);border-width:0 2px 2px 0;
  transform:translateY(-2px) rotate(45deg);transition:transform .2s}
.jvexp[aria-expanded=true]:after{transform:translateY(2px) rotate(225deg)}
.jvfold:hover .jvexp,.jvexp:focus-visible{background:rgba(60,190,235,.25);border-color:rgb(60,190,235)}
.jvrug select,.jvrug input[type=text]{width:100%;min-width:0;box-sizing:border-box;background:#061520;color:rgb(60,190,235);
  border:1px solid rgba(60,190,235,.35);font:inherit;font-size:11px;padding:3px 5px}
.jvrow>select{font-size:10px;padding:3px}
.jvhint{font-size:9px;opacity:.45;margin:-3px 0 6px 162px}
.jvft{display:flex;justify-content:space-between;align-items:center;padding:10px 14px 4px}
.jvft small{font-size:9px;opacity:.45;transition:.3s}
.jvft small.on{opacity:1;color:#8fe6b8}
.jvbtn{padding:6px 14px;border:1px solid rgb(60,190,235);background:rgba(0,0,0,.3);color:rgb(60,190,235);font:inherit;
  font-size:10px;letter-spacing:.2em;cursor:pointer}
#jvSh{position:fixed;z-index:59;width:380px;max-height:calc(100vh - 24px);overflow:auto;color:rgb(60,190,235);
  font:12px/1.4 "HUD Mono",Consolas,"Segoe UI Mono",monospace;letter-spacing:.06em;transition:opacity .25s,transform .25s;
  scrollbar-width:thin;scrollbar-color:rgba(60,190,235,.35) transparent}
#jvSh.hide{opacity:0;transform:translateX(-16px);pointer-events:none}
.jvshlink,#jvLink{position:fixed;height:1px;background:linear-gradient(90deg,#8fe6b8,rgb(60,190,235));z-index:58;
  display:none}
.jvshc{position:relative;padding:10px 12px;margin-bottom:8px}
.jvshh{display:flex;align-items:center;gap:10px}
.jvshh .jvvn{flex:1}
.jvshdot{width:8px;height:8px;border-radius:50%;flex:none}
.jvshr{display:flex;gap:8px;align-items:center;margin:8px 0}
.jvshr label{font-size:10px;opacity:.7}
.jvshb{display:flex;gap:8px;margin:6px 0 2px}
#jvSh input[type=text]{padding:4px 6px;flex:1}
.jvhint2{font-size:9px;opacity:.55;margin-top:4px}
.jvshmsg{color:#8fe6b8;opacity:.9}
html.jvNoConf .jvConf{display:none}`);

  // controls as HTML; data-k names the setting a control changes
  /** @param {string} key  @param {string[]} options  @param {string[]} [labels] */
  function segments(key, options, labels = options) {
    const buttons = options.map((option, i) => '<button data-v="' + option + '">' + labels[i] + '</button>');
    return '<div class="jvseg" data-k="' + key + '">' + buttons.join('') + '</div>';
  }
  /** @param {string} key */
  const toggle = (key) => '<div class="jvtg" data-k="' + key + '"></div>';
  /** @param {string} label  @param {string} key  @param {string} title */
  const smallToggle = (label, key, title) =>   // several fit in one line
    '<span class="jvtc" title="' + title + '"><label>' + label + '</label>' + toggle(key) +
    '<span class="val"></span></span>';
  /** @param {string} key  @param {number} min  @param {number} max  @param {SliderFormat} format */
  const slider = (key, min, max, format) =>
    '<input type="range" data-k="' + key + '" data-f="' + format + '" min="' + min + '" max="' + max + '">';
  /** @param {string} label  @param {string} control  @param {string} [value] */
  const row = (label, control, value = '') =>
    '<div class="jvrow"><label>' + label + '</label>' + control + '<span class="val">' + value + '</span></div>';
  /** A line that shows or hides the rows below it (toggleFold): arrow down = closed, arrow up = open.
   *  @param {string} id  @param {string} label  @param {string} [className] */
  const foldRow = (id, label, className = '') =>
    '<div class="jvrow jvfold ' + className + '" id="' + id + '"><label>' + label + '</label>' +
    '<button type="button" class="jvexp" aria-expanded="false" aria-label="' + label + '"></button></div>';
  /** @param {string} text */
  const hint = (text) => '<div class="jvhint">' + text + '</div>';
  /** @param {string} title  @param {string} content  @param {string} [id] */
  const section = (title, content, id = '') =>
    '<div class="jvsec"' + (id && ' id="' + id + '"') + '><h2>' + title + '</h2>' + content + '</div>';
  /** @param {string} title  @param {string} subtitle */
  const header = (title, subtitle) =>
    '<div class="jvph"><h1>' + title + '</h1><small>' + subtitle + '</small></div><div class="jvln"></div>';

  /** @param {string} symbol  @param {string} title  @param {string} subtitle
   *  @param {{subtitle: string, arrow: string}} ids */
  function foldoutButton(symbol, title, subtitle, ids) {
    // the content of a button that opens a fold-out panel; ids: {subtitle, arrow}
    const symbolStyle = 'style="font-size:15px;opacity:.7"';
    return '<span ' + symbolStyle + '>' + symbol + '</span>' +
      '<div><div class="jvvn">' + title + '</div><div class="jvvd" id="' + ids.subtitle + '">' + subtitle +
      '</div></div><span id="' + ids.arrow + '" ' + symbolStyle + '>&#9656;</span>';
  }

  function languageOptions() {
    const codes = Object.keys(SPOKEN_LANGUAGES);
    codes.sort((a, b) => SPOKEN_LANGUAGES[a].localeCompare(SPOKEN_LANGUAGES[b], 'en'));
    return codes.map((code) => '<option value="' + code + '">' + SPOKEN_LANGUAGES[code] + '</option>').join('');
  }

  const GEAR_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">' +
    '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 ' +
    '16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/><circle cx="12" cy="12" r="6.5"/></svg>';
  const DISPLAY_SECTION = section('DISPLAY',
    row('FRAME RATE', segments('fps', ['30', '60', '120']), 'FPS') +
    hint('Lower = faster voice replies (less GPU)') +
    row('BRAIN DETAIL', segments('brain', ['LOW', 'MED', 'HIGH'])) + hint('Applies after reload (F5)') +
    '<div class="jvtri">' +
    smallToggle('WORN', 'wear', 'Scratched, worn look') +
    smallToggle('COMPACT', 'compact', 'Off = automatic by screen shape') +
    smallToggle('INTRO', 'intro', 'Intro animation at start') +
    smallToggle('3D AUDIO', 'terrain',
      'Audio box: on = 3D spectrogram (needs an NVIDIA card), off = old wave lines') + '</div>');
  // volume counts for every voice; the group belongs to Chatterbox, and hud-voice-settings.js hides it for the live voice
  const VOICE_SECTION = section('VOICE',
    row('VOICE VOLUME', slider('vol', 0, 100, '%')) +
    '<div id="jvCbGrp"><div id="jvMain"></div><div class="jvv jvrug" id="jvCb">' +
    foldoutButton('&#9638;', 'CHATTERBOX', 'More voices', { subtitle: 'jvCbSub', arrow: 'jvCbArr' }) + '</div>' +
    row('SPEAKING PACE', slider('speed', 70, 130, 'x')) +
    row('EXAGGERATION', slider('exaggeration', 25, 200, 'd')) +
    hint('Neutral = 0.5, extreme values can be unstable') +
    row('TEMPERATURE', slider('temperature', 5, 150, 'd')) +
    hint('0.6 = steady (Jarvis default) · higher = more varied') + '</div>', 'jvVoice');
  const LISTENING_SECTION = section('LISTENING',
    row('WAKE WORD', toggle('wake')) +
    row('RECOGNITION LANGUAGE', segments('stt_language', ['auto', 'en', 'de'], ['AUTO', 'EN', 'DE'])) +
    hint('Auto = detects any language you speak') +
    row('MICROPHONE', '<select data-k="mic" id="jvMic"><option value="">System default</option></select>'));
  const CHAT_SECTION = section('CHAT',
    row('SHOW TOKENS', toggle('tokens')) + hint('Token counter, lower right of the chat box') +
    row('SHOW CONFIDENCE', toggle('conf')) + hint('"95% confidence" in each reply') +
    row('REPLY LANGUAGE', segments('reply_language', ['auto', 'en'], ['SAME AS ME', 'ALWAYS EN'])));

  const gear = newElement('div', 'jvrug');
  gear.id = 'jvGear';
  gear.title = 'Settings';
  gear.innerHTML = GEAR_ICON;

  const panel = newElement('div', 'jvrug hide');
  panel.id = 'jvSet';
  panel.innerHTML = '<div class="scr">' + header('SYSTEM SETTINGS', 'J.A.R.V.I.S. // CFG') +
    DISPLAY_SECTION + VOICE_SECTION + LISTENING_SECTION + CHAT_SECTION +
    section('SMART HOME', '<div id="jvShSlot"></div>') +
    '<div class="jvln"></div><div class="jvft"><small id="jvsSaved">SAVED · KEPT AFTER RESTART</small>' +
    '<button class="jvbtn" id="jvReset">RESET</button></div></div>';

  const voicePanel = newElement('div', 'jvrug hide');
  voicePanel.id = 'jvFly';
  voicePanel.innerHTML = header('CHATTERBOX', 'VOICES') +
    '<div class="jvsec"><div id="jvCbList"></div><div id="jvOwn"></div>' +
    '<div class="jvhint" style="margin:4px 0 6px">Add a voice: put a clean 10-20 s .wav of one speaker into ' +
    'C:\\Users\\&lt;you&gt;\\.openjarvis\\voices</div></div><div class="jvln"></div>' +
    section('MODEL',
      row('VERSION', segments('tts_model', ['v3', 'v2', 'turbo'], ['MULTILINGUAL V3', 'V2', 'TURBO (EN)'])) +
      hint('Turbo: lighter and faster, English only') + '<h2 style="margin-top:10px">LANGUAGE</h2>' +
      row('VOICE LANGUAGE', '<select data-k="tts_language"><option value="auto">AUTO (same as reply)</option>' +
        languageOptions() + '</select>') +
      '<div class="jvhint" style="margin:2px 0 8px">23 languages built in, no packs needed. A language Chatterbox ' +
      'cannot speak is answered in that language, spoken with the English voice.</div>');
  const voiceLine = newElement('div');
  voiceLine.id = 'jvLink';
  document.body.append(gear, panel, voicePanel, voiceLine);

  /* ---------- fold-outs: panels that open to the right of the settings, joined to their button by a line ---------- */
  /** @type {Foldout[]} */
  const foldouts = [];

  /**
   * @param {FoldoutParts} parts
   * @returns {Foldout}
   */
  function makeFoldout({ button, box, line, offset = 60, onToggle, onOpen }) {
    const isOpen = () => !box.classList.contains('hide');

    function place() {
      if (!isOpen()) return;
      const from = button.getBoundingClientRect();
      const left = panel.getBoundingClientRect().right + 24;
      box.style.left = left + 'px';
      box.style.top = Math.max(12, Math.min(from.top - offset, innerHeight - box.offsetHeight - 12)) + 'px';
      line.style.left = from.right + 'px';
      line.style.top = (from.top + from.height / 2) + 'px';
      line.style.width = (left - from.right) + 'px';
    }

    /** @param {boolean} open */
    function setOpen(open) {
      if (open) foldouts.forEach((other) => other !== foldout && other.close());   // only one at a time
      box.classList.toggle('hide', !open);
      line.style.display = open ? 'block' : 'none';
      onToggle(open);
      if (!open) return;
      place();
      requestAnimationFrame(panelFrame.drawAll);
      if (onOpen) onOpen();
    }

    const foldout = { place, isOpen, close: () => setOpen(false) };
    foldouts.push(foldout);
    button.onclick = () => setOpen(!isOpen());
    return foldout;
  }

  const placeFoldouts = () => foldouts.forEach((foldout) => foldout.place());
  /** @param {HTMLElement} arrow */
  const turnArrow = (arrow) => (open) => { arrow.innerHTML = open ? '&#9666;' : '&#9656;'; };
  const voiceFoldout = makeFoldout({
    button: byId('jvCb'), box: voicePanel, line: voiceLine, onToggle: turnArrow(byId('jvCbArr')),
  });

  /** Opens or closes the rows below a foldRow and turns its arrow; returns true when they are open now.
   *  @param {HTMLElement} foldHeader  @param {HTMLElement} rows */
  function toggleFold(foldHeader, rows) {
    const open = rows.style.display === 'none';
    rows.style.display = open ? '' : 'none';
    foldHeader.querySelector('.jvexp').setAttribute('aria-expanded', String(open));
    return open;
  }

  /* ---------- controls ---------- */
  /** @param {Element} root  @param {string} selector  @returns {any[]} the controls below root that belong to a setting */
  const controlsIn = (root, selector) =>
    [.../** @type {NodeListOf<HTMLElement>} */ (root.querySelectorAll(selector))].filter((control) => control.dataset.k);

  /** @param {HTMLInputElement} input */
  function showSliderValue(input) {
    const format = /** @type {SliderFormat} */ (input.dataset.f);
    input.nextElementSibling.textContent = model.sliderText(format, Number(input.value));
  }

  /** Connects the controls below root with their settings. They are shown by renderControls.
   *  @param {Element} root  @param {SettingChange} [change]  what a control does with its new value */
  function bindControls(root, change = JarvisSettings.set) {
    controlsIn(root, 'input[type=range]').forEach((input) => {
      input.oninput = () => showSliderValue(input);
      input.onchange = () => change(input.dataset.k, model.sliderToSetting(input.dataset.f, Number(input.value)));
    });
    controlsIn(root, '.jvseg').forEach((group) => [...group.querySelectorAll('button')].forEach((button) => {
      button.onclick = () => change(group.dataset.k, model.valueOfText(group.dataset.k, button.dataset.v));
    }));
    controlsIn(root, '.jvtg').forEach((toggleSwitch) => {
      toggleSwitch.onclick = () => change(toggleSwitch.dataset.k, !settings[toggleSwitch.dataset.k]);
    });
    controlsIn(root, 'select').forEach((select) => {
      select.onchange = () => change(select.dataset.k, select.value);
    });
    controlsIn(root, 'input[type=text]').forEach((input) => {
      input.onchange = () => change(input.dataset.k, input.value.trim());
    });
  }

  /** Shows the settings in the controls below root.  @param {Element} root */
  function renderControls(root) {
    controlsIn(root, 'input[type=range]').forEach((input) => {
      input.value = model.settingToSlider(input.dataset.f, settings[input.dataset.k]);
      showSliderValue(input);
    });
    controlsIn(root, '.jvseg').forEach((group) => [...group.querySelectorAll('button')].forEach((button) => {
      button.classList.toggle('on', String(settings[group.dataset.k]) === button.dataset.v);
    }));
    controlsIn(root, '.jvtg').forEach((toggleSwitch) => {
      const isOn = Boolean(settings[toggleSwitch.dataset.k]);
      toggleSwitch.classList.toggle('on', isOn);
      if (toggleSwitch.nextElementSibling) toggleSwitch.nextElementSibling.textContent = isOn ? 'ON' : 'OFF';
    });
    controlsIn(root, 'select').forEach((select) => {
      select.value = settings[select.dataset.k] || select.options[0].value;
    });
    controlsIn(root, 'input[type=text]').forEach((input) => {
      if (document.activeElement !== input) input.value = settings[input.dataset.k];   // not under the typing hand
    });
  }

  /** @param {?string} key  the changed setting, null = all */
  function showSettings(key) {
    renderControls(panel);
    renderControls(voicePanel);
    if (key === null || key === 'conf') document.documentElement.classList.toggle('jvNoConf', !settings.conf);
  }

  /** @type {SettingChange} */
  function changeSetting(key, value) {
    if (key === 'mic') JarvisSettings.set('mic_label', value ? byId('jvMic').selectedOptions[0].textContent : '');
    JarvisSettings.set(/** @type {keyof HudSettings} */ (key), value);
  }

  bindControls(panel, changeSetting);
  bindControls(voicePanel, changeSetting);
  byId('jvReset').onclick = JarvisSettings.reset;
  JarvisSettings.onChange(showSettings);
  JarvisSettings.onSaveState((text, keepVisible) => {
    const label = byId('jvsSaved');
    label.textContent = text;
    label.classList.add('on');
    if (!keepVisible) setTimeout(() => label.classList.remove('on'), 900);
  });

  async function fillMicrophones() {
    const select = byId('jvMic');
    try {
      const microphones = await listMicrophones();
      select.length = 1;   // keep "System default"
      microphones.filter((device) => device.deviceId && device.deviceId !== 'default').forEach((device, i) => {
        const option = /** @type {HTMLOptionElement} */ (newElement('option', '', device.label || 'Microphone ' + (i + 1)));
        option.value = device.deviceId;
        select.appendChild(option);
      });
      await findMicrophoneAgain();
      renderControls(panel);
    } catch (error) {
      console.warn('microphone list: ' + error.message);
    }
  }

  /* ---------- open / close ---------- */
  /** @type {(() => void)[]} */
  const closeListeners = [];

  function togglePanel() {
    const open = panel.classList.contains('hide');
    panel.classList.toggle('hide', !open);
    gear.classList.toggle('on', open);
    if (open) {
      fillMicrophones();
      showSettings(null);
      requestAnimationFrame(panelFrame.drawAll);
    } else {
      foldouts.forEach((foldout) => foldout.close());
      closeListeners.forEach((listener) => listener());
    }
  }
  gear.onclick = togglePanel;

  /** @type {SettingsPanel} */
  window.JarvisPanel = {
    row, foldRow, hint, segments, slider, header, foldoutButton, makeFoldout, turnArrow, toggleFold, bindControls,
    renderControls,
    closeChatterboxVoices: voiceFoldout.close,
    onClose: (listener) => closeListeners.push(listener),
  };

  window.startSettings = () => {
    panel.querySelector('.scr').addEventListener('scroll', placeFoldouts);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !panel.classList.contains('hide')) togglePanel();
    });
    addEventListener('resize', () => {
      panelFrame.drawAll();
      placeFoldouts();
    });
    showSettings(null);
    JarvisSettings.sync();
    requestAnimationFrame(panelFrame.drawAll);
  };
})();
