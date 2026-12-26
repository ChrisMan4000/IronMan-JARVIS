/* The data panels of the HUD: hardware, diagnostics, core status, audio, clock, weather and costs. Each function draws one panel
   into its rectangle `p` {x, y, w, h} (JarvisHud.panels); f is the frame made in hud-frame.js. */
/* exported drawHardware, drawDiagnostics, drawCoreStatus, drawAudio, drawClock, drawWeather, drawCosts */

/** @typedef {{x: number, width: number, right: number}} PanelInside */
/** The area inside a panel, left and right margin removed.
 *  @param {Panel} p  @returns {PanelInside} */
const inside = (p) => ({ x: p.x + 28 * u, width: p.w - 56 * u, right: p.x + p.w - 28 * u });

/* ---------- HARDWARE ---------- */
/** Name left, value right, bar below.
 *  @param {Frame} f  @param {PanelInside} area  @param {number} y  @param {string} label  @param {string} valueText
 *  @param {number} level  @param {string} color */
function drawBarRow(f, area, y, label, valueText, level, color) {
  drawText(label, area.x, y, 13 * u, f.dim);
  drawText(valueText, area.right, y, 13 * u, color, 'right');
  drawBar(area.x, y + 8 * u, area.width, 10 * u, level, color);
}

/** @param {Frame} f  @param {PanelInside} area  @param {number} y  @param {GpuStatus} gpu */
function drawMemoryAndPower(f, area, y, gpu) {
  const ram = hw.ram;
  /** @param {{used: number, total: number}} memory */
  const gigabytes = ({ used, total }) => (used / 1024).toFixed(1) + ' / ' + (total / 1024).toFixed(1) + ' GB';
  const vram = { used: gpu.mem_used, total: gpu.mem_total };
  const hasFan = gpu.fan != null;
  drawBarRow(f, area, y, 'RAM  DDR5-6800', ram ? gigabytes(ram) : 'N/A', ram ? ram.used / ram.total : 0, COLOR.blue);
  drawBarRow(f, area, y + 44 * u, 'VRAM  GDDR7-28000', gigabytes(vram), vram.used / vram.total, COLOR.orange);
  drawBarRow(f, area, y + 88 * u, 'GPU POWER', gpu.power.toFixed(0) + ' W', gpu.power / 575, COLOR.orange);
  const fan = hasFan ? gpu.fan : 0;
  drawBarRow(f, area, y + 132 * u, 'GPU FAN', hasFan ? fan.toFixed(0) + '%' : 'N/A', fan / 100, COLOR.orange);
}

/** Received and sent data in one graph.
 *  @param {Frame} f  @param {PanelInside} area  @param {number} y  @param {number} height */
function drawNetworkGraph(f, area, y, height) {
  const { x, width, right } = area;
  const net = hw.net || { down_mbps: 0, up_mbps: 0, link_mbps: 250 };
  const { netDownPercent, netUpPercent } = chartHistory;
  const max = Math.max(5, ...netDownPercent, ...netUpPercent) * 1.25;
  const field = { x, y, width, height };
  drawGraphField(field, f.compact ? 'NETWORK %' : 'NETWORK % OF ' + net.link_mbps + ' MBPS');
  const rates = 'DN ' + net.down_mbps.toFixed(1) + ' / UP ' + net.up_mbps.toFixed(1) + ' MBPS';
  drawText(rates, right - 6 * u, y + 14 * u, 12 * u, f.color, 'right');
  drawGraphLine(netDownPercent, field, COLOR.green, max);
  drawGraphLine(netUpPercent, field, COLOR.orange, max);
  drawText('PEAK ' + max.toFixed(0) + '%', x + 6 * u, y + height - 5 * u, 10 * u, 'rgba(180,230,255,.5)');
}

