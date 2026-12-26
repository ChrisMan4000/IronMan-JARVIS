/* Smart Home fold-out of the settings: one card per device with its address, tests and actions, the Tado login, and the list
   of other devices. Data and actions come from the helper routes /smarthome and /tadosetup. Loaded after hud-settings.js. */
(function () {
  'use strict';
  const { newElement } = JarvisHud;
  const { header, foldoutButton, makeFoldout, turnArrow } = window.JarvisPanel;
  /** @typedef {{id: string, label: string, confirm?: string}} DeviceAction  confirm: question before it runs */
  /** @typedef {{id: string, label: string, state: 'ok'|'warn'|'off', detail?: string, hint?: string, ip?: string,
   *   editable?: boolean, test?: boolean, actions?: DeviceAction[]}} SmartDevice */
  /** @typedef {{name: string, address?: string, does?: string}} OtherDevice */
  /** @typedef {{ok?: boolean, text?: string, keep?: boolean, url?: string, state?: string}} HelperReply
   *   ok false: refused, text says why; keep: the card stays as it is */
  /** @param {string} id */
  const byId = (id) => document.getElementById(id);
  const NOT_REACHABLE = 'HELPER NOT REACHABLE';
  const STATE_COLORS = { ok: '#8fe6b8', warn: 'rgb(235,160,95)', off: 'rgba(60,190,235,.45)' };
  const STATE_LABELS = { ok: 'READY', warn: 'CHECK', off: 'NOT SET' };
  const TADO_POLL_MS = 5000;
  /** @type {Record<string, string>} */
  const TADO_STATES = {
    logged_in: 'TADO: LOGGED IN', waiting: 'WAITING FOR YOUR APPROVAL...',
    failed: 'NOT APPROVED. TRY A NEW CODE', none: 'TADO: NOT SET UP',
  };
  const openButton = newElement('div', 'jvv jvrug');
  openButton.id = 'jvShBtn';
  openButton.innerHTML = foldoutButton('&#8962;', 'SMART HOME', 'Devices and setup',
    { subtitle: 'jvShSub', arrow: 'jvShArr' });
  byId('jvShSlot').appendChild(openButton);
  const box = newElement('div', 'jvrug hide');
  box.id = 'jvSh';
  box.innerHTML = header('SMART HOME', 'DEVICES') + '<div class="jvsec"><div id="jvShList"></div>' +
    '<h2 style="margin-top:12px">OTHER DEVICES</h2><div id="jvShOth"></div></div>';
  const line = newElement('div', 'jvshlink');
  line.id = 'jvLink2';
  document.body.append(box, line);
  const deviceList = byId('jvShList');
  const otherList = byId('jvShOth');
  const foldout = makeFoldout({
    button: openButton, box, line, onToggle: turnArrow(byId('jvShArr')), onOpen: refresh,
  });

  /** @param {string} route  @param {Record<string, string>} params  @returns {Promise<any>} */
  function callHelper(route, params) {
    const query = Object.entries(params).map(([key, value]) => key + '=' + encodeURIComponent(value)).join('&');
    return JarvisHud.helperJson(route + '?' + query);
  }

  /** fetch itself fails with a TypeError; every other error carries the reason the helper gave  @param {Error} error */
  const failureText = (error) => (error instanceof TypeError ? NOT_REACHABLE : error.message);

  /** @param {string} label  @param {() => void} onclick */
  function newButton(label, onclick) {
    const button = newElement('button', 'jvbtn', label);
    button.onclick = onclick;
    return button;
  }

  /** @param {Partial<HTMLInputElement>} props */
  function newInput(props) {
    return Object.assign(/** @type {HTMLInputElement} */ (newElement('input')), { type: 'text', spellcheck: false }, props);
  }

  const newMessage = () => newElement('div', 'jvshmsg jvhint2', '');
  /** @param {HTMLElement} card */
  const messageOf = (card) => card.querySelector('.jvshmsg');
  /** @param {HTMLElement} card  @param {string} text */
  const showMessage = (card, text) => { messageOf(card).textContent = text; };

  /** Asks the helper to do something and shows its answer in the card.
   *  @param {HTMLElement} card  @param {Record<string, string>} params  @param {(answer: HelperReply) => void} [onAnswer]
   *  @param {string} [busyText] */
  async function runAction(card, params, onAnswer, busyText = '...') {
    showMessage(card, busyText);
    let answer;
    try {
      answer = await callHelper('/smarthome', params);
    } catch (error) {
      showMessage(card, failureText(error));
      return;
    }
    showMessage(card, answer.text || '');
    if (onAnswer) onAnswer(answer);
  }

  /* Tado login: the helper gets a link, the user approves it on Tado's own page */
  let tadoTimer = 0;

  function stopTadoPolling() {
    clearInterval(tadoTimer);
    tadoTimer = 0;
  }

  /** @param {HTMLElement} card */
  async function pollTado(card) {
    let answer;
    try {
      answer = await callHelper('/tadosetup', { action: 'status' });
    } catch (error) {
      showMessage(card, failureText(error));
      stopTadoPolling();
      return;
    }
    showMessage(card, TADO_STATES[answer.state] || answer.text || '');
    if (answer.state === 'waiting') return;
    stopTadoPolling();
    refresh();
  }

  /** @param {HTMLElement} card  @param {string} url */
  function showTadoLink(card, url) {
    const link = Object.assign(/** @type {HTMLAnchorElement} */ (newElement('a', '', 'OPEN TADO LOGIN PAGE')), {
      href: url, target: '_blank', rel: 'noopener',
    });
    link.style.color = 'inherit';
    messageOf(card).textContent = '';
    messageOf(card).append(link);
  }

  /** @param {HTMLElement} card */
  async function startTadoLogin(card) {
    // the tab must be opened inside the click, before the answer is there, or the browser blocks it
    const loginTab = window.open('', '_blank');
    const fail = (/** @type {string} */ text) => {
      if (loginTab) loginTab.close();
      showMessage(card, text);
    };
    stopTadoPolling();
    showMessage(card, 'GETTING A NEW CODE...');
    let answer;
    try {
      answer = await callHelper('/tadosetup', { action: 'start' });
    } catch (error) {
      fail(failureText(error));
      return;
    }
    if (!answer.ok || !/^https:\/\/([a-z0-9-]+\.)*tado\.com\//.test(answer.url)) {
      fail(answer.text || 'NO LINK');
      return;
    }
    if (loginTab) {
      loginTab.opener = null;
      loginTab.location = answer.url;
    }
    showTadoLink(card, answer.url);
    tadoTimer = setInterval(() => pollTado(card), TADO_POLL_MS);
  }

  /** @param {HTMLElement} card  @param {SmartDevice} device */
  function addressRow(card, device) {
    const line = newElement('div', 'jvshr');
    const input = newInput({
      value: device.ip || '', placeholder: 'IP address', maxLength: 45, disabled: !device.editable,
    });
    line.append(newElement('label', '', 'ADDRESS'), input);
    if (device.editable) {
      line.append(newButton('SAVE', () => {
        const params = { action: 'set', device: device.id, ip: input.value.trim() };
        runAction(card, params, (answer) => { if (answer.ok) setTimeout(refresh, 1200); });
      }));
    }
    return line;
  }

  const CONFIRM_MS = 4000;

  /** @param {string} label  @param {string} question  @param {() => void} action */
  function confirmButton(label, question, action) {
    const button = newElement('button', 'jvbtn');
    JarvisHud.confirmClick(button, (armed) => { button.textContent = armed ? question : label; }, CONFIRM_MS, action);
    return button;
  }

  /** @param {HTMLElement} card  @param {SmartDevice} device  @param {DeviceAction} action */
  function actionButton(card, device, action) {
    if (action.id === 'tado_login') return newButton(action.label, () => startTadoLogin(card));
    const params = { action: 'run', device: device.id, do: action.id };
    const run = () => runAction(card, params, (answer) => { if (!answer.keep) setTimeout(refresh, 1500); });
    return action.confirm ? confirmButton(action.label, action.confirm, run) : newButton(action.label, run);
  }

  /** @param {SmartDevice} device */
  function deviceCard(device) {
    const card = newElement('div', 'jvshc jvrug');
    const color = STATE_COLORS[device.state] || STATE_COLORS.off;
    const dot = newElement('span', 'jvshdot');
    dot.style.background = color;
    const badge = newElement('span', 'jvbadge', STATE_LABELS[device.state] || '');
    badge.style.color = color;
    const head = newElement('div', 'jvshh');
    head.append(dot, newElement('div', 'jvvn', device.label), badge);
    card.append(head, newElement('div', 'jvvd', device.detail || ''));
    if (device.ip !== undefined) card.append(addressRow(card, device));
    const buttons = newElement('div', 'jvshb');
    if (device.test) {
      const params = { action: 'test', device: device.id };
      buttons.append(newButton('TEST', () => runAction(card, params, null, 'TESTING...')));
    }
    (device.actions || []).forEach((action) => buttons.append(actionButton(card, device, action)));
    if (buttons.children.length) card.append(buttons);
    card.append(newMessage());
    if (device.hint) card.append(newElement('div', 'jvhint2', device.hint));
    return card;
  }

  /** @param {OtherDevice} device */
  function otherDeviceCard(device) {
    const card = newElement('div', 'jvshc jvrug');
    const head = newElement('div', 'jvshh');
    const remove = confirmButton('REMOVE', 'SURE?', () => {
      if (!messageOf(card)) card.append(newMessage());
      runAction(card, { action: 'other_del', name: device.name }, refresh);
    });
    head.append(newElement('div', 'jvvn', device.name), remove);
    const details = [device.address, device.does].filter(Boolean).join(' · ') || 'No details';
    card.append(head, newElement('div', 'jvvd', details));
    return card;
  }

  function addDeviceCard() {
    const card = newElement('div', 'jvshc jvrug');
    const [name, address, does] = ['Name', 'Address (IP or host)', 'What it does'].map((placeholder) => {
      const input = newInput({ placeholder, maxLength: 120 });
      input.style.width = '100%';
      input.style.marginBottom = '4px';
      return input;
    });
    const add = newButton('ADD', () => {
      const params = {
        action: 'other_add', name: name.value.trim(), address: address.value.trim(), does: does.value.trim(),
      };
      runAction(card, params, (answer) => { if (answer.ok) refresh(); });
    });
    const help = 'Jarvis knows its name and address. Pair it in its own app (Matter, Home Assistant, MQTT).';
    card.append(newElement('div', 'jvvn', 'ADD A DEVICE'), name, address, does, add, newMessage(),
      newElement('div', 'jvhint2', help));
    return card;
  }

  async function refresh() {
    let status;
    try {
      status = await callHelper('/smarthome', { action: 'status' });
    } catch (error) {
      const unreachable = error instanceof TypeError;
      deviceList.textContent = unreachable ? 'Helper not reachable (is Jarvis running?)' : error.message;
      return;
    }
    /** @type {{devices?: SmartDevice[], others?: OtherDevice[]}} */
    const { devices = [], others = [] } = status;
    deviceList.replaceChildren(...devices.map(deviceCard));
    otherList.replaceChildren(...others.map(otherDeviceCard), addDeviceCard());
    const ready = devices.filter((device) => device.state === 'ok').length;
    byId('jvShSub').textContent = ready + ' of ' + devices.length + ' ready';
    requestAnimationFrame(panelFrame.drawAll);
    foldout.place();
  }
})();
