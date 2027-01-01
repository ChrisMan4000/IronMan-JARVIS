/* A question's way through the HUD: attachments, shortcuts that need no model (lights, heating, document count, last
   sources), the request to the language model, the fallbacks when the model skipped its search, and the answer in the log. */
/* exported restoreMessage, resetChat, startChat */
const SYSTEM_PROMPT =
  'You are Jarvis, a concise voice assistant. Answer in one to three short sentences of plain text, no markdown. Begin every reply with your real confidence in exactly this form: NN% confidence (0 to 100; never copy an example number). Tools: call the tool first, then answer. Never say you are searching, or that something was switched or changed, unless a tool returned it, and report only what tools returned. Lights: hue tool. Heating, radiators, room temperature: tado_heating. Ventilation, fresh air, Oxxify: oxxify_vent. Sonos, sound bar, Arc, music, volume, favorites, TV sound: sonos_control. News, headlines, weather, prices, sports, elections or anything current or recent, even future dates: always call web_search first, never answer from memory and never refuse. For news, search the latest top headlines right away and never ask which topics first. For long range forecasts say how uncertain they are. For election chances or odds, also search the latest polls and prediction markets (Polymarket, Kalshi), then give a percentage with sources and dates. After every web_search end with one final line in exactly this form: Links: https://full-url-1; https://full-url-2 (full URLs from the results, at most 3). Without it the reply is incomplete. User documents: call oracle_search every time, also for follow-up questions, and never answer from earlier results or memory. For how many documents mention a word, use mode keyword and report its numbers. After oracle_search end with one final line in exactly this form: Sources: exact_file_name_1.pdf; exact_file_name_2.pdf (exact file names, no numbering). Leave out the Links and Sources lines when you did not search. Never claim you cannot give links: the page makes file names and URLs clickable. Wrap every statement about the future in double tildes and put its numbers in double asterisks, for example ~~Tomorrow it will probably be **22** degrees.~~ Use tildes only for the future. Give temperatures in degrees Celsius only, never Fahrenheit. These rules apply in every language, German included: Dokumente, Dateien and Unterlagen mean documents, Licht and Lampe mean lights, Heizung means heating, L\u00fcftung means ventilation, Nachrichten means news.';

let currentModel = JarvisHud.readStorage('jvModel') || 'google/gemma-4-26b-a4b-qat';
/** @typedef {string | {type: string, text?: string, image_url?: {url: string}}[]} MessageContent */
/** @typedef {{role: 'system'|'user'|'assistant', content: MessageContent}} ChatMessage */
/** @typedef {{files: string[], urls: string[]}} Sources */
/** @type {ChatMessage[]} */
const chatMessages = [{ role: 'system', content: SYSTEM_PROMPT }];
let chatGeneration = 0; // +1 on every DELETE CHAT: an answer still on its way is dropped
/** @type {Sources} */
let lastSources = { files: [], urls: [] }; // of the last answer, for "show me the sources"
let lastQuestionAt = 0; // seconds since 1970, 0 = none yet; a tool that ran later than this ran for the last question
let lastAnswerFromWeb = false; // then the next question may be a follow-up that needs a web search too
const MAX_MESSAGES = 22; // the system prompt, the last ten questions with answers and the new question

/* ---------- the chat for the other scripts, which only read the variables above ---------- */
/** @param {'user'|'assistant'} role  @param {string} content */
function restoreMessage(role, content) {
  chatMessages.push({ role, content });
}

/* forgets everything but the system prompt */
function resetChat() {
  chatMessages.length = 1;
  chatGeneration++;
  lastSources = { files: [], urls: [] };
  lastAnswerFromWeb = false;
}

/** The model that LM Studio has loaded answers from now on; kept for the next start.  @param {string} [id] */
function useModel(id) {
  if (!id || id === currentModel) return;
  currentModel = id;
  JarvisHud.writeStorage('jvModel', id);
}

