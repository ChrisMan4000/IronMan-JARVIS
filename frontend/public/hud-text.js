/* Pure text functions of the HUD: what a question asks for, how an answer is split into text, sources and links,
   how an answer is turned into words and pieces for the voice, and in which language. No page access here, so tests can run it alone.
   Loaded in <head>, before the chat and voice scripts that use it. */
/* exported splitReply, linkFromSearch, markFuture, parseLightCommand, parseHeatingCommand, countQuestion, cleanForSpeech,
   sayable, speechPieces, isInterruption, withoutThinking, withMeasuredConfidence, LINK_QUESTION, LIGHT_WORDS, CURRENT_FACTS, SMALL_TALK,
   DOCUMENT_QUESTION, SPOKEN_LANGUAGES, replyLanguageHint, speechLanguage */

/* ---------- which question is it ---------- */
const LINK_QUESTION = /\b(links?|sources?|urls?|file ?names?|references?)\b/i;
const LIGHT_WORDS = /\b(lights?|lamps?|hue|licht|lichter|lampen?)\b/i;
/* an answer to these needs no search, so the model is not asked for one */
const SMALL_TALK =
  /^(?:ok(?:ay)?|thanks?|thank you|danke|cool|great|super|nice|good|hi|hello|hallo|bye|tsch\u00fcss|stopp?)\b[^?\d]{0,20}$/i;
const CURRENT_FACTS =
  /\b(weather|forecast|temperature|news|headlines?|today|tonight|tomorrow|latest|right now|price of|stock|score|who won|exchange rate|wetter|nachrichten|aktuell|heute|morgen|kurs)\b/i;
const DOCUMENT_QUESTION = new RegExp(
  [
    '\\b(?:my|our)\\s+(?:documents?|docs|files?|pdfs?|papers?|reports?|library)\\b',
    '\\boracle\\s+library\\b',
    '\\b(?:documents?|files?)\\s+(?:say|mention|state|discuss|contain)\\b',
    '\\b(?:meine[nrms]?|unsere[nrms]?)\\s+(?:dokument(?:e|en)?|dateien|datei|pdfs?|unterlagen|berichte?n?|papiere?n?|bibliothek)\\b',
    '\\b(?:dokumente|dateien|unterlagen)\\s+(?:sagen|erw\u00e4hnen|besagen|enthalten|behandeln)\\b',
  ].join('|'),
  'i',
);

/** The word of "how many documents mention X", else null.
 *  @param {string} text */
function countQuestion(text) {
  const asksCount = /\bhow many\b/i.test(text);
  if (!asksCount || !/\b(files?|documents?|docs?|pdfs?|papers?|reports?|books?|passages?)\b/i.test(text)) return null;
  const quoted = text.match(/["'\u201c\u2018]([^"'\u201d\u2019]{2,60})["'\u201d\u2019]/);
  if (quoted) return quoted[1].trim();
  const named =
    text.match(/\b(?:word|term|phrase)\s+([\w-]+)/i) ||
    text.match(/\b(?:mention(?:s|ing)?|contain(?:s|ing)?|include[s]?|about)\s+(?:the\s+)?([\w-]+)/i);
  return named ? named[1] : null;
}

/* light commands, one pattern per way to say it */
const LIGHT_STATE_THEN_ROOM =
  /^\W*(?:please\s+)?(?:turn|switch)\s+(on|off)\s+(?:the\s+)?(?:lights?\s+(?:in|of|at)\s+)?(?:the\s+)?(.+?)(?:\s+(?:lights?|lamps?))?\W*$/i;
const LIGHT_ROOM_THEN_STATE =
  /^\W*(?:please\s+)?(?:turn|switch)\s+(?:the\s+)?(.+?)\s+(?:lights?|lamps?)\s+(on|off)\W*$/i;
const LIGHT_STATE_IN_ROOM =
  /^\W*(?:please\s+)?(?:turn|switch)\s+(?:the\s+)?(?:lights?|lamps?)\s+(on|off)\s+(?:in|of|at)\s+(?:the\s+)?(.+?)\W*$/i;
const LIGHT_GERMAN_ORDER =
  /^\W*(?:(?:hey\s+)?jarvis\W+)?(?:ich\s+|kannst\s+du\s+|k\u00f6nntest\s+du\s+|w\u00fcrdest\s+du\s+)?(?:bitte\s+)?(?:schalte|schalt|schaltest|mach|mache|machst)\s+(?:bitte\s+|mal\s+|doch\s+)*(.+?)\s+(an|aus|ein|on|off|einschalten|ausschalten|anmachen|ausmachen)\W*$/i;
