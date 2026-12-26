/* Keeps the chat in the browser between two visits, with the button that deletes it. */
/* exported startHistory */
const HISTORY_KEY = 'jarvisHist1';
const HISTORY_LENGTH = 40;
let savedHistory = '';

function restoreHistory() {
  if (location.search.includes('fresh')) JarvisHud.writeStorage(HISTORY_KEY, null);
  let saved;
  try {
    saved = JSON.parse(JarvisHud.readStorage(HISTORY_KEY) || '[]');
  } catch {
    return; // saved history unreadable: start empty
  }
  if (!Array.isArray(saved)) return;
  for (const message of saved) {
    if (!message || typeof message.content !== 'string') continue;
    const { role, content } = message;
    if (role !== 'user' && role !== 'assistant') continue;
    restoreMessage(role, content);
    if (role === 'user') add('user', content);
    else addAnswer(splitReply(content).shown);
  }
}

function saveHistory() {
  const messages = chatMessages
    .slice(1)
    .filter((message) => typeof message.content === 'string')
    .slice(-HISTORY_LENGTH);
  const text = JSON.stringify(messages);
  if (text === savedHistory) return;
  JarvisHud.writeStorage(HISTORY_KEY, text);
  savedHistory = text;
}

function deleteHistory() {
  resetChat();
  log.replaceChildren();
  JarvisHud.writeStorage(HISTORY_KEY, null);
  savedHistory = '';
}

/* the second click within three seconds deletes */
function addDeleteButton() {
  const button = JarvisHud.newElement('button');
  button.id = 'hDel';
  button.innerHTML =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 10v7M14 10v7"/></svg>';
  /** @param {boolean} armed */
  const showArmed = (armed) => {
    button.classList.toggle('arm', armed);
    button.title = armed ? 'Click again to delete' : 'Delete chat history';
  };
  JarvisHud.confirmClick(button, showArmed, 3000, deleteHistory);
  document.body.appendChild(button);
}

function startHistory() {
  restoreHistory();
  setInterval(saveHistory, 2000);
  addDeleteButton();
}