/* ---------- attachment (one image or text file for the next question) ---------- */
/** @typedef {{kind: 'image'|'file', name: string, data: string}} Attachment  data: data URL of the image, or the text */
/** @type {?Attachment} */
let attachment = null;
const chatInput = /** @type {HTMLInputElement} */ (document.getElementById('tIn'));
const attachmentChip = document.getElementById('tChip');
const filePicker = /** @type {HTMLInputElement} */ (document.getElementById('tFile'));
const MAX_IMAGE_SIDE = 1280;
const MAX_FILE_BYTES = 2e6;
const MAX_FILE_CHARS = 20000;

/** @param {?Attachment} value */
function setAttachment(value) {
  attachment = value;
  attachmentChip.style.display = value ? 'inline-block' : 'none';
  attachmentChip.textContent = value
    ? (value.kind === 'image' ? 'IMG ' : 'FILE ') + value.name.slice(0, 22) + '  \u2715'
    : '';
}

function clearAttachment() {
  setAttachment(null);
  filePicker.value = '';
}

/** @param {HTMLImageElement} image  @returns {string} data URL */
function shrinkImage(image) {
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.85);
}

/** @param {File} file  @param {(content: string) => void} onLoad  @returns {FileReader} not reading yet */
function readFile(file, onLoad) {
  const reader = new FileReader();
  reader.onload = () => onLoad(/** @type {string} */ (reader.result));
  reader.onerror = () => couldNotRead(file);
  return reader;
}

/** @param {File} file */
const couldNotRead = (file) => add('sys', 'Could not read ' + file.name);

/** @param {File} file */
function attachImage(file) {
  const reader = readFile(file, (address) => {
    const image = new Image();
    image.onload = () => setAttachment({ kind: 'image', name: file.name, data: shrinkImage(image) });
    image.onerror = () => couldNotRead(file);
    image.src = address;
  });
  reader.readAsDataURL(file);
}

/** @param {File} file */
function attachTextFile(file) {
  const reader = readFile(file, (text) => {
    const data = text.length > MAX_FILE_CHARS ? text.slice(0, MAX_FILE_CHARS) + '\n[truncated]' : text;
    setAttachment({ kind: 'file', name: file.name, data });
  });
  reader.readAsText(file);
}

/** @param {File} [file] */
function attachFile(file) {
  if (!file) return;
  if (/\.(pdf|docx?|xlsx?|pptx?|zip|7z|rar|exe)$/i.test(file.name)) {
    add('sys', 'Not supported: only images and text files');
  } else if (file.type.startsWith('image/')) {
    attachImage(file);
  } else if (file.size < MAX_FILE_BYTES) {
    attachTextFile(file);
  } else {
    add('sys', 'File too large (max 2 MB)');
  }
}

/** Takes the attachment off and returns what to show, what to send, and the image name (an image is sent only once).
 *  @param {string} text  @returns {{text: string, shown: string, content: MessageContent, imageName: ?string}} */
function questionWithAttachment(text) {
  if (!attachment) return { text, shown: text, content: text, imageName: null };
  const { kind, name, data } = attachment;
  clearAttachment();
  if (kind === 'image') {
    const question = text || 'Describe this image.';
    const content = [
      { type: 'text', text: question },
      { type: 'image_url', image_url: { url: data } },
    ];
    return { text: question, shown: question + '  [image: ' + name + ']', content, imageName: name };
  }
  const question = text || 'Please summarize this file.';
  const content = question + '\n\n--- ' + name + ' ---\n' + data;
  return { text: question, shown: question + '  [file: ' + name + ']', content, imageName: null };
}

/* ---------- shortcuts: answered by the helper, without the model ---------- */
/** @typedef {{message: string, speech: string, sources?: Sources}} ShortcutAnswer */
/** @typedef {{run: () => Promise<ShortcutAnswer>, onError: (error: Error) => ShortcutAnswer}} Shortcut */

/** @param {{rooms: string[], state: string}} command  @returns {Promise<ShortcutAnswer>} */
async function switchLights({ rooms, state }) {
  const lines = [];
  let allDone = true;
  for (const room of rooms) {
    const result = await JarvisHud.helperJson('/hue?room=' + encodeURIComponent(room) + '&state=' + state);
    const confirmed = result.ok && /\bverified\b/i.test(result.text) && !/\bpartly\b/i.test(result.text);
    const roomName = room.charAt(0).toUpperCase() + room.slice(1);
    lines.push(confirmed ? roomName + ' lights ' + state + ' (confirmed by the bridge).' : result.text);
    if (!result.ok) allDone = false;
  }
  return {
    message: lines.join(' '),
    speech: allDone ? rooms.join(', ') + ' ' + state + '.' : 'Some of that did not work.',
  };
}

