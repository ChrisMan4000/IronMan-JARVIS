/* Voice from a link (phone widget): hud.html?talk=1 switches the voice on, &ask=brief also asks one fixed question.
   Only the fixed questions below work, so a link on another website can never tell Jarvis what to do.
   Leaving the page switches the voice off again. If the browser wants a tap first, a TAP TO TALK screen shows. */
/* exported startTalk */
function startTalk() {
  const FIXED_QUESTIONS = {
    brief: 'Give me a short briefing: the weather today and the three most important news headlines.',
  };
  const parameters = new URLSearchParams(location.search);
  if (parameters.get('talk') !== '1') return;
  const questionName = parameters.get('ask') || '';
  let question = Object.hasOwn(FIXED_QUESTIONS, questionName) ? FIXED_QUESTIONS[questionName] : '';
  let cover = null;
  let starting = false;
  history.replaceState(null, '', location.pathname); // a reload must not open the microphone again

  const { isOn } = window.jvVoice;
  const switchOff = () => {
    if (isOn()) window.jvVoice.toggle();
  };
  const engineConnected = () => Boolean(window.jvQvLive && window.jvQvLive());

  /** Waits until test() is true, at most `ms`; returns the last answer.
   *  @param {() => any} test  @param {number} ms */
  async function waitFor(test, ms) {
    const end = Date.now() + ms;
    while (!test() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 100));
    return test();
  }

  /* an older tab of this page must not listen too */
  if (window.BroadcastChannel) {
    const tabs = new BroadcastChannel('jarvis-talk');
    tabs.onmessage = switchOff;
    tabs.postMessage('off');
  }

  // a widget page that is left also closes the shared microphone, so the iPhone's orange dot goes out
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    switchOff();
    closeMicrophone();
  });

  /** @param {string} text */
  function showCover(text) {
    if (!cover) {
      cover = document.createElement('button');
      cover.id = 'jvTalk';
      cover.type = 'button';
      cover.style.cssText =
        'position:fixed;inset:0;z-index:99;border:0;background:rgba(2,6,11,.86);color:#19d3ff;' +
        'font:20px "HUD Mono",Consolas,Menlo,monospace;letter-spacing:4px;padding:24px';
      cover.onclick = () => {
        if (audioContext) audioContext.resume();
        start();
      };
      document.body.append(cover);
    }
    cover.textContent = text;
  }

  function isListening() {
    if (audioContext && audioContext.state !== 'running') audioContext.resume();
    return Boolean(isOn() && audioContext && audioContext.state === 'running' && voiceState === 'listening');
  }

  async function switchOn() {
    // first: iOS allows sound without a tap only while the microphone is open
    releaseMicrophone(await requestMicrophone()); // on the PC the voice opens its own
    if (window.HUDS.qv) await waitFor(engineConnected, 3000);
    if (document.hidden) {
      closeMicrophone();
      return;
    }
    if (!isOn()) window.jvVoice.toggle();
    if (!(await waitFor(isListening, 4000))) {
      switchOff();
      showCover('TAP TO TALK');
      return;
    }
    if (cover) cover.remove();
    cover = null;
    if (question) askAfterTurn(question);
    question = '';
  }

  async function start() {
    if (starting) return;
    starting = true;
    try {
      await switchOn();
    } catch (error) {
      switchOff();
      showCover('MICROPHONE BLOCKED. ALLOW IT, THEN TAP HERE');
      add('sys', 'Microphone error: ' + error.message);
    } finally {
      starting = false;
    }
  }
  start();
}