/** @param {Frame} f  @param {Panel} p */
function drawHardware(f, p) {
  const area = inside(p);
  const { x, width } = area;
  drawBox(p.x, p.y, p.w, p.h, noGpu ? 'HARDWARE // CPU' : 'HARDWARE // NVIDIA RTX 5090 + CPU');
  drawText('LOADED MODEL', x, p.y + 66 * u, 13 * u, f.dim);
  const agent = f.compact ? 'ORCHESTRATOR  //  ' : 'AGENT  ORCHESTRATOR  //  ENGINE  LM STUDIO  //  ';
  const modelSize = hw.model_gb != null ? hw.model_gb.toFixed(1) + ' GB' : 'N/A';
  drawText(agent + modelSize, x, p.y + 120 * u, 13 * u, f.dim);
  if (!hwOk) {
    drawText('HARDWARE HELPER OFFLINE (tools\\hwstats.py)', x, p.y + 220 * u, 14 * u, COLOR.red);
    return;
  }
  const cpuLoad = hw.cpu_load;
  const radius = Math.min(width / 7.5, 70 * u);
  const gaugeY = p.y + 290 * u;
  /** @param {number} y  @param {number} height */
  const graph = (y, height) => ({ x, y, width, height });
  const bottom = p.y + p.h - 20 * u;
  /** @param {number} part */
  const cpuGauge = (part) =>
    drawGauge(x + width * part, gaugeY, radius, cpuLoad / 100, 'CPU LOAD', cpuLoad.toFixed(0) + '%', COLOR.blue);
  /** @param {number} y  @param {number} height */
  const cpuGraph = (y, height) =>
    drawSparkline(chartHistory.cpuLoad, graph(y, height), COLOR.blue, 100, 'CPU LOAD %', cpuLoad.toFixed(0));
  if (noGpu) {
    const y = gaugeY + radius + 50 * u;
    const height = (bottom - y) / 2.4;
    cpuGauge(0.5);
    cpuGraph(y, height);
    drawNetworkGraph(f, area, y + height * 1.2, height);
    return;
  }
  const gpu = hw.gpu;
  const { gpuLoad, gpuPower } = chartHistory;
  const load = gpu.load.toFixed(0);
  drawGauge(x + width * 0.5, gaugeY, radius, gpu.load / 100, 'GPU LOAD', load + '%', COLOR.orange);
  drawGauge(
    x + width * 0.83,
    gaugeY,
    radius,
    gpu.temp / 100,
    'GPU TEMP',
    gpu.temp.toFixed(0) + '\u00B0C',
    COLOR.orange,
  );
  cpuGauge(0.17);
  drawMemoryAndPower(f, area, p.y + 395 * u, gpu);
  const y = p.y + 551 * u;
  const height = (bottom - y) / 4.4;
  cpuGraph(y, height);
  drawSparkline(gpuLoad, graph(y + height * 1.1, height), COLOR.orange, 100, 'GPU LOAD %', load);
  drawSparkline(gpuPower, graph(y + height * 2.2, height), COLOR.orange, 575, 'GPU POWER W', gpu.power.toFixed(0));
  drawNetworkGraph(f, area, y + height * 3.3, height);
}

