/* Model control over the hardware panel (HTML on top of the canvas): name with a model list, reasoning, thinking and context
   size, and the lamps that show whether the last question used web or document search. */
/* exported placeModelControls, startModels */
/** @typedef {{id: string, state: 'loaded'|'not-loaded', max: number, context: number, loaded_ctx?: number, size_gb?: number,
 *   caps?: ?{reasoning?: boolean, thinking?: boolean}, reasoning?: number, thinking?: number}} HudModel  of the helper's /m/list;
 *   without caps: the helper is still finding out what the model can do */
/** loading: id of the model on its way; error: what the helper reports; actionError: why the last click here failed, kept until
 *  the next one  @type {{models: HudModel[], loading: ?string, error: ?string, actionError: ?string, listOpen: boolean}} */
const modelState = { models: [], loading: null, error: null, actionError: null, listOpen: false };
const MODEL_LOAD_POLLS = 120; // every 2 s: a model that is not there after four minutes is not coming

/** @param {string} tag  @param {string} id  @param {string} [html]  @returns {HTMLElement} */
function pageElement(tag, id, html = '') {
  const element = JarvisHud.newElement(tag);
  element.id = id;
  element.innerHTML = html;
  document.body.append(element);
  return element;
}
const modelName = pageElement('button', 'mname');
const modelSettings = pageElement(
  'div',
  'mset',
  '<button id="bR" title="Reasoning effort (medium when on)">REASONING OFF</button>' +
    '<button id="bT" title="Thinking mode">THINKING OFF</button>' +
    '<span>CTX</span><input type="number" id="mctx" min="1024" step="1024">' +
    '<button id="bA" style="display:none" title="Reload the model with this context">APPLY</button>',
);
const modelStatus = pageElement('div', 'mstat');
const modelList = pageElement('div', 'mlist');
const lampBox = pageElement(
  'div',
  'lampBox',
  '<span><i id="lampW"></i>WEB SEARCH</span><span><i id="lampD"></i>DOC SEARCH</span>' +
    '<span id="lampG" style="display:none;color:#8fe6b8"></span>',
);
const reasoningButton = /** @type {HTMLButtonElement} */ (document.getElementById('bR'));
const thinkingButton = /** @type {HTMLButtonElement} */ (document.getElementById('bT'));
const contextInput = /** @type {HTMLInputElement} */ (document.getElementById('mctx'));
const applyButton = document.getElementById('bA');

/** @type {?number} seconds since 1970; until the first question only later runs switch a lamp on */
let lastToolBeforePage = null;

/** A lamp is on when its tool ran for the last question.  @param {HelperStatus['tools']} tools  when each tool last ran */
function updateLamps(tools) {
  if (!tools) return;
  lastToolBeforePage ??= Math.max(tools.web || 0, tools.doc || 0);
  const since = lastQuestionAt || lastToolBeforePage;
  document.getElementById('lampW').className = tools.web > since ? 'on' : '';
  document.getElementById('lampD').className = tools.doc > since ? 'on' : '';
}

const loadedModel = () => modelState.models.find((model) => model.state === 'loaded') || null;
/** @param {number} count */
const formatTokens = (count) => (count >= 1048576 ? count / 1048576 + 'M' : Math.round(count / 1024) + 'k');

/* the inner area of the hardware panel */
function modelArea() {
  const { L1, pw, top, u } = JarvisHud.layout(innerWidth, innerHeight);
  return { left: L1 + 28 * u, width: pw - 56 * u, top, u };
}

function placeModelControls() {
  const { left, width, top, u } = modelArea();
  const px = (/** @type {number} */ value) => value + 'px';
  /** @param {HTMLElement} element  @param {number} y  @param {Partial<CSSStyleDeclaration>} style */
  const place = (element, y, style) => Object.assign(element.style, { left: px(left), top: px(top + y * u), ...style });
  place(modelName, 72, { width: px(width), height: px(32 * u), lineHeight: px(30 * u) });
  place(modelSettings, 130, { width: px(width), fontSize: px(12 * u) });
  place(modelStatus, 166, { fontSize: px(11 * u) });
  place(lampBox, 186, { fontSize: px(Math.max(10, 11 * u)) });
  place(modelList, 104, { minWidth: px(width), fontSize: px(13 * u) });
  renderModelControls();
}

/** @typedef {'reasoning'|'thinking'} ModelSwitch */
/** @param {HTMLButtonElement} button  @param {string} label  @param {?HudModel} model  @param {ModelSwitch} capability */
function renderSwitch(button, label, model, capability) {
  const checking = Boolean(model && !model.caps);
  const available = Boolean(model && model.caps && model.caps[capability]);
  const on = available && model[capability];
  let status = on ? 'ON' : 'OFF';
  if (checking) status = 'CHECKING...';
  else if (!available) status = 'N/A';
  button.disabled = !available;
  button.style.opacity = available ? '' : '.35';
  button.style.cursor = available ? 'pointer' : 'default';
  button.className = on ? 'on' : '';
  button.textContent = label + ' ' + status;
}

/** @param {?HudModel} model */
function modelStatusText(model) {
  const error = modelState.actionError || modelState.error;
  if (error) return 'ERROR: ' + error;
  if (modelState.loading) return 'Loading... this takes about 10-15 seconds';
  if (!model) return '';
  return 'CONTEXT LOADED: ' + (model.loaded_ctx || '?') + '  /  MODEL MAX: ' + formatTokens(model.max);
}

