/* The settings of the HUD: their names, types and defaults, and the rules for values. No page access here, so tests can run it
   alone. Loaded in <head>, before hud-settings-store.js, which reads, saves and announces the settings. */
/* exported JarvisSettingsModel */
/**
 * @typedef {object} HudSettings  window.HUDS, saved in ~/.openjarvis/hud-settings.json. Other keys in the file are kept.
 * @property {number} fps  30, 60 or 120  @property {'LOW'|'MED'|'HIGH'} brain  detail of the WebGL brain
 * @property {boolean} wear  scratched look  @property {boolean} compact  wide panels without wing graphs
 * @property {boolean} intro  boot animation  @property {boolean} terrain  3D spectrogram in the audio box
 *
 * @property {string} voice  id of the Chatterbox voice, '' = the first one  @property {number} speed  1 = normal
 * @property {number} vol  percent, for every voice  @property {number} exaggeration  @property {number} temperature
 * @property {'v3'|'v2'|'turbo'} tts_model  @property {string} tts_language  language code or 'auto'
 *
 * @property {boolean} wake  wake word  @property {'auto'|'en'|'de'} stt_language
 * @property {string} mic  device id, '' = system default  @property {string} mic_label  its name, to find it again
 *
 * @property {boolean} tokens  token counter  @property {boolean} conf  show "95% confidence"
 * @property {'auto'|'en'} reply_language  auto: the language of the question
 * @property {boolean} net_j  network map: only the connections of Jarvis  @property {string} wx_met  weather details: last metric
 *
 * @property {boolean} qv  true: live voice engine, false: Chatterbox  @property {string} qv_voice  @property {string} qv_style
 * @property {string} qv_style_text  own style, with qv_style 'custom'  @property {number} qv_temp  expressiveness
 * @property {'FAST'|'BAL'|'QUALITY'} qv_speed  @property {'LOW'|'MED'|'HIGH'} qv_sens  how easily you interrupt him
 * @property {string} qv_stop  stop words, separated by commas
 *
 * @property {boolean} qm  read the mood in your voice  @property {boolean} qm_show  a chat line per mood
 * @property {number} qm_min  percent, below it a mood is ignored  @property {boolean} qm_voice  his voice follows the mood
 *
 * @typedef {'%'|'x'|'d'} SliderFormat
 */
const JarvisSettingsModel = (() => {
  'use strict';
  /** @type {HudSettings} */
  const DEFAULTS = {
    fps: 30, brain: 'HIGH', wear: true, compact: false, intro: true, terrain: true,
    voice: '', speed: 1, vol: 100, exaggeration: 0.5, temperature: 0.6, tts_model: 'v3', tts_language: 'auto',
    wake: true, stt_language: 'auto', mic: '', mic_label: '',
    tokens: false, conf: true, reply_language: 'auto',
    net_j: false, wx_met: 'cond',
    qv: true, qv_voice: 'jarvis', qv_style: 'neutral', qv_style_text: '', qv_temp: 0.9, qv_speed: 'BAL', qv_sens: 'MED',
    qv_stop: 'thanks, thank you, danke, stop, stopp',
    qm: false, qm_show: true, qm_min: 60, qm_voice: true,
  };

  /** The loaded values without those whose type differs from the default (a damaged or hand-edited file).
   *  @param {any} loaded  @returns {Partial<HudSettings>} */
  function validSettings(loaded) {
    if (!loaded || typeof loaded !== 'object') return {};
    return Object.fromEntries(Object.entries(loaded).filter(([key, value]) =>
      !Object.hasOwn(DEFAULTS, key) || typeof value === typeof DEFAULTS[key]));
  }

  /** Keys that are missing or have the wrong type get their default; the object stays the same.
   *  @param {Record<string, any>} settings */
  function fillSettings(settings) {
    Object.assign(settings, { ...DEFAULTS, ...validSettings(settings) });
  }

  /** The value a button or option stands for, in the type of its setting.
   *  @param {string} key  @param {string} text  @returns {string|number|boolean} */
  function valueOfText(key, text) {
    if (typeof DEFAULTS[key] === 'number') return Number(text);
    return typeof DEFAULTS[key] === 'boolean' ? text === 'true' : text;
  }

  /** A slider moves in whole steps. Its format says what they mean: '%' the setting is the number itself, 'x' and 'd' the
   *  setting is a hundredth of it (1.25x, 0.60). */
  /** @type {(format: SliderFormat, position: number) => number} */
  const sliderToSetting = (format, position) => (format === '%' ? position : position / 100);
  /** @type {(format: SliderFormat, value: number) => number} */
  const settingToSlider = (format, value) => (format === '%' ? value : Math.round(value * 100));
  /** @param {SliderFormat} format  @param {number} position  @returns {string} */
  function sliderText(format, position) {
    if (format === '%') return position + '%';
    return (position / 100).toFixed(2) + (format === 'x' ? 'x' : '');
  }

  return { DEFAULTS, validSettings, fillSettings, valueOfText, sliderToSetting, settingToSlider, sliderText };
})();