/* ---------- SYSTEM DIAGNOSTICS ---------- */
/** @param {Frame} f  @param {Panel} p */
function drawDiagnostics(f, p) {
  const { x, width, right } = inside(p);
  drawBox(p.x, p.y, p.w, p.h, 'SYSTEM DIAGNOSTICS // TELEMETRY');
  if (!metrics.length) {
    drawText('AWAITING TELEMETRY...', x, p.y + 80 * u, 14 * u, f.dim);
    return;
  }
  drawText('BELOW', x, p.y + 50 * u, 10 * u, COLOR.blue);
  drawText('LAST ANSWER VS AVERAGE', p.x + p.w / 2, p.y + 50 * u, 10 * u, f.dim, 'center');
  drawText('ABOVE', right, p.y + 50 * u, 10 * u, COLOR.orange, 'right');
  const rowCount = Math.max(3, Math.floor((p.h - 70 * u) / (44 * u)));
  metrics.slice(0, rowCount).forEach(([name, value], i) => {
    const y = p.y + 72 * u + i * 44 * u;
    const label = name.split('.').slice(-2).join('.').slice(0, 34);
    drawText(f.compact && label.length > 24 ? label.slice(0, 22) + '..' : label, x, y, 12 * u, f.dim);
    const valueText = value.toFixed(Math.abs(value) >= 100 ? 0 : 3);
    drawText(valueText, p.x + p.w - 24 * u, y, 12 * u, f.color, 'right');
    if (name === 'BENCH_ACCURACY_PCT') {
      drawBar(x, y + 7 * u, width, 9 * u, Math.min(1, Math.abs(value) / metricMax[name]), COLOR.blue);
    } else {
      drawDeviationBar(x, y + 7 * u, width, 9 * u, deviation[name]);
    }
  });
}

/* ---------- CORE STATUS ---------- */
/** Internet use: green = down, orange = up, the scale follows the peak.
 *  @param {Frame} f  @param {Area} area */
function drawBandwidth(f, area) {
  const { netDownPercent, netUpPercent } = chartHistory;
  const max = Math.max(0.4, ...netDownPercent, ...netUpPercent) * 1.2;
  drawSparkline(netDownPercent, area, COLOR.green, max, f.compact ? 'BANDWIDTH' : 'BANDWIDTH MBPS', '');
  drawSparkline(netUpPercent, area, COLOR.orange, max, '', '');
  const net = hwOk && hw.net;
  /** @param {number} value */
  const rate = (value) => value.toFixed(value < 100 ? 1 : 0);
  const right = area.x + area.width - 6 * u;
  const y = area.y + 14 * u;
  const up = net ? 'UP ' + rate(net.up_mbps) : 'NO DATA';
  drawText(up, right, y, 12 * u, COLOR.orange, 'right');
  if (!net) return;
  const upWidth = g.measureText(up + '  ').width;
  drawText('DN ' + rate(net.down_mbps), right - upWidth, y, 12 * u, COLOR.green, 'right');
}

/** @param {Frame} f  @param {Panel} p */
function drawCoreStatus(f, p) {
  const { x, width } = inside(p);
  const middle = p.x + p.w / 2;
  const fieldY = p.y + 50 * u;
  drawBox(p.x, p.y, p.w, p.h, 'CORE STATUS');
  g.fillStyle = 'rgba(' + f.rgb + ',0.18)';
  g.fillRect(x, fieldY, width, p.h * 0.36);
  g.strokeStyle = f.color;
  g.strokeRect(x, fieldY, width, p.h * 0.36);
  let status = 'OFFLINE';
  if (serverOnline) status = voiceOn ? STATE_LABEL[voiceState] : 'ONLINE';
  const size = Math.min(46 * u, p.w / 9);
  drawText(status, middle, fieldY + p.h * 0.22, size, serverOnline ? f.color : COLOR.red, 'center');
  drawText(serverOnline ? 'SYSTEM ONLINE' : 'BACKEND UNREACHABLE', middle, fieldY + p.h * 0.31, 14 * u, f.dim, 'center');
  drawBandwidth(f, { x, y: p.y + p.h * 0.5, width, height: p.h * 0.4 });
}

/* ---------- BIOMETRIC // AUDIO SPECTROGRAM ---------- */
/* 3D voice spectrogram (hud-terrain.js): only with a graphics card, else the two wave lines */
const MAX_TERRAIN_LOSSES = 5;
const terrain = {
  /** @type {?RunningTerrain | undefined} */
  view: undefined, // undefined = not tried, null = not possible here
  losses: 0,
  place: '',
  orange: 0, // how orange the box is (0..1); glides between the colours
  lastFrame: 0,
  wordAlpha: { idle: 1, listening: 0, thinking: 0, speaking: 0 }, // strength of each state's words; glides too
};

