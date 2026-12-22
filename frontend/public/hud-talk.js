/* Voice from a link (phone widget): hud.html?talk=1 switches the voice on, &ask=brief also asks one fixed question.
   Only the fixed questions below work, so a link on another website can never tell Jarvis what to do.
   Leaving the page switches the voice off again. If the browser wants a tap first, a TAP TO TALK screen shows. */
(function () {
  'use strict';
  const q = new URLSearchParams(location.search);
  if (q.get('talk') !== '1' || !window.jvVoice) return;
  const ASK = { brief: 'Give me a short briefing: the weather today and the three most important news headlines.' };
  let ask = Object.hasOwn(ASK, q.get('ask') || '') ? ASK[q.get('ask')] : '', cover = null, starting = false, mic = null;
  history.replaceState(null, '', location.pathname);   // a reload must not open the microphone again
  const wait = ms => new Promise(r => setTimeout(r, ms));
  async function until(test, ms) { for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (test()) return true; return !!test() }
  const isOn = () => window.jvVoice.isOn(), off = () => { if (isOn()) window.jvVoice.toggle() };
  const live = () => !!(window.jvQvKind && window.jvQvKind() !== null);   // the live voice engine is connected

  /* an older tab of this page must not listen too */
  const tabs = window.BroadcastChannel ? new BroadcastChannel('jarvis-talk') : null;
  if (tabs) { tabs.onmessage = off; tabs.postMessage('off') }
  /* the phone page keeps its microphone open and overrides stop(): really close it here, so the iPhone's orange dot goes out */
  const release = () => { if (mic) mic.getTracks().forEach(t => MediaStreamTrack.prototype.stop.call(t)); mic = null };
  document.addEventListener('visibilitychange', () => { if (document.hidden) { off(); release() } });

  function showCover(text) {
    if (!cover) {
      cover = document.createElement('button'); cover.id = 'jvTalk'; cover.type = 'button';
      cover.style.cssText = 'position:fixed;inset:0;z-index:99;border:0;background:rgba(2,6,11,.86);color:#19d3ff;font:20px Consolas,Menlo,monospace;letter-spacing:4px;padding:24px';
      cover.onclick = () => { if (ctx) ctx.resume(); start() };
      document.body.append(cover);
    }
    cover.textContent = text;
  }
  async function start() {
    if (starting) return; starting = true;
    try {
      const st = mic = await navigator.mediaDevices.getUserMedia({ audio: true });   // first: iOS allows sound without a tap only while the microphone is open
      if (location.port !== '8443') st.getTracks().forEach(t => t.stop());   // on the PC the voice opens its own
      if (window.HUDS && window.HUDS.qv) await until(live, 3000);
      if (document.hidden) { release(); return }
      if (!isOn()) window.jvVoice.toggle();
      const ok = await until(() => { if (ctx && ctx.state !== 'running') ctx.resume(); return isOn() && ctx && ctx.state === 'running' && state === 'listening' }, 4000);
      if (!ok) { off(); showCover('TAP TO TALK'); return }
      if (cover) { cover.remove(); cover = null }
      if (ask) {
        const text = ask; ask = '';
        if (live()) { await runText(text); if (isOn()) window.listen() }
        else { textPending = text; if (rec && rec.state === 'recording') rec.stop() }
      }
    } catch (e) { off(); showCover('MICROPHONE BLOCKED. ALLOW IT, THEN TAP HERE'); add('sys', 'Microphone error: ' + e.message) }
    finally { starting = false }
  }
  start();
})();