/** @param {{room: string, action: string}} command  @returns {Promise<ShortcutAnswer>} */
async function switchHeating({ room, action }) {
  const result = await JarvisHud.helperJson('/tado?action=' + action + '&room=' + encodeURIComponent(room));
  const done = room + (action === 'resume' ? ' back on schedule.' : ' heating off.');
  return { message: result.text, speech: result.ok ? done : 'That did not work.' };
}

/** @param {string} word  @returns {Promise<ShortcutAnswer>} */
async function countDocuments(word) {
  const { documents, passages, top } = await JarvisHud.helperJson('/count?w=' + encodeURIComponent(word));
  return {
    message:
      `${documents} documents (${passages} passages) in your ORACLE library mention "${word}". ` +
      'The top matches are listed below.',
    speech: documents + ' documents mention ' + word + '.',
    sources: { files: top.slice(0, 8).map((/** @type {{f: string}} */ match) => match.f), urls: [] },
  };
}

/** @type {(what: string) => (error: Error) => ShortcutAnswer} */
const failedWith = (what) => (error) => ({ message: what + error.message, speech: 'That did not work.' });

/** The shortcut that fits this question, or null.  @param {string} text  @returns {?Shortcut} */
function findShortcut(text) {
  const lights = parseLightCommand(text);
  if (lights) return { run: () => switchLights(lights), onError: failedWith('Hue request failed: ') };
  const heating = parseHeatingCommand(text);
  if (heating) return { run: () => switchHeating(heating), onError: failedWith('Tado request failed: ') };
  const word = countQuestion(text);
  if (word) {
    const onError = (/** @type {Error} */ error) => {
      const message = 'I could not count that: ' + error.message;
      return { message, speech: message };
    };
    return { run: () => countDocuments(word), onError };
  }
  const hasSources = lastSources.files.length || lastSources.urls.length;
  if (text.length < 70 && LINK_QUESTION.test(text) && hasSources) {
    const message = 'Here are the sources from my last answer.';
    return { run: async () => ({ message, speech: message, sources: lastSources }), onError: failedWith('') };
  }
  return null;
}

/** @param {string} text  @param {Shortcut} shortcut */
async function answerShortcut(text, shortcut) {
  const generation = chatGeneration;
  add('user', text);
  chatMessages.push({ role: 'user', content: text });
  const { message, speech, sources } = await shortcut.run().catch(shortcut.onError);
  if (generation !== chatGeneration) return;
  chatMessages.push({ role: 'assistant', content: message });
  add('jarvis', message);
  if (sources && (sources.files.length || sources.urls.length)) {
    addSources(sources.files, sources.urls);
    lastSources = sources;
  }
  if (voiceOn) await speak(speech);
}

/* ---------- requests to the language model ---------- */
/** @param {object} body  @param {Record<string, string>} [headers] */
function postChat(body, headers) {
  return fetch('/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ model: currentModel, ...body }),
  });
}

/** @typedef {{choices: {message: {content: string}}[], confidence?: ?number}} ChatResponse */
/** @param {ChatResponse} response */
const replyText = (response) => withoutThinking(response.choices[0].message.content);
/** The reply with the confidence the server measured.  @param {ChatResponse} response */
const ratedReply = (response) => withMeasuredConfidence(replyText(response), response.confidence);

const systemPrompt = () =>
  SYSTEM_PROMPT +
  ' Current date and time: ' +
  new Date().toString().slice(0, 21) +
  '. For news, weather and other current facts, call web_search and summarize the returned results, then end with a Links: line of the result URLs.';

const languageHint = () => replyLanguageHint(window.HUDS.reply_language, recentSpokenLanguage());

/** Light questions go without the older chat, so an old answer is not repeated instead of calling the tool.
 *  @param {string} text  @param {ChatMessage} question  the last of chatMessages  @returns {Promise<string>} */
