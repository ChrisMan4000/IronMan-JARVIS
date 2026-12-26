// A small stand-in for the browser, just enough to run the classic HUD scripts in Node: elements with a simple HTML
// parser and selectors, recording canvas contexts, and a clock that only moves when a test says so.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const pub = new URL('../../frontend/public/', import.meta.url);
const VOID_TAGS = new Set(['input', 'br', 'img']);
const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"' };
const decode = (html) => html.replace(/&(#?)(\w+);/g, (_, isCode, name) =>
  (isCode ? String.fromCodePoint(Number(name)) : ENTITIES[name]));

class Style {
  set cssText(css) {
    css.split(';').forEach((rule) => {
      const [name, value] = rule.split(':');
      if (value) this[name.trim().replace(/-(\w)/g, (_, c) => c.toUpperCase())] = value.trim();
    });
  }
}

class TextNode {
  constructor(text) { this.nodeValue = text; }
  get textContent() { return this.nodeValue; }
}

function matchesOne(element, selector) {
  // tag, #id, .class and [name=value] in one piece, such as button.on[data-v="1"]
  return selector.match(/^\w+|[#.][\w-]+|\[[^\]]+\]/g).every((part) => {
    if (part[0] === '#') return element.id === part.slice(1);
    if (part[0] === '.') return element.classList.contains(part.slice(1));
    if (part[0] !== '[') return element.tagName === part.toUpperCase();
    const [, name, value] = part.match(/^\[([\w-]+)(?:="?([^"\]]*)"?)?\]$/);
    const own = name.startsWith('data-') ? element.dataset[name.slice(5)] : element[name];
    return value === undefined ? own !== undefined : own === value;
  });
}

function matches(element, selector, scope) {
  const steps = selector.trim().replace(/\s*>\s*/g, ' >').split(/\s+/);
  let current = element;
  if (!matchesOne(current, steps.at(-1).replace('>', ''))) return false;
  for (let i = steps.length - 2; i >= 0; i--) {
    const isDirect = steps[i + 1][0] === '>';
    const wanted = steps[i].replace('>', '');
    const fits = (candidate) => (wanted === ':scope' ? candidate === scope : matchesOne(candidate, wanted));
    current = current.parentNode;
    while (!isDirect && current && !fits(current)) current = current.parentNode;
    if (!current || !fits(current)) return false;
  }
  return true;
}

class FakeElement {
  constructor(tag, page) {
    Object.assign(this, {
      tagName: tag.toUpperCase(), page, childNodes: [], parentNode: null, id: '', dataset: {}, style: new Style(),
      listeners: {}, box: { left: 0, top: 0, width: 100, height: 40 }, value: '', width: 300, height: 150,
    });
    this.classes = new Set();
    const { classes } = this;
    this.classList = {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      contains: (name) => classes.has(name),
      toggle: (name, on = !classes.has(name)) => (on ? classes.add(name) : classes.delete(name)),
    };
  }
  get className() { return [...this.classes].join(' '); }
  set className(names) {
    this.classes.clear();
    names.split(/\s+/).filter(Boolean).forEach((name) => this.classes.add(name));
  }
  get children() { return this.childNodes.filter((node) => node instanceof FakeElement); }
  get firstChild() { return this.childNodes[0] || null; }
  get childElementCount() { return this.children.length; }
  get firstElementChild() { return this.children[0] || null; }
  get options() { return this.children; }
  get selectedOptions() { return this.children.filter((option) => option.value === this.value); }
  set length(count) { this.childNodes.length = count; }
  get isConnected() { return this === this.page.document.documentElement || Boolean(this.parentNode?.isConnected); }
  get offsetWidth() { return this.box.width; }
  get offsetHeight() { return this.box.height; }
  get clientWidth() { return this.box.width; }
  get clientHeight() { return this.box.height; }
  get nextElementSibling() {
    const siblings = this.parentNode.children;
    return siblings[siblings.indexOf(this) + 1] || null;
  }
  get textContent() { return this.childNodes.map((node) => node.textContent).join(''); }
  set textContent(text) { this.childNodes = text === '' ? [] : [new TextNode(String(text))]; }
  set innerHTML(html) {
    this.childNodes = [];
    let parent = this;
    for (const [, closing, tag, attributes, text] of html.matchAll(/<(\/?)(\w+)([^>]*)>|([^<]+)/g)) {
      if (text) parent.append(decode(text));
      else if (closing) parent = parent.parentNode;
      else {
        const element = new FakeElement(tag, this.page);
        for (const [, name, value = ''] of attributes.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) {
          if (name === 'class') element.className = value;
          else if (name === 'style') element.style.cssText = value;
          else if (name.startsWith('data-')) element.dataset[name.slice(5)] = value;
          else element[name] = decode(value);
        }
        parent.append(element);
        if (!VOID_TAGS.has(tag) && !attributes.endsWith('/')) parent = element;
      }
    }
  }
  append(...nodes) {
    nodes.forEach((node) => {
      if (node instanceof FakeElement) {
        node.remove();
        node.parentNode = this;
      }
      this.childNodes.push(node instanceof FakeElement ? node : new TextNode(String(node)));
    });
  }
  appendChild(node) { this.append(node); }
  prepend(node) { this.insertBefore(node, this.firstChild); }
  insertBefore(node, next) {
    this.append(node);
    this.childNodes.pop();
    this.childNodes.splice(next ? this.childNodes.indexOf(next) : this.childNodes.length, 0, node);
  }
  replaceChildren(...nodes) {
    this.childNodes = [];
    this.append(...nodes);
  }
  remove() {
    if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter((node) => node !== this);
    this.parentNode = null;
  }
  removeChild(node) { node.remove(); }
  after(node) { this.parentNode.insertBefore(node, this.nextElementSibling); }
  setAttribute(name, value) { this[name] = value; }
  blur() { this.dispatch('change'); }
  closest(selector) {
    const all = this.page.document.documentElement.querySelectorAll(selector);
    let element = this;
    while (element && !all.includes(element)) element = element.parentNode;
    return element;
  }
  contains(other) { return this === other || this.children.some((child) => child.contains(other)); }
  descendants() { return this.children.flatMap((child) => [child, ...child.descendants()]); }
  querySelectorAll(selectors) {
    const list = selectors.split(',');
    return this.descendants().filter((element) => list.some((selector) => matches(element, selector, this)));
  }
  querySelector(selectors) { return this.querySelectorAll(selectors)[0] || null; }
  getBoundingClientRect() {
    const { left, top, width, height } = this.box;
    return { left, top, width, height, right: left + width, bottom: top + height };
  }
  addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
  dispatch(type, properties = {}) {
    const event = { type, target: this, stopPropagation() {}, preventDefault() {}, ...properties };
    this['on' + type]?.(event);
    (this.listeners[type] || []).forEach((listener) => listener(event));
  }
  click() { this.dispatch('click'); }
  getContext(kind) {
    if (kind !== '2d') return this.page.webgl ? this.page.webgl() : null;
    return (this.context ||= recordingContext(this.page.land));
  }
}

/* the filled world map as pixels, which a recording canvas cannot give */
function landPixels(width, height, land) {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) data[i * 4 + 3] = land((i % width) - 180, 90 - Math.floor(i / width)) ? 255 : 0;
  return data;
}

