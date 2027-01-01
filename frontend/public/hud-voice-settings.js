/* The settings of the live voice engine only (hud-voice2.js), in the VOICE section of the panel: engine switch, voice, style,
   upload, and the VOICES fold-out that renames or deletes your own clips. The voices of Chatterbox are in
   hud-chatterbox-voices.js. Loaded after hud-settings.js, which has built the panel by then. */
(function () {
  'use strict';
  const settings = window.HUDS;
  /** @param {string} id  @returns {any} an element of this page; its kind is known from the HTML below */
  const byId = (id) => document.getElementById(id);
  /** @param {HTMLElement} element  @param {boolean} visible */
  const show = (element, visible) => {
    element.style.display = visible ? '' : 'none';
  };
  const { newElement, addStyleSheet } = JarvisHud;
  const { row, hint, segments, slider, toggleFold, makeFoldout, bindControls, renderControls, closeChatterboxVoices } =
    window.JarvisPanel;
  const voiceSection = byId('jvVoice');

  const engineCss = `
#jvQv select{font-size:11px;padding:3px 5px}
#jvQvSt{font-size:10px;letter-spacing:1px;margin:-2px 0 6px 162px}
#jvQvSt.ok{color:#8fe6b8}
#jvQvSt.bad{color:#ff9a3d}`;
  const clipCss = `
#jvVm{position:fixed;z-index:59;width:252px;font-size:10px !important;max-height:calc(100vh - 24px);overflow:auto;
  color:rgb(60,190,235);font:12px/1.4 "HUD Mono",Consolas,"Segoe UI Mono",monospace;letter-spacing:.06em;
  transition:opacity .25s,transform .25s;scrollbar-width:thin}
#jvVm.hide{opacity:0;transform:translateX(-16px);pointer-events:none}
#jvVm input[type=text]{font-size:10px;padding:2px 4px;flex:1}
#jvVm .jvph{padding:9px 10px 6px}
#jvVm .jvph h1{font-size:11px}
#jvVm .jvsec{padding:6px 10px 4px}
#jvVm .jvvr{border-left:1px solid rgba(60,190,235,.35);padding:4px 0 4px 7px;margin-bottom:6px}
#jvVm .jvvr .jvshr{gap:4px;margin:0}
#jvVm .jvbtn{padding:2px 5px;font-size:8px;letter-spacing:.1em}
#jvVm .jvshmsg:empty{display:none}
#jvQv .val:has(#jvVmB){text-align:left}
#jvVmB{padding:1px 7px;font-size:10px}
#jvVmB.on{color:#8fe6b8;border-color:#8fe6b8}`;

  /* ---------- the section: ENGINE switch on top, shared volume, then only the rows of the chosen engine ---------- */
  /** @param {string} address  @param {string} text */
  const link = (address, text) =>
    `<a href="${address}" target="_blank" rel="noopener" style="color:inherit">${text}</a>`;
  const engineRows =
    row('ENGINE', segments('qv', ['true', 'false'], ['QWEN LIVE', 'CHATTERBOX'])) + '<div id="jvQvSt"></div>';
  const liveRows =
    row(
      'VOICE',
      '<select data-k="qv_voice" id="jvQvVoice"><option value="jarvis">JARVIS</option></select>',
      '<button class="jvbtn" id="jvVmB" title="Rename or delete your voices">X</button>',
    ) +
    '<div id="jvQvStyleRow">' +
    row('STYLE', '<select data-k="qv_style" id="jvQvStyle"><option value="neutral">NEUTRAL</option></select>') +
    '</div><div class="jvhint" id="jvQvStyleNo">Clip voices keep the style of their recording</div>' +
    row(
      'ADD VOICE',
      '<div class="jvseg"><button id="jvQvUp">UPLOAD AUDIO</button></div>' +
        '<input type="file" id="jvQvFile" accept="audio/*,.wav,.mp3,.flac,.ogg" style="display:none">',
    ) +
    '<div class="jvhint" id="jvQvUpH">10-20 s of one person talking, no music \u00b7 becomes a clone voice \u00b7 ' +
    link('https://movie-sounds.org/', 'actors voice') +
    ' \u00b7 ' +
    link('https://katana.video/cleanup-audio', 'cleanup') +
    '</div><div id="jvQvCustom">' +
    row(
      'OWN STYLE',
      '<input type="text" data-k="qv_style_text" maxlength="200" placeholder="e.g. sports commentator">',
    ) +
    '</div>' +
    row('EXPRESSIVENESS', slider('qv_temp', 30, 130, 'd')) +
    hint('0.9 = natural \u00b7 new voice or style loads once (10-30 s)') +
    '<div class="jvrow" id="jvQvMoreB" style="cursor:pointer"><label>MORE</label><span></span><span class="val">\u25B8</span></div>' +
    '<div id="jvQvMore" style="display:none">' +
    row('START SPEED', segments('qv_speed', ['FAST', 'BAL', 'QUALITY'])) +
    row('INTERRUPT', segments('qv_sens', ['LOW', 'MED', 'HIGH'])) +
    hint('How easily your voice cuts him off') +
    row('STOP WORDS', '<input type="text" data-k="qv_stop" maxlength="200">') +
    '</div>';

  /** @param {string} id  @param {string} html */
  function group(id, html) {
    const element = newElement('div');
    element.id = id;
    element.innerHTML = html;
    return element;
  }

  /* the engine switch above the volume, the rows of the live voice in front of those of Chatterbox */
  function buildSection() {
    addStyleSheet(engineCss);
    const volumeRow = voiceSection.querySelector('[data-k="vol"]').closest('.jvrow');
    voiceSection.insertBefore(group('jvQvEngRow', engineRows), volumeRow);
    voiceSection.insertBefore(group('jvQv', liveRows), byId('jvCbGrp'));
  }

  /** @param {string} key  @param {any} value */
  function change(key, value) {
    JarvisSettings.set(/** @type {keyof HudSettings} */ (key), value);
    if (key !== 'qv' || !value) return;
    closeChatterboxVoices();
    liveVoice.engineChosen();
  }

  function connectControls() {
    byId('jvQvMoreB').onclick = () => toggleFold(byId('jvQvMoreB'), byId('jvQvMore'));
    for (const id of ['jvQvEngRow', 'jvQv']) bindControls(byId(id), change);
  }

  /** Asks the engine; throws when it refuses, with its reason.  @param {string} address  @param {RequestInit} options */
  async function engineAnswer(address, options) {
    const response = await fetch(address, options);
    const answer = await response.json().catch(() => ({})); // an error page that is not JSON
    if (!response.ok) throw new Error(answer.msg || answer.error || 'HTTP ' + response.status);
    return answer;
  }
  /* fetch itself throws a TypeError when nobody answers */
  const isUnreachable = (/** @type {Error} */ error) => error instanceof TypeError;

  function connectUpload() {
    const button = byId('jvQvUp');
    const file = byId('jvQvFile');
    const say = (/** @type {string} */ text) => {
      byId('jvQvUpH').textContent = text;
    };
    button.onclick = () => {
      if (liveVoice.isOnline()) file.click();
      else say('Engine offline - start it first');
    };
    file.onchange = async () => {
      const clip = file.files[0];
      file.value = '';
      if (!clip) return;
      button.textContent = 'UPLOADING...';
      button.disabled = true;
      try {
        const address = JarvisHud.voiceUrl('/upload?name=' + encodeURIComponent(clip.name));
        const added = await engineAnswer(address, { method: 'POST', body: clip });
        if (added.ok) {
          useNewVoice(added);
          say('ADDED: ' + added.label + ' \u00b7 first use loads 10-30 s');
        } else {
          say('FAILED: ' + added.msg);
        }
      } catch (error) {
        say('FAILED: ' + (isUnreachable(error) ? 'engine not reachable' : error.message));
      } finally {
        button.textContent = 'UPLOAD AUDIO';
        button.disabled = false;
      }
    };
  }

  /** @param {{id: string, label: string, file: string}} added */
  function useNewVoice({ id, label, file }) {
    liveVoice.addVoice({ id, label, desc: 'Clone of your clip ' + file, kind: 'clone' });
    JarvisSettings.set('qv_voice', id);
  }

  /* ---------- showing the settings ---------- */
  function fillVoices() {
    const groups = { design: 'DESIGNED', custom: 'CHARACTERS (QWEN)', clone: 'YOUR CLIPS (CLONED)' };
    const notEnglish = /^qwen_(vivian|serena|uncle_fu|dylan|eric|ono_anna|sohee)$/;
    const list = byId('jvQvVoice');
    list.replaceChildren();
    for (const [kind, label] of Object.entries(groups)) {
      const voices = liveVoice.voices().filter((voice) => voice.kind === kind && !notEnglish.test(voice.id));
      if (!voices.length) continue;
      const optionGroup = document.createElement('optgroup');
      optionGroup.label = label;
      for (const { id, label: name, desc } of voices) {
        const plain = kind === 'clone' || /^(designed voice|character)$/i.test(desc);
        optionGroup.append(new Option(name.replace(/_/g, ' ') + (plain ? '' : ' \u00b7 ' + desc), id));
      }
      list.append(optionGroup);
    }
    list.value = settings.qv_voice;
    if (!liveVoice.styles().length) return;
    const styleList = byId('jvQvStyle');
    styleList.replaceChildren(...liveVoice.styles().map((style) => new Option(String(style).toUpperCase(), style)));
    styleList.value = settings.qv_style;
  }

  /* Chatterbox and live voice are never shown together; without an engine on this PC only the old section is there */
  function render() {
    const known = liveVoice.isKnownHere();
    const live = Boolean(settings.qv && known);
    show(byId('jvQvEngRow'), known);
    show(byId('jvQv'), live);
    show(byId('jvCbGrp'), !live);
    // while the engine is there, the switch offers no way to Chatterbox
    show(voiceSection.querySelector('.jvseg[data-k="qv"] button[data-v="false"]'), !live);
    if (live) closeChatterboxVoices();

    const status = byId('jvQvSt');
    let text = '';
    if (live) text = liveVoice.isOnline() ? liveVoice.message() : 'ENGINE STARTING / OFFLINE';
    status.className = liveVoice.isOnline() && !liveVoice.message() ? 'ok' : 'bad';
    status.textContent = text;
    show(status, Boolean(text));

    const hasStyle = liveVoice.chosenKind() !== 'clone'; // clones copy a recording: no style control
    byId('jvQvStyleRow').style.opacity = hasStyle ? '' : '.35';
    byId('jvQvStyle').disabled = !hasStyle;
    show(byId('jvQvStyleNo'), !hasStyle);
    show(byId('jvQvCustom'), hasStyle && settings.qv_style === 'custom');
  }

  /* ---------- X next to VOICE: fold-out to rename or delete YOUR clip voices (built-in voices stay) ---------- */
  function buildClipManager() {
    addStyleSheet(clipCss);
    const openButton = byId('jvVmB');
    const box = newElement('div', 'jvrug hide');
    box.id = 'jvVm';
    box.innerHTML =
      '<div class="jvph"><h1>VOICES</h1><small>YOUR CLIPS</small></div><div class="jvln"></div>' +
      '<div class="jvsec"><div id="jvVmList"></div><div class="jvhint2">Only your uploaded clip voices can be changed. ' +
      'Designed voices and characters are built in.</div></div>';
    const line = newElement('div', 'jvshlink'); // from the button to the box
    document.body.append(box, line);
    const list = byId('jvVmList');
    const foldout = makeFoldout({
      button: openButton,
      box,
      line,
      offset: 40,
      onToggle: (open) => openButton.classList.toggle('on', open),
      onOpen: fill,
    });

    const redrawFrame = () => foldout.isOpen() && panelFrame.draw(box);
    function redraw() {
      requestAnimationFrame(() => {
        foldout.place();
        redrawFrame();
      });
      setTimeout(redrawFrame, 300); // again after the slide-in: a frame drawn at another size looks stretched
    }

    /** @param {EngineVoice} voice */
    function clipRow(voice) {
      const entry = newElement('div', 'jvvr');
      const controls = newElement('div', 'jvshr');
      const name = /** @type {HTMLInputElement} */ (newElement('input'));
      const rename = newElement('button', 'jvbtn', 'RENAME');
      const remove = newElement('button', 'jvbtn');
      const message = newElement('div', 'jvshmsg jvhint2', voice.id === settings.qv_voice ? 'IN USE' : '');
      Object.assign(name, { type: 'text', maxLength: 22, spellcheck: false, value: voice.label });
      const say = (/** @type {string} */ text) => {
        message.textContent = text;
        redraw();
      };
      /** @param {'rename'|'delete'} action  @param {Record<string, string>} [parameters] */
      const changeClip = async (action, parameters = {}) => {
        if (!liveVoice.isOnline()) {
          say('ENGINE OFFLINE');
          return;
        }
        say('...');
        try {
          const query = new URLSearchParams({ action, id: voice.id, ...parameters });
          say((await engineAnswer(JarvisHud.voiceUrl('/voice?' + query), { method: 'POST' })).msg);
        } catch (error) {
          say(isUnreachable(error) ? 'ENGINE NOT REACHABLE' : error.message);
        }
      };
      rename.onclick = () => changeClip('rename', { label: name.value.trim() });
      name.onkeydown = (event) => {
        if (event.key === 'Enter') rename.click();
      };
      /** @param {boolean} armed */
      const showArmed = (armed) => {
        remove.textContent = armed ? 'SURE?' : 'DELETE';
      };
      JarvisHud.confirmClick(remove, showArmed, 4000, () => changeClip('delete'));
      controls.append(name, rename, remove);
      entry.append(controls, message);
      return entry;
    }

    function fill() {
      const clips = liveVoice.voices().filter((voice) => voice.kind === 'clone' && voice.id.startsWith('clip_'));
      const empty = newElement('div', 'jvhint2', 'No clip voices yet. Add one with UPLOAD AUDIO.');
      list.replaceChildren(...(clips.length ? clips.map(clipRow) : [empty]));
      redraw();
    }

    return () => {
      if (foldout.isOpen()) fill();
    };
  }

  /* ---------- build ---------- */
  buildSection();
  connectControls();
  connectUpload();
  const refreshClips = buildClipManager();
  liveVoice.onVoices(fillVoices);
  liveVoice.onVoices(refreshClips);
  liveVoice.onChange(render);
  fillVoices();
  renderControls(voiceSection);
  render();
})();