const LIGHT_GERMAN_REQUEST =
  /^\W*(?:(?:hey\s+)?jarvis\W+)?(?:kannst|k\u00f6nntest|w\u00fcrdest)\s+du\s+(?:bitte\s+|mal\s+|doch\s+)*(.+?)\s+(einschalten|ausschalten|anmachen|ausmachen)\W*$/i;
const GERMAN_FILLERS = /\b(?:das|die|den|der|im|in|vom|von|bitte|mal|doch|licht|lichter|lampen?|lights?|lamps?)\b/gi;

/** @param {string} text */
function matchLightCommand(text) {
  let m = text.match(LIGHT_STATE_THEN_ROOM);
  if (m) return { state: m[1], room: m[2] };
  m = text.match(LIGHT_ROOM_THEN_STATE);
  if (m) return { state: m[2], room: m[1] };
  m = text.match(LIGHT_STATE_IN_ROOM);
  if (m) return { state: m[1], room: m[2] };
  m = text.match(LIGHT_GERMAN_ORDER) || text.match(LIGHT_GERMAN_REQUEST);
  if (!m) return null;
  return {
    state: /^(aus|off|ausschalten|ausmachen)$/i.test(m[2]) ? 'off' : 'on',
    room: m[1].replace(GERMAN_FILLERS, ' ').replace(/\s+/g, ' ').trim(),
  };
}

/* words that name no single room: "all lights", "das ganze Haus" */
const MANY_ROOMS =
  /(?<!\p{L})(all|every|everything|everywhere|whole|house|lights?|lamps?|alle[nrs]?|\u00fcberall|ganze[nrs]?|haus)(?!\p{L})/iu;

/** {rooms, state} for a clear command that names rooms; null leaves the question to the model ("all lights" too).
 *  @param {string} text */
function parseLightCommand(text) {
  if (!/\b(lights?|lamps?|licht|lichter|lampen?)\b/i.test(text)) return null;
  const command = matchLightCommand(text);
  if (!command) return null;
  const rooms = command.room
    .split(/\s*(?:,|&|\band\b|\bund\b)\s*/i)
    .map((room) => room.replace(/^the\s+/i, '').trim())
    .filter(Boolean);
  if (!rooms.length || rooms.some((room) => MANY_ROOMS.test(room))) return null;
  return { rooms, state: command.state.toLowerCase() };
}

const HEATING_ROOMS = ['living room', 'temp sensor', 'kitchen', 'bathroom'];
const GERMAN_ROOMS = {
  wohnzimmer: 'living room',
  'k\u00fcche': 'kitchen',
  kueche: 'kitchen',
  badezimmer: 'bathroom',
  bad: 'bathroom',
};
const BACK_TO_SCHEDULE =
  /\b(resume|back to (?:the )?schedule|on (?:the )?schedule|(?:stop|end|cancel) (?:the )?boost|zur\u00fcck zum zeitplan|wieder (?:nach )?(?:dem )?zeitplan|nach (?:dem )?zeitplan|boost beenden|automatik)\b/i;
const SWITCH_OFF_ENGLISH = /\b(?:turn|switch)\b.*\boff\b/i;
const SWITCH_OFF_GERMAN =
  /\b(?:schalte|schalt|mach|mache|stelle|stell)\b.*\b(?:aus|ab)\b|\b(?:ausschalten|abschalten|ausmachen|abstellen)\b/i;
const HEATING_DEVICE = /\b(heating|heater|radiators?|thermostats?|heizung(?:en)?|heizk\u00f6rper|thermostate?)\b/i;

/** {room, action} for "off" or "back on schedule" in exactly one room; a temperature or the whole house goes to the model.
 *  @param {string} text */
function parseHeatingCommand(text) {
  if (/\d/.test(text) || /\b(all|every|everything|whole|house|alles?|ganze[nrs]?|haus)\b/i.test(text)) return null;
  if (!HEATING_DEVICE.test(text) && !/\b(schedule|boost|zeitplan)\b/i.test(text)) return null;
  const lower = text.toLowerCase();
  const rooms = new Set(HEATING_ROOMS.filter((room) => lower.includes(room)));
  for (const [german, room] of Object.entries(GERMAN_ROOMS)) {
    if (new RegExp('\\b' + german + '\\b').test(lower)) rooms.add(room);
  }
  if (rooms.size !== 1) return null;
  const [room] = rooms;
  if (BACK_TO_SCHEDULE.test(text)) return { room, action: 'resume' };
  const switchOff = SWITCH_OFF_ENGLISH.test(text) || SWITCH_OFF_GERMAN.test(text);
  return switchOff && HEATING_DEVICE.test(text) ? { room, action: 'off' } : null;
}