/* the 3D picture, made with the first call and hidden while it is switched off; null = the old wave lines are drawn */
function ensureTerrain() {
  const switchedOff = !window.HUDS.terrain;
  if (terrain.view) terrain.view.canvas.style.display = switchedOff ? 'none' : '';
  if (switchedOff || !hw.gpu || !window.VoiceTerrain || /[?&]noterrain/.test(location.search)) return null;
  if (terrain.view !== undefined) return terrain.view;
  const canvas = document.createElement('canvas');
  canvas.id = 'vtCv';
  canvas.style.cssText = 'position:fixed;pointer-events:none;mix-blend-mode:screen;z-index:1';
  document.body.appendChild(canvas);
  terrain.view = window.VoiceTerrain(canvas);
  terrain.place = '';
  if (!terrain.view) {
    canvas.remove();
  } else {
    canvas.addEventListener('webglcontextlost', () => {
      canvas.remove();
      terrain.view = ++terrain.losses < MAX_TERRAIN_LOSSES ? undefined : null;
    });
  }
  return terrain.view;
}

/** @param {number} t */
function easeTerrain(t) {
  const share = 1 - Math.exp(-Math.min(200, Math.max(0, t - terrain.lastFrame)) / 380);
  terrain.lastFrame = t;
  terrain.orange += ((voiceState === 'listening' ? 1 : 0) - terrain.orange) * share;
  for (const state in terrain.wordAlpha) {
    terrain.wordAlpha[state] += ((state === voiceState ? 1 : 0) - terrain.wordAlpha[state]) * share;
  }
}

/** @typedef {(time: number, frequency: number, offset: [number, number]) => [number, number]} AxisPoint  a place on the canvas */
/** Time axis in front, frequency axis at the right.
 *  @param {AxisPoint} point  @param {RunningTerrain} view  @param {string} color */
function drawTerrainAxes(point, view, color) {
  const size = 11 * u;
  /** @type {(from: [number, number], to: [number, number]) => void} */
  const tick = (from, to) => {
    g.globalAlpha = 0.55;
    line(...from, ...to);
  };
  g.strokeStyle = color;
  g.lineWidth = u;
  tick(point(0, 0, [0, 0.04]), point(1, 0, [0, 0.04]));
  tick(point(1, 0, [0.09, 0]), point(1, 1, [0.09, 0]));
  const quarters = view.sec * 4;
  for (let i = 0; i <= quarters; i++) {
    const fullSecond = i % 4 === 0;
    const time = 1 - i / quarters;
    const end = point(time, 0, [0, fullSecond ? 0.1 : 0.07]);
    tick(point(time, 0, [0, 0.04]), end);
    if (!fullSecond) continue;
    g.globalAlpha = i ? 0.8 : 1;
    drawText(i ? '-' + i / 4 + 's' : 'NOW', end[0] - (i ? 0 : 4 * u), end[1] + size, size, color, 'center');
  }
  const frequencies = { 100: '100', 250: '250', 500: '500', 1000: '1k', 2000: '2k', 5000: '5k' };
  for (const [frequency, label] of Object.entries(frequencies)) {
    const position = view.freqPos(Number(frequency));
    const end = point(1, position, [0.13, 0]);
    tick(point(1, position, [0.09, 0]), end);
    g.globalAlpha = 0.8;
    drawText(label, end[0] + 4 * u, end[1] + size * 0.35, size, color);
  }
}