function renderModelControls() {
  const model = loadedModel();
  const { width, u } = modelArea();
  let name = model ? model.id : 'NO MODEL LOADED';
  if (modelState.loading) name = 'LOADING ' + modelState.loading;
  modelName.textContent = name.toUpperCase() + ' \u25BE';
  modelName.style.fontSize = Math.min(24 * u, width / ((name.length + 2) * 0.62)) + 'px';
  document.getElementById('lampG').textContent = model && model.size_gb ? model.size_gb + ' GB' : '';
  renderSwitch(reasoningButton, 'REASONING', model, 'reasoning');
  renderSwitch(thinkingButton, 'THINKING', model, 'thinking');
  if (document.activeElement !== contextInput) contextInput.value = String(model ? model.context : 8192);
  if (model && model.max) contextInput.max = String(model.max);
  const needsReload = model && model.loaded_ctx && Number(contextInput.value) !== model.loaded_ctx;
  applyButton.style.display = needsReload ? '' : 'none';
  modelStatus.textContent = modelStatusText(model);
}

function closeModelList() {
  modelState.listOpen = false;
  modelList.style.display = 'none';
}

function fillModelList() {
  const isLoaded = (/** @type {HudModel} */ model) => model.state === 'loaded';
  const loadedFirst = [...modelState.models].sort((a, b) => Number(isLoaded(b)) - Number(isLoaded(a)) || a.id.localeCompare(b.id));
  modelList.replaceChildren(
    ...loadedFirst.map((model) => {
      const row = JarvisHud.newElement('div', isLoaded(model) ? 'cur' : '');
      const size = model.size_gb ? model.size_gb + ' GB' : 'max ' + formatTokens(model.max);
      const marker = isLoaded(model) ? '\u25CF ' : '\u00A0\u00A0';
      row.textContent = marker + model.id + '    ctx ' + model.context + ' / ' + size;
      row.onclick = () => {
        closeModelList();
        loadModel(model.id);
      };
      return row;
    }),
  );
}

async function pollModels() {
  if (document.hidden && !modelState.loading) return;
  try {
    const { models, loading, error } = await JarvisHud.helperAnswer('/m/list'); // its error is news
    Object.assign(modelState, { models: models || [], loading: loading || null, error: error || null });
  } catch {
    return; // helper offline: keep the last model list
  }
  renderModelControls();
  if (modelState.listOpen) fillModelList();
}

/** Asks the helper for something the user clicked; a refusal is shown until the next click.
 *  @param {string} path  @param {Record<string, string|number>} parameters  @returns {Promise<boolean>} true = done */
async function requestModelAction(path, parameters) {
  modelState.actionError = null;
  try {
    const query = Object.entries(parameters).map(([name, value]) => name + '=' + encodeURIComponent(value));
    await JarvisHud.helperJson(path + '?' + query.join('&'));
    return true;
  } catch (error) {
    modelState.actionError = error.message;
    renderModelControls();
    return false;
  }
}

/** @param {ModelSwitch|'context'} name  @param {number} value  @returns {Promise<boolean>} true = the helper took it */
async function setModelOption(name, value) {
  const model = loadedModel();
  return Boolean(model) && requestModelAction('/m/set', { model: model.id, [name]: value });
}

/** @param {ModelSwitch|'context'} name  @param {number} value */
async function changeModelOption(name, value) {
  if (await setModelOption(name, value)) await pollModels();
}

/** @param {string} id */
async function loadModel(id) {
  if (!(await requestModelAction('/m/load', { model: id }))) return;
  Object.assign(modelState, { loading: id, error: null });
  renderModelControls();
  let polls = 0;
  const timer = setInterval(async () => {
    await pollModels();
    polls++;
    if (!modelState.loading || polls > MODEL_LOAD_POLLS) clearInterval(timer);
  }, 2000);
}

function startModels() {
  onHardware((status) => updateLamps(status.tools));
  modelName.onclick = () => {
    if (modelState.listOpen) {
      closeModelList();
      return;
    }
    modelState.listOpen = true;
    fillModelList();
    modelList.style.display = 'block';
  };
  document.addEventListener('click', (event) => {
    if (modelState.listOpen && !modelList.contains(/** @type {Node} */ (event.target)) && event.target !== modelName) closeModelList();
  });
  const toggleModelOption = (/** @type {ModelSwitch} */ option) => () => {
    const model = loadedModel();
    if (model) changeModelOption(option, model[option] ? 0 : 1);
  };
  reasoningButton.onclick = toggleModelOption('reasoning');
  thinkingButton.onclick = toggleModelOption('thinking');
  contextInput.onchange = () => {
    const model = loadedModel();
    if (!model) return;
    const context = Math.max(1024, Math.min(Number(contextInput.value) || 8192, model.max || 1048576));
    contextInput.value = String(context);
    changeModelOption('context', context);
  };
  contextInput.onkeydown = (event) => {
    if (event.key === 'Enter') contextInput.blur();
  };
  applyButton.onclick = async () => {
    const model = loadedModel();
    if (model && (await setModelOption('context', Number(contextInput.value)))) loadModel(model.id);
  };

  addEventListener('resize', placeModelControls);
  placeModelControls();
  pollModels();
  setInterval(pollModels, 3000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) pollModels();
  });
}