/* a 2D context that remembers its calls together with the styles at that moment */
function recordingContext(land) {
  const calls = [];
  const tools = { calls, getImageData: (_x, _y, width, height) => ({ data: landPixels(width, height, land) }) };
  return new Proxy({ globalAlpha: 1 }, {
    get(styles, name) {
      if (name in tools) return tools[name];
      if (name in styles) return styles[name];
      return (...args) => {
        calls.push({ name, args, ...styles });
        if (/Gradient$/.test(name)) return { addColorStop() {} };
        return name === 'measureText' ? { width: args[0].length * 5 } : undefined;
      };
    },
  });
}

export function fakeWebgl({ linkFails = false } = {}) {
  // answers like a working graphics card; every getter and creator returns something usable
  const calls = [];
  const gl = new Proxy({}, {
    get(_, name) {
      if (name === 'calls') return calls;
      if (/^[A-Z]/.test(name)) return name;   // constants
      return (...args) => {
        calls.push({ name, args });
        if (name === 'getProgramParameter') return !linkFails;
        if (name === 'getProgramInfoLog') return 'varyings do not match';
        return /^(get|create)/.test(name) ? { name, args, loseContext() {} } : undefined;
      };
    },
  });
  return gl;
}

/* respond(request) answers fetch: a value for 200, {status, body} or a thrown error; page.respond can be replaced later.
   land(lon, lat) says where the filled world map has land */
