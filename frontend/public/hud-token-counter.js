/* The token counter in the corner of the chat box (SHOW TOKENS in the settings): the numbers of the last answer count up. */
/* exported showTokenCount */
const showTokenCount = (() => {
  'use strict';
  const COUNT_UP_MS = 700;
  /** @type {?HTMLElement} */
  let box = null;
  let animation = 0;

  /** @param {{completion_tokens?: number, prompt_tokens?: number, total_tokens?: number}} usage  @param {number} ms */
  function tokenCounts(usage, ms) {
    const reply = usage.completion_tokens || 0;
    return {
      reply,
      perSecond: ms > 0 ? reply / (ms / 1000) : 0,
      context: usage.total_tokens || reply + (usage.prompt_tokens || 0),
    };
  }

  function makeBox() {
    JarvisHud.addStyleSheet(`
#jvTok{position:fixed;z-index:30;display:none;padding:3px 8px;border:1px solid rgba(60,190,235,.35);
  background:rgba(0,0,0,.55);color:rgb(60,190,235);font:10px "HUD Mono",Consolas,monospace;font-variant-numeric:tabular-nums;
  pointer-events:none}
#jvTok b{color:#cfeefa;font-weight:normal}`);
    const element = JarvisHud.newElement('div');
    element.id = 'jvTok';
    document.body.appendChild(element);
    return element;
  }

  /** Lower right corner of the chat box; on the phone above it, left of the trash button.
   *  @param {HTMLElement} counter  @param {HTMLElement} log */
  function place(counter, log) {
    const area = log.getBoundingClientRect();
    const [left, top] = window.PHN
      ? [area.right - counter.offsetWidth - 34, area.top - counter.offsetHeight - 7]
      : [area.right - counter.offsetWidth - 10, area.bottom - counter.offsetHeight - 8];
    counter.style.left = left + 'px';
    counter.style.top = top + 'px';
  }

  function hide() {
    if (box) box.style.display = 'none';
  }

  JarvisSettings.onChange(() => {
    if (!window.HUDS.tokens) hide();
  });

  /** usage: the token counts of the server, ms: how long the answer took
   *  @param {?{completion_tokens?: number, prompt_tokens?: number, total_tokens?: number}} usage  @param {number} ms */
  return (usage, ms) => {
    const log = document.getElementById('log');
    if (!window.HUDS.tokens || !usage || !log) {
      hide();
      return;
    }
    const counter = (box ??= makeBox());
    const counts = tokenCounts(usage, ms);
    const startedAt = performance.now();
    cancelAnimationFrame(animation);
    counter.style.display = 'block';
    const step = () => {
      const progress = Math.min(1, (performance.now() - startedAt) / COUNT_UP_MS);
      const shown = (/** @type {number} */ count) => Math.round(count * (1 - Math.pow(1 - progress, 3)));
      counter.innerHTML = '<b>' + shown(counts.reply) + '</b> tok · <b>' + shown(counts.perSecond) +
        '</b> tok/s · ctx <b>' + shown(counts.context).toLocaleString('en') + '</b>';
      place(counter, log);
      if (progress < 1) animation = requestAnimationFrame(step);
    };
    step();
  };
})();