/* ---------- answers ---------- */
/* "85% confidence", "confidence: 85 %", "(85 percent) confident"; a bare percentage counts only at the very start */
const CONFIDENCE = new RegExp(
  '(?:^(?:NN)?\\d{1,3}(?:\\.\\d+)?\\s?%(?:\\s*confiden(?:ce|t)\\b)?(?!\\s*(?:of|to|off|more|less|higher|lower)\\b)' +
    '|\\bconfiden(?:ce|t)\\b[^\\n\\d%.]{0,25}?\\(?\\d{1,3}(?:\\.\\d+)?\\s?(?:%|percent)\\)?' +
    '|\\(?\\d{1,3}(?:\\.\\d+)?\\s?(?:%|percent)\\)?\\s*(?:level of\\s*)?confiden(?:ce|t)\\b)',
  'gi',
);
const WEB_ADDRESS = /https?:\/\/[^\s;,)\]>"']+/g;
const FUTURE_WORDS =
  /\b(will|won't|tomorrow|tonight|next (week|month|year)|expected|forecast(ed)?|predicted?|likely|probably|going to|in the (coming|next)|by 20\d\d|wird|werden|morgen|heute nacht|n\u00e4chste[nr]? (woche|monat|jahr)|voraussichtlich|wahrscheinlich|vorhersage|prognose|erwartet|bis 20\d\d)\b/i;

/** @param {string} reply */
const withoutThinking = (reply) => (reply || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();

/** Puts the measured confidence (0-100) in place of the number the model guessed; without a measured one the reply stays.
 *  @param {string} reply  @param {?number} [measured] */
function withMeasuredConfidence(reply, measured) {
  if (!reply || typeof measured !== 'number') return reply;
  const guess =
    /^\**\(?(?:NN\s?)?(?:\d{1,3}(?:\.\d+)?|NN)\s?%\)?(?:\s*confiden(?:ce|t)\b|(?=\s*(?:[.:;]|\n)))\**[.,:;]?\**\s*/i;
  return measured + '% confidence. ' + reply.replace(guess, '');
}

/** True when a web search really returned this address (or a longer one under it).
 *  @param {string} url  @param {?string[]} searchUrls */
function linkFromSearch(url, searchUrls) {
  /** @param {string} address */
  const normalize = (address) => {
    try {
      const parsed = new URL(address);
      return (parsed.hostname.replace(/^www\./, '') + parsed.pathname.replace(/\/+$/, '')).toLowerCase();
    } catch {
      return ''; // not an address
    }
  };
  const wanted = normalize(url);
  return (
    Boolean(wanted) &&
    searchUrls.some((found) => {
      const candidate = normalize(found);
      return candidate === wanted || candidate.startsWith(wanted + '/');
    })
  );
}

/** The file names in the text after "Sources:", without list numbers and "(chunk 3)".
 *  @param {string} line */
function sourceFiles(line) {
  return line
    .replace(WEB_ADDRESS, ' ')
    .split(/;|\n/)
    .map((name) =>
      name
        .replace(/^\s*(?:[-\u2022*]|\[\d+\]|\d+[.)])\s*/, '')
        .replace(/\s*\(chunk[^)]*\)\s*$/i, '')
        .replace(/[*`[\]]/g, '')
        .trim(),
    )
    .filter((name) => /\.[A-Za-z0-9]{2,5}$/.test(name));
}

/** Splits a model answer into {shown, files, urls, spoken}; links inside the text move to the LINKS line.
 *  @param {string} reply */
function splitReply(reply) {
  const files = [];
  /** @type {string[]} */
  const urls = [];
  const textLines = [];
  /** @param {string} url */
  const addUrl = (url) => urls.push(url.replace(/[.]+$/, ''));
  const sourcesInText = /([^\n])[ \t]+((?:sources?|links?)[ \t]*:[ \t]*(?:https?:|[^\s;]+\.[A-Za-z0-9]{2,5}))/gi;
  for (const line of reply.replace(sourcesInText, '$1\n$2').split('\n')) {
    const sourceLine = line.match(/^[ \t]*\**(?:sources?|links?)\**[ \t]*:[ \t]*(.*)$/i);
    if (!sourceLine) {
      textLines.push(line);
      continue;
    }
    (sourceLine[1].match(WEB_ADDRESS) || []).forEach(addUrl);
    files.push(...sourceFiles(sourceLine[1]));
  }
  const shown = textLines
    .join('\n')
    .replace(/\[([^\]]*)\]\(\s*(https?:\/\/[^)\s]+)\s*\)/g, (_link, label, url) => {
      urls.push(url);
      return label;
    })
    .replace(WEB_ADDRESS, (url) => {
      addUrl(url);
      return '';
    })
    .replace(/^[ \t]*[-*\u2022][ \t]*$\n?/gm, '') // list points that held only an address
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  const spoken = shown
    .replace(new RegExp('(?:' + CONFIDENCE.source + ')[.,:;]?', 'gi'), '')
    .replace(/\[\d+(?:\s*,\s*\d+)*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { shown, files: [...new Set(files)], urls: [...new Set(urls)], spoken: spoken || shown };
}

/** Sentences about the future that the model did not mark get the ~~future~~ marks and **bold** numbers.
 *  @param {string} text */
function markFuture(text) {
  return String(text).replace(/[^\n]+?(?:[.!?]+(?=\s|$)|(?=\n)|$)/g, (sentence) => {
    if (sentence.includes('~~') || /https?:/.test(sentence) || !FUTURE_WORDS.test(sentence)) return sentence;
    const [, before, body, after] = sentence.match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!body) return sentence;
    return before + '~~' + body.replace(/\*\*/g, '').replace(/\d+(?:[.,]\d+)?/g, '**$&**') + '~~' + after;
  });
}

/* ---------- answer -> spoken words ---------- */
/** Temperatures are read aloud in words: 12°C -> 'twelve degrees centigrade', -3 °F -> 'minus three degrees Fahrenheit'.
 *  @param {string} text */
function spokenTemp(text) {
  const temperature = /(?:(?<![\w.])(-|\u2212)\s?)?(\d+(?:[.,]\d+)?)\s*(?:°\s*([CF])\b|\u2103|\u2109|°)/gi;
  return text.replace(temperature, (match, minus, number, letter) => {
    let scale = (letter || '').toUpperCase();
    if (match.includes('\u2109')) scale = 'F';
    else if (match.includes('\u2103')) scale = 'C';
    const scaleWord = { C: ' centigrade', F: ' Fahrenheit' }[scale] || '';
    return (minus ? 'minus ' : '') + number + (number === '1' ? ' degree' : ' degrees') + scaleWord;
  });
}

/* what is never read aloud: web addresses, the ~~ and ** marks and the source list. Markdown links keep their text, and there is
   no comma pause after the confidence phrase. Used by both voices. */
/** @param {string} text */
function cleanForSpeech(text) {
  return spokenTemp(text)
    .replace(/\[([^\]]*)\]\(\s*[^)\s]*\)/g, '$1')
    .replace(/(?:https?:\/\/|www\.)\S+/gi, '')
    .replace(/[*#`_>~]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/(\d+\s?%\s*confidence)\s*,/gi, '$1')
    .trim()
    .replace(/\s*\bSources?:.*$/i, '')
    .trim();
}

/** @typedef {{units: Record<string, string>, words: [RegExp, string][]}} SpokenForms */
/** @type {SpokenForms} */
const SPOKEN_GERMAN = {
  units: { '%': 'Prozent', '\u20ac': 'Euro', $: 'Dollar', '\u00a3': 'Pfund' },
  words: [
    [/\busw\.(?=\s+[A-Z\u00c4\u00d6\u00dc]|\s*$)/g, 'und so weiter.'],
    [/\bz\.\s?B\./gi, 'zum Beispiel'],
    [/\bd\.\s?h\./gi, 'das hei\u00dft'],
    [/\bu\.\s?a\./gi, 'unter anderem'],
    [/\busw\./gi, 'und so weiter'],
    [/\bbzw\./gi, 'beziehungsweise'],
    [/\bca\./gi, 'circa'],
    [/\bevtl\./gi, 'eventuell'],
    [/\bggf\./gi, 'gegebenenfalls'],
    [/\binkl\./gi, 'inklusive'],
    [/\bzzgl\./gi, 'zuz\u00fcglich'],
    [/\bvgl\./gi, 'vergleiche'],
    [/\bbspw\./gi, 'beispielsweise'],
    [/\bNr\./g, 'Nummer'],
    [/\bDr\./g, 'Doktor'],
    [/\bProf\./g, 'Professor'],
    [/\bMio\./g, 'Millionen'],
    [/\bMrd\./g, 'Milliarden'],
    [/\bkm\/h\b/gi, 'Kilometer pro Stunde'],
    [/\s?&\s?/g, ' und '],
    [/\bdegrees? centigrade\b/gi, 'Grad Celsius'],
    [/\bdegrees? Fahrenheit\b/gi, 'Grad Fahrenheit'],
  ],
};
/** @type {SpokenForms} */
const SPOKEN_ENGLISH = {
  units: { '%': 'percent', '\u20ac': 'euros', $: 'dollars', '\u00a3': 'pounds' },
  words: [
    [/\betc\.(?=\s+[A-Z]|\s*$)/g, 'et cetera.'],
    [/\be\.\s?g\./gi, 'for example'],
    [/\bi\.\s?e\./gi, 'that is'],
    [/\betc\./gi, 'et cetera'],
    [/\bvs\.?(?=\s)/gi, 'versus'],
    [/\bapprox\./gi, 'approximately'],
    [/\bincl\./gi, 'including'],
    [/\bMrs\./g, 'Missus'],
    [/\bMr\./g, 'Mister'],
    [/\bDr\./g, 'Doctor'],
    [/\bProf\./g, 'Professor'],
    [/\bkm\/h\b/gi, 'kilometres per hour'],
    [/\s?&\s?/g, ' and '],
  ],
};

/* short forms, %, money and units are read as words, English or German (same list as voice-engine speakable.py);
   also stops a sentence cut after 'z.B.' or 'e.g.' */
/** @param {string} text  @param {string} language */
function sayable(text, language) {
  const { units, words } = /^de/i.test(language || '') ? SPOKEN_GERMAN : SPOKEN_ENGLISH;
  const number = '(\\d+(?:[.,]\\d+)*)';
  let spoken = text;
  for (const [shortForm, inWords] of words) spoken = spoken.replace(shortForm, inWords);
  return spoken
    .replace(new RegExp(number + '\\s?%', 'g'), (_match, amount) => amount + ' ' + units['%'])
    .replace(new RegExp('([\u20ac$\u00a3])\\s?' + number, 'g'), (_match, sign, amount) => amount + ' ' + units[sign])
    .replace(new RegExp(number + '\\s?([\u20ac$\u00a3])', 'g'), (_match, amount, sign) => amount + ' ' + units[sign])
    .replace(new RegExp(number + '\\s?EUR\\b', 'g'), (_match, amount) => amount + ' ' + units['\u20ac'])
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** Joins neighbours until a piece has at least `min` characters; the last one may be shorter.
 *  @param {string[]} parts  @param {number} min */
function joinShort(parts, min) {
  const joined = [];
  let current = '';
  for (const part of parts) {
    current += (current ? ' ' : '') + part;
    if (current.length >= min) {
      joined.push(current);
      current = '';
    }
  }
  if (current) joined.push(current);
  return joined;
}

/** Where to cut a long piece near `limit`: at a sentence end, a comma or before a joining word, never inside a phrase; -1 = nowhere.
 *  @param {string} text  @param {number} limit */
function cutPoint(text, limit) {
  if (text.length <= limit + 10) return -1;
  const sentenceEnd = text.search(/[.!?]["')\]]*\s/);
  if (sentenceEnd >= 11 && sentenceEnd <= limit + 20) return sentenceEnd + 1;
  const comma = text.slice(limit - 5, limit + 30).search(/[,;:]\s/);
  if (comma >= 0 && text.length - (limit - 5 + comma) > 25) return limit - 4 + comma;
  const joiningWord =
    /\s(?:and|but|with|while|which|where|when|because|in|on|at|near|from|to|of|for|by|into|through|over|under|across)\s/i;
  const word = text.slice(limit - 15, limit + 40).search(joiningWord);
  return word >= 0 && text.length - (limit - 15 + word) > 25 ? limit - 15 + word + 1 : -1;
}

/** @param {string[]} pieces  @param {number} index  @param {number} limit */
function splitPiece(pieces, index, limit) {
  const cut = cutPoint(pieces[index], limit);
  if (cut <= 0) return false;
  const head = pieces[index].slice(0, cut).trim();
  const tail = pieces[index].slice(cut).trim();
  if (!head || !tail) return false;
  pieces.splice(index, 1, head, tail);
  return true;
}

/* Splits an answer for the voice. The first pieces are short so the voice starts soon (firstLimit: about how long),
   later ones are longer, because every piece can leave a small gap. */
/** @param {string} text  @param {number} firstLimit */
function speechPieces(text, firstLimit) {
  const sentences = (text.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || [text]).map((s) => s.trim()).filter(Boolean);
  const pieces = joinShort(sentences, 40);
  if (splitPiece(pieces, 0, firstLimit)) splitPiece(pieces, 1, firstLimit * 2);
  const later = joinShort(pieces.slice(2), 120);
  if (later.length > 1 && later.at(-1).length < 40) {
    const rest = later.pop();
    later[later.length - 1] += ' ' + rest;
  }
  return [...pieces.slice(0, 2), ...later];
}

/** What was heard while Jarvis speaks: one short word, or a few words with a stop word in them, means "be quiet".
 *  @param {string} heard */
function isInterruption(heard) {
  const word = heard.replace(/[^A-Za-z0-9 ]/g, '').trim();
  if (word.length >= 2 && word.length <= 9 && !word.includes(' ') && !/^(you|the|uh|um)$/i.test(word)) return true;
  const stopWord = /\b(stop|stopp|halt|quiet|enough|cancel|silence|nope|top|stock|shop|step|stuff|stuck|stub)\b/i; // with common mishearings of "stop"
  return heard.split(/\s+/).length <= 3 && stopWord.test(heard);
}

/* ---------- languages ---------- */
/** the languages Chatterbox can speak  @type {Record<string, string>} */
const SPOKEN_LANGUAGES = {
  ar: 'Arabic', da: 'Danish', de: 'German', el: 'Greek', en: 'English', es: 'Spanish', fi: 'Finnish', fr: 'French',
  he: 'Hebrew', hi: 'Hindi', it: 'Italian', ja: 'Japanese', ko: 'Korean', ms: 'Malay', nl: 'Dutch', no: 'Norwegian',
  pl: 'Polish', pt: 'Portuguese', ru: 'Russian', sv: 'Swedish', sw: 'Swahili', tr: 'Turkish', zh: 'Chinese',
};
/** more languages he can write  @type {Record<string, string>} */
const WRITTEN_LANGUAGES = {
  uk: 'Ukrainian', cs: 'Czech', ro: 'Romanian', hu: 'Hungarian', id: 'Indonesian', vi: 'Vietnamese', th: 'Thai',
  fa: 'Persian',
};
/** @param {string} code */
const languageName = (code) => SPOKEN_LANGUAGES[code] || WRITTEN_LANGUAGES[code] || code;

/** End of the instructions for the language model.
 *  @param {string} replyLanguage  the setting: auto or en  @param {?string} spokenLanguage  of the question, null = typed
 *  @returns {string} */
function replyLanguageHint(replyLanguage, spokenLanguage) {
  if (replyLanguage === 'en') return ' Always reply in English.';
  if (!spokenLanguage || spokenLanguage === 'en') return ' Reply in the same language the user used.';
  const name = languageName(spokenLanguage);
  return ' The user spoke ' + name + '. Reply in ' + name + ' (keep the NN% confidence start).';
}

/** Typed question: told apart by common words.  @param {string} text  @returns {'de'|'en'} */
function germanOrEnglish(text) {
  const words = ' ' + String(text).toLowerCase() + ' ';
  const count = (/** @type {RegExp} */ pattern) => (words.match(pattern) || []).length;
  const german = count(/\s(der|die|das|und|ist|nicht|ich|sie|ein|eine|zu|mit|auf|für|es|sind|wird|heute)\s/g);
  const english = count(/\s(the|and|is|not|you|a|to|with|on|for|it|are|will|today|of)\s/g);
  return german > english ? 'de' : 'en';
}

/** The language Jarvis speaks a text in: the chosen one, else that of the question.
 *  @param {string} text  @param {{tts_language: string, reply_language: string}} settings  @param {?string} spokenLanguage
 *  @returns {string} */
function speechLanguage(text, settings, spokenLanguage) {
  if (settings.tts_language && settings.tts_language !== 'auto') return settings.tts_language;
  if (settings.reply_language === 'en') return 'en';
  if (spokenLanguage && spokenLanguage !== 'en' && spokenLanguage !== 'de') {
    return SPOKEN_LANGUAGES[spokenLanguage] ? spokenLanguage : 'en';
  }
  return germanOrEnglish(text);
}