/** @param {Frame} f  @param {RunningTerrain} view  @param {Panel} p */
function drawTerrain(f, view, p) {
  const left = p.x + p.w * 0.032;
  const top = p.y + p.h * 0.1;
  const width = p.w * 0.936;
  const height = p.h * 0.845;
  const place = [left, top, width, height].map(Math.round).join('|');
  if (terrain.place !== place) {
    terrain.place = place;
    /** @param {number} value */
    const px = (value) => value + 'px';
    Object.assign(view.canvas.style, { left: px(left), top: px(top), width: px(width), height: px(height) });
  }
  view.setState(voiceState);
  view.setSource(f.analyser);
  view.draw(f.t);
  /** @param {number} blue  @param {number} orange */
  const blend = (blue, orange) => Math.round(blue + (orange - blue) * terrain.orange);
  const color = 'rgb(' + [blend(50, 255), blend(191, 154), blend(245, 61)].join(',') + ')';
  /** @type {AxisPoint} */
  const point = (time, frequency, offset) => {
    const [x, y] = view.project(time, frequency, offset);
    return [left + x * width, top + y * height];
  };
  drawTerrainAxes(point, view, color);
  const sources = { listening: 'MIC INPUT', speaking: 'VOICE OUTPUT' };
  for (const [state, alpha] of Object.entries(terrain.wordAlpha)) {
    if (alpha <= 0.02) continue;
    g.globalAlpha = alpha;
    drawText(STATE_LABEL[state], p.x + 28 * u, p.y + 56 * u, 15 * u, color);
    if (sources[state]) drawText(sources[state], p.x + p.w - 24 * u, p.y + 56 * u, 12 * u, color, 'right');
  }
  g.globalAlpha = 1;
}

/** @param {Frame} f  @param {Panel} p */
function drawAudio(f, p) {
  const title = 'BIOMETRIC // AUDIO SPECTROGRAM';
  const view = ensureTerrain();
  if (view) {
    drawBox(p.x, p.y, p.w, p.h, title, STATE_COLOR.speaking);
    easeTerrain(f.t);
    if (terrain.orange > 0.01) drawBox(p.x, p.y, p.w, p.h, title, STATE_COLOR.thinking, terrain.orange);
    drawTerrain(f, view, p);
    return;
  }
  const { x, width } = inside(p);
  const outputY = p.y + p.h * 0.55;
  /** @param {VoiceState} state */
  const analyserIn = (state) => (voiceState === state ? f.analyser : null);
  drawBox(p.x, p.y, p.w, p.h, title);
  drawText('EKG // MIC INPUT', x, p.y + 62 * u, 12 * u, f.dim);
  drawWave(analyserIn('listening'), x, p.y + 70 * u, width, p.h * 0.3, '#8fe6d4', f.t);
  drawText('EEG // VOICE OUTPUT', x, outputY, 12 * u, f.dim);
  drawWave(analyserIn('speaking'), x, outputY + 8 * u, width, p.h * 0.3, '#7fdcff', f.t);
}

/* ---------- CHRONO // SESSION ---------- */
const clock = { second: -1, time: '', date: '' };

