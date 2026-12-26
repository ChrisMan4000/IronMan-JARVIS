/* The chat log of the HUD. Everything is inserted as plain text (never as HTML), so text from the web, documents or the
   model cannot inject code; only real http(s) addresses become clickable links. */
/* exported add, addAnswer, addNote, addSources */
const log = document.getElementById('log');
const MAX_LOG_LINES = 400;
const DOCUMENT_URL = JarvisHud.helperUrl('/doc?f=');
const ORANGE = '#ff9a3d';

/** Calls onText for the text between the matches of `pattern` and onMatch for each match.
 *  @param {string} text  @param {RegExp} pattern  @param {(part: string) => void} onText
 *  @param {(match: RegExpMatchArray) => void} onMatch */
function eachPart(text, pattern, onText, onMatch) {
  let position = 0;
  for (const match of text.matchAll(pattern)) {
    onText(text.slice(position, match.index));
    onMatch(match);
    position = match.index + match[0].length;
  }
  onText(text.slice(position));
}

/** @param {HTMLElement} parent  @param {string} tag  @param {string} [className]  @returns {HTMLElement} */
function appendElement(parent, tag, className) {
  const element = JarvisHud.newElement(tag, className);
  parent.appendChild(element);
  return element;
}

/** @param {HTMLElement} parent  @param {string} text */
function putPlain(parent, text) {
  const putString = (/** @type {string} */ part) => parent.appendChild(document.createTextNode(part));
  eachPart(String(text), /https?:\/\/[^\s<>"'\])]+/g, putString, ([url]) => {
    appendLink(parent, url, url).style.color = ORANGE;
  });
}

/** **bold** and *bold* (italic is kept for predictions); "* " at a line start is a bullet.
 *  @param {HTMLElement} parent  @param {string} text */
function putBold(parent, text) {
  const withBullets = String(text).replace(/^([ \t]*)\*[ \t]+/gm, '$1\u2022 ');
  const bold = /\*\*([^*\n]+?)\*\*|\*(?=\S)([^*\n]*?\S)\*/g;
  eachPart(
    withBullets,
    bold,
    (part) => putPlain(parent, part),
    (match) => putPlain(appendElement(parent, 'b'), match[1] || match[2]),
  );
}

/** ~~prediction~~ is shown in italics.  @param {HTMLElement} parent  @param {string} text */
function putText(parent, text) {
  eachPart(
    String(text),
    /~~([^~\n]+?)~~/g,
    (part) => putBold(parent, part),
    (match) => putBold(appendElement(parent, 'i'), match[1]),
  );
}

function trimLog() {
  while (log.childElementCount > MAX_LOG_LINES) log.removeChild(log.firstElementChild);
}

function showNewestLine() {
  trimLog();
  log.scrollTop = log.scrollHeight;
}

/** Adds one line.  @param {'user'|'jarvis'|'sys'} className  @param {string} text */
function add(className, text) {
  putText(appendElement(log, 'div', className), text);
  showNewestLine();
  if (className !== 'user') JarvisHud.logLineAdded(className);
}

/** @param {number} percent */
function confidenceColor(percent) {
  if (percent >= 80) return '#8fe6b8';
  return percent >= 50 ? ORANGE : '#ff4d4d';
}

/** Adds an answer of the model: predictions marked, the confidence in its colour; the onLogLine hooks do not run for it.
 *  @param {string} answer */
function addAnswer(answer) {
  const line = appendElement(log, 'div', 'jarvis');
  const putPart = (/** @type {string} */ part) => part && putText(line, part);
  eachPart(markFuture(answer), CONFIDENCE, putPart, ([phrase]) => {
    let label = phrase.replace(/^NN/i, '');
    if (!/confiden/i.test(label)) label = label.replace(/\s*%/, '%') + ' confidence';
    const mark = appendElement(line, 'span', 'jvConf');
    mark.textContent = label;
    mark.style.fontWeight = 'bold';
    mark.style.color = confidenceColor(Number(phrase.match(/\d{1,3}(?:\.\d+)?/)[0]));
  });
  showNewestLine();
}

/** A small line of the page itself about the sources.
 *  @param {'src'|'lnk'} className  @param {string} text  @param {Partial<CSSStyleDeclaration>} style */
function addNote(className, text, style) {
  const note = appendElement(log, 'div', className);
  Object.assign(note.style, style);
  note.textContent = text;
}

const WARNING_STYLE = { color: ORANGE, fontWeight: 'bold' };

/** @param {string} file  @returns {Promise<boolean>} */
async function documentExists(file) {
  try {
    const response = await fetch(JarvisHud.helperUrl('/docexists?f=' + encodeURIComponent(file)));
    return (await response.json()).exists !== false;
  } catch {
    return true; // helper not reachable: no warning without proof
  }
}

/** Adds the SOURCES line (documents that really exist) and the LINKS line below an answer.
 *  @param {string[]} files  @param {string[]} urls */
async function addSources(files, urls) {
  if (!files.length) {
    showSources([], urls);
    return;
  }
  const exists = await Promise.all(files.map(documentExists));
  files
    .filter((_file, i) => !exists[i])
    .forEach((file) => addNote('src', 'WARNING: source not found: ' + file, WARNING_STYLE));
  showSources(
    files.filter((_file, i) => exists[i]),
    urls,
  );
}

/** @param {string[]} files  @param {string[]} urls */
function showSources(files, urls) {
  if (files.length) {
    const line = appendElement(log, 'div', 'src');
    line.style.color = '#7fdcff';
    for (const file of files) appendLink(line, DOCUMENT_URL + encodeURIComponent(file), file);
  }
  if (urls.length) {
    const line = appendElement(log, 'div', 'lnk');
    line.style.color = '#7fdcff';
    const label = appendElement(line, 'span');
    label.textContent = 'LINKS > ';
    label.style.opacity = '.6';
    for (const url of urls.slice(0, 5)) {
      const host = webHost(url);
      if (!host) continue;
      const link = appendLink(line, url, host);
      link.title = url;
      link.style.cssText = 'color:#ff9a3d;margin-right:.8em;text-decoration:underline';
    }
  }
  showNewestLine();
}

/** @param {HTMLElement} parent  @param {string} href  @param {string} label  @returns {HTMLAnchorElement} opens a new tab */
function appendLink(parent, href, label) {
  const link = /** @type {HTMLAnchorElement} */ (appendElement(parent, 'a'));
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = label;
  return link;
}

/** The site name of an http(s) address, '' for anything else.  @param {string} url */
function webHost(url) {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) ? parsed.hostname.replace(/^www\./, '') : '';
  } catch {
    return ''; // not an address
  }
}
