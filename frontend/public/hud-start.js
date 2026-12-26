/* The start of the HUD: every script is loaded and has built its elements, now their polls, timers and listeners begin, in this
   order. A script that is missing or fails is reported and does not keep the others from starting. */
(function () {
  'use strict';
  /* the version number in the lower right corner */
  window.startVersionLabel = () => {
    const label = JarvisHud.newElement('div', '', window.HUD_VERSION);
    label.id = 'hudVer';
    document.body.appendChild(label);
  };

  const START_ORDER = [
    'startCanvas', // hud-draw.js: first, everything else is drawn on it
    'startVersionLabel', // above
    'startVoiceControls', // hud-voice.js: keys, microphone button, wake word
    'startChat', // hud-chat.js
    'startData', // hud-data.js: server, hardware, savings
    'startWeather', // hud-weather-data.js
    'startModels', // hud-models.js
    'startApprovals', // hud-approvals.js
    'startMap', // hud-map.js
    'startPhonePage', // hud-phone.js: full screen, Add to Home Screen
    'startHistory', // hud-history.js: the saved chat
    'startFrames', // hud-frame.js: the drawing loop
    'startWeatherDetails', // hud-weather.js: the details button
    'startSettings', // hud-settings.js: the panel and the settings file
    'startChatterboxVoices', // hud-chatterbox-voices.js: the voice list
    'startLiveVoice', // hud-voice2.js: the connection to the engine
    'startMood', // hud-mood.js
    'startTalk', // hud-talk.js: last, it switches the voice on when the address asks for it
  ];
  for (const name of START_ORDER) {
    try {
      window[name]();
    } catch (error) {
      console.error(name + ' failed:', error);
    }
  }
})();