export function createPage(options = {}) {
  const { width = 1600, height = 900, now = '2026-12-22T10:00:00Z', frameMs = 16, globals = {}, storage = {},
    respond = () => ({}), land = () => false } = options;
  const page = { webgl: null, warnings: [], requests: [], respond, storage, land };
  let clock = new Date(now).getTime();
  const startedAt = clock;
  const timers = new Map();
  let nextId = 1;
  const addTimer = (callback, delay, every) => {
    timers.set(nextId, { callback, at: clock + delay, every });
    return nextId++;
  };
  const elapsed = () => clock - startedAt;
  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [clock])); }
    static now() { return clock; }
  }

  const root = new FakeElement('html', page);
  const document = new FakeElement('#document', page);
  Object.assign(document, {
    documentElement: root, head: new FakeElement('head', page), body: new FakeElement('body', page),
    createElement: (tag) => new FakeElement(tag, page),
    getElementById: (id) => root.querySelector('#' + id),
    createTreeWalker(element) {
      const collect = (node) => (node instanceof TextNode ? [node] : node.childNodes.flatMap(collect));
      const nodes = collect(element);
      return { nextNode() { return (this.currentNode = nodes.shift()) || null; } };
    },
    querySelector: (selector) => root.querySelector(selector),
    querySelectorAll: (selector) => root.querySelectorAll(selector),
  });
  page.document = document;
  root.append(document.head, document.body);
  const windowEvents = new FakeElement('window', page);

  const sandbox = {
    document, Date: FakeDate, NodeFilter: { SHOW_TEXT: 4 }, innerWidth: width, innerHeight: height,
    devicePixelRatio: 1, TypeError, navigator: {}, location: { port: '5173' },
    localStorage: {
      getItem: (key) => (Object.hasOwn(storage, key) ? storage[key] : null),
      setItem: (key, value) => { storage[key] = String(value); },
      removeItem: (key) => { delete storage[key]; },
    },
    console: {
      warn: (...args) => page.warnings.push(args.join(' ')),
      error: (...args) => page.warnings.push(args.join(' ')),
    },
    performance: { now: elapsed },
    getComputedStyle: () => ({ backgroundImage: 'none', backgroundColor: 'rgb(2, 8, 12)' }),
    addEventListener: (type, listener) => windowEvents.addEventListener(type, listener),
    setTimeout: (callback, delay = 0) => addTimer(callback, delay),
    setInterval: (callback, delay) => addTimer(callback, delay, delay),
    clearTimeout: (id) => timers.delete(id),
    clearInterval: (id) => timers.delete(id),
    requestAnimationFrame: (callback) => addTimer(() => callback(elapsed()), frameMs),
    cancelAnimationFrame: (id) => timers.delete(id),
    async fetch(url, options = {}) {
      const { body, method = 'GET' } = options;
      const request = { url, method, body: typeof body === 'string' ? JSON.parse(body) : body };
      page.requests.push(request);
      const answer = await page.respond(request);
      const { status, body: reply } = typeof answer?.status === 'number' ? answer : { status: 200, body: answer };
      return { ok: status < 400, status, json: async () => structuredClone(reply) };
    },
    ...globals,
  };
  sandbox.window = sandbox;
  page.window = vm.createContext(sandbox);
  page.load = (...files) => files.forEach((file) => {
    vm.runInContext(readFileSync(new URL(file, pub), 'utf8'), sandbox, { filename: file });
  });
  page.run = (code) => vm.runInContext(code, sandbox);
  page.byId = document.getElementById;

  page.settle = async () => {   // let promises finish
    for (let i = 0; i < 20; i++) await null;
    await new Promise((resolve) => setImmediate(resolve));
  };
  page.advance = async (ms) => {   // move the clock and run everything that falls due, in order
    const end = clock + ms;
    await page.settle();
    for (;;) {
      const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      const [id, timer] = due;
      clock = Math.max(clock, timer.at);
      if (timer.every) timer.at += timer.every;
      else timers.delete(id);
      timer.callback();
      await page.settle();
    }
    clock = end;
  };
  return page;
}

// values made inside the page have other prototypes, which deepEqual refuses
export const plain = (value) => JSON.parse(JSON.stringify(value));