async function askModel(text, question) {
  const older = LIGHT_WORDS.test(text) ? [question] : chatMessages.slice(1);
  const messages = [{ role: 'system', content: systemPrompt() + languageHint() }, ...older];
  const started = performance.now();
  const response = await postChat({ messages });
  if (!response.ok) throw new Error('Chat failed: ' + response.status);
  const answer = await response.json();
  showTokenCount(answer.usage, performance.now() - started);
  return ratedReply(answer);
}

/* one word with the full instructions, so the first real question is answered faster */
function warmUpModel() {
  const messages = [
    { role: 'system', content: systemPrompt() },
    { role: 'user', content: 'Hi' },
  ];
  postChat({ max_tokens: 1, messages }).catch(() => {}); // server offline: the first question tells
}

/** One question with its own instructions and no tools.  @param {string} instructions  @param {string} text
 *  @returns {Promise<ChatResponse>} */
async function askModelDirect(instructions, text) {
  const messages = [
    { role: 'system', content: instructions },
    { role: 'user', content: text },
  ];
  const response = await postChat({ messages }, { 'X-Jarvis-Direct': '1' });
  if (!response.ok) throw new Error('Chat failed: ' + response.status);
  return response.json();
}

/* ---------- checks and fallbacks after the answer ---------- */
/** @param {'web'|'doc'} tool */
async function ranForThisQuestion(tool) {
  const { tools } = await JarvisHud.helperJson('/');
  return ((tools && tools[tool]) || 0) > lastQuestionAt;
}
const directIntro = () => 'You are J.A.R.V.I.S. Current date: ' + new Date().toDateString() + '. ';

const MAX_FOLLOW_UP_CHARS = 200; // a longer text is a question of its own, and the helper cuts a search there

/** A question right after a web answer, as a search that stands on its own ("the violence was in Berlin" -> "violence Berlin New
 *  Year's Eve"); '' when it needs no web search.  @param {string} text  @returns {Promise<string>} */