function updateClock() {
  const second = Math.floor(Date.now() / 1000);
  if (clock.second === second) return;
  const now = new Date();
  /** @type {Intl.DateTimeFormatOptions} */
  const dateFormat = { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' };
  clock.second = second;
  clock.time = now.toLocaleTimeString('en-GB');
  clock.date = now.toLocaleDateString('en-GB', dateFormat).toUpperCase();
}

/** Texts of different colours one after the other.
 *  @param {number} x  @param {number} y  @param {number} size  @param {[text: string, color: string][]} parts */
function drawTextRun(x, y, size, parts) {
  let left = x;
  for (const [text, color] of parts) {
    drawText(text, left, y, size, color);
    left += g.measureText(text).width;
  }
}

/** @param {Frame} f  @param {Panel} p */
function drawClock(f, p) {
  const { x } = inside(p);
  updateClock();
  drawBox(p.x, p.y, p.w, p.h, 'CHRONO // SESSION');
  drawText(clock.time, x, p.y + 110 * u, Math.min(64 * u, p.w / 6), f.color);
  drawText(clock.date, x, p.y + 142 * u, 15 * u, f.dim);
  if (hw.co2) {
    const { ppm, date } = hw.co2;
    drawTextRun(x, p.y + 190 * u, 15 * u, [
      ['CO2 ', f.dim],
      [ppm.toFixed(2) + ' PPM', ppm > 450 ? '#ff4d4d' : COLOR.orange],
      ['  MAUNA LOA  ' + date, f.dim],
    ]);
  } else {
    drawText('CO2 ACQUIRING...', x, p.y + 190 * u, 15 * u, f.dim);
  }
  const seconds = Math.floor((Date.now() - sessionStart) / 1000);
  /** @param {number} value */
  const twoDigits = (value) => String(value).padStart(2, '0');
  const rows = [
    ['SESSION', twoDigits(Math.floor(seconds / 60)) + ':' + twoDigits(seconds % 60)],
    ['FPS', f.fps.toFixed(0)],
    ['CPU THREADS', String(navigator.hardwareConcurrency || '-')],
  ];
  rows.forEach(([label, value], i) => {
    const y = p.y + 245 * u + i * 30 * u;
    drawText(label, x, y, 13 * u, f.dim);
    drawText(value, p.x + p.w - 24 * u, y, 13 * u, f.color, 'right');
  });
}

/* ---------- ATMOSPHERICS ---------- */
const CLOUD_COLOR = '#5f656c';

/** Daylight hours as sun, cloud and rain or snow.
 *  @param {PanelInside} area  @param {number} y  @param {DaylightMix} mix  @param {string} wetWord
 *  @param {string} wetColor */
function drawDaylightBar(area, y, mix, wetWord, wetColor) {
  const { x, width } = area;
  const step = width / BAR_SEGMENTS;
  const sunEnd = Math.round((BAR_SEGMENTS * mix.sun) / 100);
  const cloudEnd = sunEnd + Math.round((BAR_SEGMENTS * mix.cloud) / 100);
  for (let i = 0; i < BAR_SEGMENTS; i++) {
    let [color, alpha] = [wetColor, 0.7];
    if (i < sunEnd) [color, alpha] = [COLOR.orange, 0.75];
    else if (i < cloudEnd) [color, alpha] = [CLOUD_COLOR, 1];
    g.globalAlpha = alpha;
    g.fillStyle = color;
    g.fillRect(x + i * step, y, step - 2 * u, 14 * u);
  }
  g.globalAlpha = 1;
  drawText('\u25A0 SUN ' + mix.sun + '%', x, y + 38 * u, 14 * u, COLOR.orange);
  drawText('\u25A0 CLOUD ' + mix.cloud + '%', x + width * 0.36, y + 38 * u, 14 * u, CLOUD_COLOR);
  drawText('\u25A0 ' + wetWord + ' ' + mix.rain + '%', x + width * 0.74, y + 38 * u, 14 * u, wetColor);
}

/** @param {Frame} f  @param {Panel} p */
function drawWeatherRows(f, p) {
  const area = inside(p);
  const { x, width } = area;
  const { mix } = wx;
  /** @param {number} value */
  const degrees = (value) => Math.round(value) + '\u00B0C';
  drawText(degrees(wx.temperature_2m), x, p.y + 150 * u, Math.min(110 * u, p.w / 4.2), f.color);
  drawText(weatherName(wx.weather_code), x, p.y + 190 * u, 22 * u, COLOR.orange);
  drawText('FEELS LIKE ' + degrees(wx.apparent_temperature), x, p.y + 225 * u, 15 * u, f.dim);
  const snows = mix ? mix.snow : isSnow(wx.weather_code);
  const wetWord = snows ? 'SNOW' : 'RAIN';
  const chance = mix && mix.pmax != null ? mix.pmax : wx.pp;
  const chanceText = chance == null ? '' : '   MAX ' + wetWord + ' CHANCE ' + chance + '%';
  drawText('DAYLIGHT HOURS' + chanceText, x, p.y + 262 * u, 14 * u, f.dim);
  if (mix) drawDaylightBar(area, p.y + 272 * u, mix, wetWord, snows ? '#cfe8ff' : COLOR.blue);
  else drawBar(x, p.y + 272 * u, width, 10 * u, 0, COLOR.orange);
  const humidity = wx.relative_humidity_2m;
  drawText('HUMIDITY  ' + humidity + '%', x, p.y + 338 * u, 14 * u, f.dim);
  drawBar(x, p.y + 348 * u, width, 10 * u, humidity / 100, COLOR.blue);
  drawText('WIND  ' + wx.wind_speed_10m + ' km/h', x, p.y + 376 * u, 14 * u, f.dim);
  drawBar(x, p.y + 386 * u, width, 10 * u, Math.min(1, wx.wind_speed_10m / 60), COLOR.green);
}

/** @param {Frame} f  @param {Panel} p */
function drawWeather(f, p) {
  drawBox(p.x, p.y, p.w, p.h, 'ATMOSPHERICS // ' + HOME_CFG.name.toUpperCase());
  window.WXBOX = { x: p.x, y: p.y, w: p.w, h: p.h, u };
  const buttonWidth = 78 * u;
  const buttonX = p.x + (p.w - buttonWidth) / 2;
  window.WXBTN = drawButton(buttonX, p.y + 6 * u, buttonWidth, 16 * u, window.WXD ? 'CLOSE' : 'DETAILS', window.WXD);
  if (window.WXD) return; // the details view of hud-weather.js covers the panel
  if (wx) drawWeatherRows(f, p);
  else drawText(weatherFailed ? 'NO WEATHER DATA' : 'ACQUIRING SIGNAL...', p.x + 28 * u, p.y + 110 * u, 16 * u, f.dim);
}

/* ---------- DATA STREAM: local electricity against the price of cloud models ---------- */
/** @param {Frame} f  @param {Panel} p */
function drawCosts(f, p) {
  const { x } = inside(p);
  const right = p.x + p.w - 24 * u;
  drawBox(p.x, p.y, p.w, p.h, 'DATA STREAM');
  if (!savings || !savings.total_tokens) {
    drawText('AWAITING FIRST INFERENCE', x, p.y + 80 * u, 12 * u, f.dim);
    return;
  }
  const rowHeight = Math.min(48 * u, (p.h - 104 * u) / 4);
  const firstRow = p.y + 72 * u;
  const tokens = savings.total_tokens;
  const localCost = electricityCost(tokens);
  /** @param {number} value */
  const euros = (value) => '\u20ac' + value.toFixed(4);
  drawText('LOCAL (YOUR HARDWARE)', x, firstRow, 12 * u, COLOR.green);
  drawText(euros(localCost), right, firstRow, 12 * u, COLOR.green, 'right');
  const tokenText = tokens >= 1000 ? (tokens / 1000).toFixed(1) + 'K' : tokens;
  drawText(savings.total_calls + ' REQ / ' + tokenText + ' TOK', x, firstRow + 16 * u, 10 * u, f.dim);
  drawText('ELECTRICITY COST EST.', right, firstRow + 16 * u, 10 * u, f.dim, 'right');
  (savings.per_provider || []).slice(0, 3).forEach((provider, i) => {
    const y = firstRow + rowHeight * (i + 1) + 4 * u;
    const cost = provider.total_cost * EUR_PER_USD;
    drawText(String(provider.label).toUpperCase().slice(0, 22), x, y, 12 * u, f.color);
    drawText(euros(cost), right, y, 12 * u, f.color, 'right');
    if (cost > localCost) drawText('SAVED ' + euros(cost - localCost), right, y + 16 * u, 10 * u, COLOR.green, 'right');
  });
  drawText('*ASSUMES SAME TOKENS AS CLOUD MODELS', x, p.y + p.h - 16 * u, 9 * u, f.dim);
}