async function followUpSearch(text) {
  const earlier = chatMessages
    .slice(1, -1)
    .slice(-4)
    .map(({ role, content }) => role + ': ' + (typeof content === 'string' ? content.slice(0, 400) : ''));
  const answer = await askModelDirect(
    directIntro() +
      'Write the web search query for the last message of a chat. The last message may be a question, or only a short statement, correction or added detail about the topic of the chat. The query must make sense without the chat: always name the event the chat is about, the place, and month and year for a recent event. Example: the chat is about the Carnival parade in Rio, the last message is "the accident was at the harbour", the query is: Carnival parade Rio harbour accident February 2026. Write only NONE if the last message is thanks, a greeting, small talk, a joke, a calculation, a coding task or a command for lights, music or other devices. Reply with the query or NONE, nothing else.',
    'Chat:\n' + earlier.join('\n') + '\n\nLast message: ' + text,
  );
  const query = replyText(answer).split('\n')[0].replace(/["*`]/g, '').trim();
  return /^none\b/i.test(query) ? '' : query.slice(0, MAX_FOLLOW_UP_CHARS);
}

/** What to search for when the model skipped web_search; '' = nothing.  @param {string} text  @returns {Promise<string>} */
async function missedSearch(text) {
  const followUp = lastAnswerFromWeb && text.length <= MAX_FOLLOW_UP_CHARS ? await orKeepReply(followUpSearch(text)) : '';
  return followUp || (CURRENT_FACTS.test(text) ? text : '');
}

/** Current facts or a follow-up, but the model skipped web_search: the helper searches and the model answers from the results.
 *  @param {string} text  @param {string[]} searchUrls  the found addresses are added here  @returns {Promise<string>} the new
 *  answer or '' */
async function answerFromWeb(text, searchUrls) {
  await new Promise((resolve) => setTimeout(resolve, 1300)); // the helper notes tool calls with a short delay
  if (await ranForThisQuestion('web')) return '';
  const query = await missedSearch(text);
  if (!query) return '';
  const results = await JarvisHud.helperJson('/search?q=' + encodeURIComponent(query));
  if (!results.ok || !results.text) return '';
  searchUrls.push(...(results.text.match(WEB_ADDRESS) || []));
  const question = query === text ? text : text + '\n(asked about: ' + query + ')';
  const answer = await askModelDirect(
    directIntro() +
      'Answer the question briefly using ONLY the web results given. Prefer the newest results, and if they are about an earlier year than asked, say so. End with one final line in exactly this form: Links: https://full-url-1; https://full-url-2 (full URLs from the results, at most 3).',
    question + '\n\nWeb results:\n' + results.text.slice(0, 4000),
  );
  return ratedReply(answer);
}

/** The same for a question about the user's documents when the model skipped oracle_search or named no sources.
 *  @param {string} text  @param {string} reply  @returns {Promise<string>} */
async function answerFromDocuments(text, reply) {
  if ((await ranForThisQuestion('doc')) && /\bSources:/i.test(reply)) return '';
  const results = await JarvisHud.helperJson('/docsearch?q=' + encodeURIComponent(text));
  if (!results.ok || !/Passages from the ORACLE/.test(results.text || '')) return '';
  const answer = await askModelDirect(
    directIntro() +
      'Answer the question in one to three short sentences of plain text, using ONLY the document passages given. Begin with your confidence in exactly this form: NN% confidence, where NN is your real confidence from 0 to 100. End with one extra final line in exactly this form: Sources: exact_file_name_1; exact_file_name_2 (file names exactly as given in the passages).' +
      languageHint(),
    text + '\n\nDocument passages:\n' + results.text.slice(0, 5000),
  );
  return ratedReply(answer);
}

/** @param {Promise<string>} followUp */
async function orKeepReply(followUp) {
  try {
    return await followUp;
  } catch (error) {
    console.warn('follow-up request failed, the first reply stays:', error);
    return '';
  }
}

/** Addresses the server's own web_search returned for this question; null = helper not reachable, links cannot be checked.
 *  @returns {Promise<?string[]>} */
async function serverSearchUrls() {
  try {
    const tools = (await JarvisHud.helperJson('/')).tools || {};
    const found = tools.web_links;
    return (tools.web || 0) > lastQuestionAt && found && found.at >= lastQuestionAt ? found.urls : [];
  } catch {
    return null;
  }
}

/** @typedef {{reply: string, searchUrls: ?string[], fromDocuments: boolean}} CheckedAnswer */
/** Asks the model and repairs its answer; null when the chat was deleted meanwhile.
 *  @param {string} text  @param {ChatMessage} question  @param {boolean} hasImage  @returns {Promise<?CheckedAnswer>} */
async function answerQuestion(text, question, hasImage) {
  const generation = chatGeneration;
  /** @type {string[]} */
  const searchUrls = [];
  let reply = await askModel(text, question);
  if (generation !== chatGeneration) return null;
  let fromDocuments = false;
  const aboutDocuments = DOCUMENT_QUESTION.test(text);
  const mayFollowUp = lastAnswerFromWeb && !aboutDocuments && !LIGHT_WORDS.test(text) && !SMALL_TALK.test(text);
  const mayNeedWeb = CURRENT_FACTS.test(text) || mayFollowUp;
  if (!hasImage && mayNeedWeb) reply = (await orKeepReply(answerFromWeb(text, searchUrls))) || reply;
  if (!hasImage && aboutDocuments) {
    const documentReply = await orKeepReply(answerFromDocuments(text, reply));
    fromDocuments = Boolean(documentReply);
    reply = documentReply || reply;
  }
  const serverUrls = await serverSearchUrls();
  // small models often search but leave out the Links line
  if (serverUrls && serverUrls.length && !hasImage && !/\bLinks:/i.test(reply)) {
    reply += '\nLinks: ' + serverUrls.slice(0, 3).join('; ');
  }
  if (generation === chatGeneration) lastAnswerFromWeb = Boolean(searchUrls.length || (serverUrls && serverUrls.length));
  return { reply, searchUrls: serverUrls && [...searchUrls, ...serverUrls], fromDocuments };
}

/** Shows the answer with only those files and links that a search really returned; returns the text to speak.
 *  @param {CheckedAnswer} answer  @returns {Promise<string>} */
async function showAnswer({ reply, searchUrls, fromDocuments }) {
  const parts = splitReply(reply);
  const urls = searchUrls ? parts.urls.filter((url) => linkFromSearch(url, searchUrls)) : parts.urls;
  const hiddenLinks = parts.urls.length - urls.length;
  let { files } = parts;
  addAnswer(parts.shown);
  if (files.length && !fromDocuments) {
    const searched = await ranForThisQuestion('doc').catch(() => true); // helper not reachable: keep the files
    if (!searched) {
      addNote('src', 'NOTE: document search did not run, sources hidden: ' + files.join('; '), WARNING_STYLE);
      files = [];
    }
  }
  addSources(files, urls);
  if (hiddenLinks) {
    const links = hiddenLinks > 1 ? ' links' : ' link';
    addNote('lnk', '(' + hiddenLinks + links + ' hidden: not from a web search)', { opacity: '.6' });
  }
  if (files.length || urls.length) lastSources = { files, urls };
  return parts.spoken;
}

/** One question from start to end.  @param {string} input
 *  @param {?HeardMood} [heardMood]  what the voice engine heard in a spoken question (hud-mood.js) */
async function ask(input, heardMood) {
  if (!attachment) {
    if (JarvisHud.handleAsk(input)) return;
    const shortcut = findShortcut(input);
    if (shortcut) {
      await answerShortcut(input, shortcut);
      return;
    }
  }
  const generation = chatGeneration;
  const { text, shown, content, imageName } = questionWithAttachment(input);
  add('user', shown);
  lastQuestionAt = Date.now() / 1000;
  noteQuestion();
  const mood = heardMood && window.jvMoodTag ? window.jvMoodTag(text, heardMood) : { tag: '', voiceStyle: '' };
  /** @type {ChatMessage} */
  const question = { role: 'user', content: typeof content === 'string' ? mood.tag + content : content };
  chatMessages.push(question);
  if (chatMessages.length > MAX_MESSAGES) chatMessages.splice(1, chatMessages.length - MAX_MESSAGES);
  let answer;
  try {
    answer = await answerQuestion(text, question, Boolean(imageName));
  } catch (error) {
    const index = chatMessages.indexOf(question);
    if (index >= 0) chatMessages.splice(index, 1);
    throw error;
  }
  if (!answer || generation !== chatGeneration) return;
  // the mood counts for this question only, and an image is not sent again with every later question
  question.content = imageName ? text + ' [image "' + imageName + '" was attached here]' : content;
  chatMessages.push({ role: 'assistant', content: answer.reply });
  const spoken = await showAnswer(answer);
  if (voiceOn) await speak(spoken, mood.voiceStyle);
}

/** ask() with the state shown on the ring; an error becomes a line in the log.
 *  @param {string} text  @param {?HeardMood} [heardMood] */
async function askSafely(text, heardMood) {
  setVoiceState('thinking');
  try {
    await ask(text, heardMood);
  } catch (error) {
    add('sys', error.message);
  }
}

/* ---------- input line ---------- */
async function sendTyped() {
  const text = chatInput.value.trim();
  if (!text && !attachment) return;
  if (voiceState === 'thinking') {
    add('sys', 'Still working - try again in a moment');
    return;
  }
  chatInput.value = '';
  if (voiceOn && (voiceState === 'listening' || voiceState === 'speaking')) {
    askAfterTurn(text);
    return;
  }
  await askSafely(text);
  continueListening();
}

function startChat() {
  onHardware((status) => useModel(status.model));
  attachmentChip.onclick = clearAttachment;
  document.getElementById('tClip').onclick = () => filePicker.click();
  filePicker.onchange = () => attachFile(filePicker.files[0]);
  document.getElementById('tSend').onclick = sendTyped;
  chatInput.onkeydown = (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    sendTyped();
  };
  addEventListener('dragover', (event) => event.preventDefault());
  addEventListener('drop', (event) => {
    event.preventDefault();
    attachFile(event.dataTransfer.files[0]);
  });
  addEventListener('paste', (event) => {
    const files = event.clipboardData && event.clipboardData.files;
    if (files && files[0]) attachFile(files[0]);
  });
  setTimeout(warmUpModel, 4000);
}
