/* hud-brain.js - Jarvis vortex brain (plain WebGL + one 2D ink canvas, no libraries).
   const b = JarvisBrain(canvas, {detail: 1, fps: 30});   // null = no WebGL; detail: 1 high, 0.75 medium, 0.5 low
   b.setState('idle'|'listening'|'thinking'|'speaking');  b.setLevel(0..1);  b.setFps(30);  b.destroy();
   fps: up to 15 is kept (a PC without a graphics card); with more the brain follows the screen, whatever the HUD draws.
   b.intro(seconds);                                      // 4 to 7 seconds, other values are moved into that range
   Canvas is black + opaque: put it over the HUD with CSS mix-blend-mode: screen (black = see-through).

   How it works (the way the old Geiss visualiser did it): every step the last picture is warped (spin + pull)
   and faded, then fresh "ink" is drawn on top: the voice wave, a beating two-lobed core, nerve fibres, dust.
   The pull goes inward (black-hole tunnel) and turns outward while speaking. The engine runs 120 steps per
   second whatever the screen rate is. intro() builds the brain out of single pixels sucked in from the window. */

/* ---------- model: the numbers behind the picture, no canvas ---------- */
/**
 * @typedef {object} RunningBrain
 * @property {HTMLCanvasElement} canvas  @property {number} ms  drawing time of the last frame
 * @property {(fps: number) => void} setFps  @property {(state: VoiceState) => void} setState
 * @property {(level: number) => void} setLevel  loudness 0..1  @property {(seconds: number) => void} intro  plays the build-up
 * @property {() => void} destroy
 */
/**
 * @typedef {object} BrainMotion  what the picture follows; most values glide to their target
 * @property {VoiceState} state  @property {number} level  0..1, set from outside  @property {number} time  seconds
 * @property {number} loudness  the level, eased  @property {number} thinking  @property {number} speaking  0..1, share of the state
 * @property {number} beatPhase  @property {number} beat  heartbeat  @property {number} waveAngle
 * @property {number} activity  moves the bright stretches along the fibres  @property {number} turn  slow rotation of the fibres
 * @property {number} dust  @property {number[]} color  @property {number[]} accent  red, green, blue
 *
 * @typedef {{angle: number, phase: number, curlPhase: number, speed: number, length: number}} Fibre
 * @typedef {{part: number, startX: number, startY: number, target: () => number[], delay: number, duration: number, curve: number}} IntroPixel
 */
const JarvisBrainModel = (() => {
  'use strict';
  const TAU = Math.PI * 2;
  const STEPS_PER_SECOND = 120;
  const INTRO_LENGTH = 6.6;       // seconds of the intro at normal speed
  const PARTS = { CORE: 0, WAVE: 1, FIBRE: 2, BODY: 3 };   // what an intro pixel becomes part of
  // HUD FDC palette
  const BLUE = [60, 190, 235];
  const ORANGE = [235, 160, 95];
  const STATES = {
    idle: { color: BLUE, accent: ORANGE, spin: 0.6, dust: 0.12 },
    listening: { color: [110, 215, 190], accent: ORANGE, spin: 0.9, dust: 1 },
    thinking: { color: ORANGE, accent: BLUE, spin: 1.7, dust: 1 },
    speaking: { color: [110, 200, 235], accent: ORANGE, spin: 1, dust: 1 },
  };

  /** @param {number} from  @param {number} to  @param {number} value */
  function smoothstep(from, to, value) {
    const x = Math.max(0, Math.min(1, (value - from) / (to - from)));
    return x * x * (3 - 2 * x);
  }

  /** @param {number} detail */
  function quality(detail) {
    // size: edge of the square picture in pixels; particles: share of the intro pixels
    if (detail >= 1) return { size: 768, particles: 1 };
    return detail >= 0.75 ? { size: 640, particles: 0.75 } : { size: 512, particles: 0.5 };
  }

  /** @param {number} seconds */
  const introSeconds = (seconds) => Math.max(4, Math.min(7, seconds || INTRO_LENGTH));

  /** @param {number} width  @param {number} height  @param {number} share */
  const particleCount = (width, height, share) =>
    Math.round(Math.max(1500, Math.min(9000, width * height / 900)) * share);

  // up to 15 frames per second is the low cap of machines without a graphics card; the others follow the screen
  /** @param {number} fps */
  const frameLimit = (fps) => (fps > 15 ? 120 : fps || 30);

  /** @param {VoiceState} state  @param {number} level  @param {number} time */
  function targetLoudness(state, level, time) {
    // idle breathes, thinking pulses, listening = microphone, speaking = Jarvis' voice
    if (state === 'idle') return Math.max(level, 0.08 + 0.04 * Math.sin(time * 0.8));
    if (state === 'thinking') {
      return Math.max(level, 0.26 + 0.2 * Math.sin(time * 2.2) + 0.4 * Math.pow(Math.abs(Math.sin(time * 0.9)), 8));
    }
    return 0.1 + 0.9 * level;
  }

  // two strokes per beat; phase 0..1
  /** @param {number} phase */
  const heartbeat = (phase) => Math.exp(-phase * 9) + 0.6 * Math.exp(-Math.pow(phase - 0.28, 2) * 90);

  /** @returns {BrainMotion} */
  function createMotion() {
    return {
      state: 'idle',
      level: 0,          // 0..1, set from outside
      time: 0,
      loudness: 0.1,     // the level, eased
      thinking: 0,       // 0..1, eased share of the state
      speaking: 0,
      beatPhase: 0,
      beat: 0,
      waveAngle: 0,
      activity: 0,       // moves the bright stretches along the fibres
      turn: 0,           // slow rotation of the fibres
      dust: 1,
      color: STATES.idle.color.slice(),
      accent: STATES.idle.accent.slice(),
    };
  }

  /** @param {Record<string | number, any>} motion  @param {string | number} key  @param {number} target
   *  @param {number} speed */
  function ease(motion, key, target, speed) {
    motion[key] += (target - motion[key]) * speed;
  }

  /** @param {BrainMotion} motion */
  function stepMotion(motion) {
    // one 1/120 s step
    const look = STATES[motion.state];
    motion.time += 1 / STEPS_PER_SECOND;
    ease(motion, 'loudness', targetLoudness(motion.state, motion.level, motion.time), 0.18);
    ease(motion, 'thinking', motion.state === 'thinking' ? 1 : 0, 0.02);
    ease(motion, 'speaking', motion.state === 'speaking' ? 1 : 0, 0.03);
    ease(motion, 'dust', look.dust, 0.02);
    motion.beatPhase = (motion.beatPhase + (1 + 0.8 * motion.thinking) / STEPS_PER_SECOND) % 1;
    motion.beat = heartbeat(motion.beatPhase);
    motion.waveAngle += motion.thinking * 0.009;
    if (motion.thinking < 0.05) motion.waveAngle = (motion.waveAngle % Math.PI) * 0.985;   // settles flat afterwards
    motion.activity += (0.25 + 1.6 * motion.loudness + 1.2 * motion.thinking) / STEPS_PER_SECOND;
    motion.turn += 0.0012 * look.spin;
    for (let i = 0; i < 3; i++) {
      ease(motion.color, i, look.color[i], 0.03);
      ease(motion.accent, i, look.accent[i], 0.03);
    }
  }

  return {
    TAU, STEPS_PER_SECOND, INTRO_LENGTH, PARTS, STATES, smoothstep, quality, introSeconds, particleCount, frameLimit,
    targetLoudness, heartbeat, createMotion, stepMotion,
  };
})();

(function () {
  'use strict';
  const model = JarvisBrainModel;
  /** @typedef {ReturnType<typeof createAnatomy>} Anatomy  @typedef {ReturnType<typeof createIntro>} Intro */
  const { TAU, STEPS_PER_SECOND, INTRO_LENGTH, PARTS, STATES, smoothstep } = model;
  const WHITE = [255, 255, 255];
  const FIBRE_COUNT = 14;
  const FIBRE_POINTS = 24;
  const MAX_STEPS_PER_FRAME = 6;
  /** @param {number[]} color  @param {number} alpha */
  const rgba = (color, alpha) =>
    'rgba(' + Math.floor(color[0]) + ',' + Math.floor(color[1]) + ',' + Math.floor(color[2]) + ',' + alpha + ')';

  const VERTEX_SHADER = `
attribute vec2 p; varying vec2 v;
void main() { v = p * .5 + .5; gl_Position = vec4(p, 0., 1.); }`;

  // the last picture, warped and faded, plus the fresh ink
  /** @param {number} size */
  const feedbackShader = (size) => `
precision highp float;
varying vec2 v;
uniform sampler2D prev, ink;
uniform float t, lvl, spd, th, pull, dir;
uniform vec3 dec;
mat2 rot(float x) { float s = sin(x), k = cos(x); return mat2(k, -s, s, k); }
void main() {
  vec2 c = v - .5;
  float r = length(c);
  // uneven current instead of clean rings
  float n1 = sin(c.x * 7. + t * .5) + sin(c.y * 9. - t * .4) + sin((c.x + c.y) * 5. + t * .3);
  float n2 = sin(c.x * 11. - t * .6) + sin(c.y * 6. + t * .35);
  // rim fades, core swallows light while pulling in
  float fd = 1. - .02 * smoothstep(.2, .49, r) - .05 * max(dir, 0.) * smoothstep(.07, 0., r);
  // spin, faster near the centre, surging while thinking
  c = rot((.015 * spd + th * (.012 + .012 * sin(t * 2.6)) + .004 * spd / (r * 6. + .25)) * (1. + .3 * n1)) * c;
  // dir 1 = pull inward, -1 = push outward (speaking)
  c *= 1. + dir * (pull * (1. + .25 * n2) + .003 * lvl) + th * .003 * sin(t * 3.1 + n1);
  c += .0014 * vec2(sin(c.y * 11. + t * .7) + sin(c.y * 23. - t), cos(c.x * 13. - t * .6) + cos(c.x * 19. + t * .8));
  vec2 w = c + .5;
  vec2 e = vec2(1. / ${size}., 0.);
  vec3 near = texture2D(prev, w + e.xy).rgb + texture2D(prev, w - e.xy).rgb
    + texture2D(prev, w + e.yx).rgb + texture2D(prev, w - e.yx).rgb;
  vec3 p = texture2D(prev, w).rgb * .8 + near * .05;
  p *= step(0., w.x) * step(w.x, 1.) * step(0., w.y) * step(w.y, 1.);
  gl_FragColor = vec4(max(p * dec * fd - .0022, 0.) + texture2D(ink, v).rgb, 1.);
}`;

  const DISPLAY_SHADER = `
precision highp float;
varying vec2 v;
uniform sampler2D buf;
uniform vec3 col;
uniform float lvl, th, ii;
void main() {
  float r = length(v - .5);
  vec3 k = pow(texture2D(buf, v).rgb, vec3(.85));
  k *= 1. + (.4 + .6 * lvl) * smoothstep(.2, 0., r);   // hotter centre
  k += mix(col, vec3(1.), .5) * (.06 + .16 * lvl + .06 * th) * exp(-r * r * 900.) * ii;
  k *= mix(1., smoothstep(.5, .2, r), .4) * smoothstep(.5, .44, r);   // soft outer edge, black at the canvas border
  gl_FragColor = vec4(k, 1.);
}`;

  /* ---------- WebGL: two buffers that are drawn into each other, and the picture on the canvas ---------- */
  const { linkProgram, createTexture } = JarvisGl;
  /** @param {WebGLRenderingContext} gl  @param {number} size */
  const squareTexture = (gl, size) =>
    createTexture(gl, { width: size, height: size, format: gl.RGBA, wrap: gl.CLAMP_TO_EDGE });

  /** @param {WebGLRenderingContext} gl  @param {number} size */
  function createVortex(gl, size) {
    // throws when the graphics driver rejects a shader
    const feedback = linkProgram(gl, VERTEX_SHADER, feedbackShader(size),
      ['prev', 'ink', 't', 'lvl', 'spd', 'th', 'pull', 'dir', 'dec']);
    const display = linkProgram(gl, VERTEX_SHADER, DISPLAY_SHADER, ['buf', 'col', 'lvl', 'th', 'ii']);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const buffers = [0, 1].map(() => {
      const texture = squareTexture(gl, size);
      const framebuffer = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      return { texture, framebuffer };
    });
    const inkTexture = squareTexture(gl, size);
    let current = 0;   // the buffer with the latest picture

    function clear() {
      buffers.forEach(({ framebuffer }) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.clear(gl.COLOR_BUFFER_BIT);
      });
    }

    /** @param {number} steps  @param {HTMLCanvasElement} inkCanvas  @param {BrainMotion} motion  @param {number} introPull */
    function runFeedback(steps, inkCanvas, motion, introPull) {
      const { uniforms } = feedback;
      const brightest = Math.max(...motion.color);
      const decay = motion.color.map((part) => 0.986 - (1 - part / brightest) * 0.0225);   // trails age into the colour
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, inkTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, inkCanvas);
      gl.useProgram(feedback.program);
      gl.uniform1i(uniforms.prev, 0);
      gl.uniform1i(uniforms.ink, 1);
      gl.uniform1f(uniforms.t, motion.time);
      gl.uniform1f(uniforms.lvl, motion.loudness);
      gl.uniform1f(uniforms.spd, STATES[motion.state].spin);
      gl.uniform1f(uniforms.th, motion.thinking);
      gl.uniform1f(uniforms.pull, 0.0062 * (1 + 0.6 * introPull));
      gl.uniform1f(uniforms.dir, 1 - 2 * motion.speaking);
      gl.uniform3fv(uniforms.dec, decay);
      gl.activeTexture(gl.TEXTURE0);
      for (let i = 0; i < steps; i++) {
        gl.bindTexture(gl.TEXTURE_2D, buffers[current].texture);
        current = 1 - current;
        gl.bindFramebuffer(gl.FRAMEBUFFER, buffers[current].framebuffer);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    }

    /** @param {BrainMotion} motion  @param {number} coreStrength */
    function show(motion, coreStrength) {
      const { uniforms } = display;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, buffers[current].texture);
      gl.useProgram(display.program);
      gl.uniform1i(uniforms.buf, 0);
      gl.uniform3fv(uniforms.col, motion.color.map((part) => part / 255));
      gl.uniform1f(uniforms.lvl, motion.loudness);
      gl.uniform1f(uniforms.th, motion.thinking);
      gl.uniform1f(uniforms.ii, coreStrength);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    gl.clearColor(0, 0, 0, 1);
    clear();
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.viewport(0, 0, size, size);
    return { clear, runFeedback, show };
  }

  /* ---------- shapes of the brain in picture coordinates, shared by the ink and the intro pixels ---------- */
  /** @param {number} size  @param {BrainMotion} motion */
  function createAnatomy(size, motion) {
    const middle = size / 2;
    const fibres = [];
    for (let i = 0; i < FIBRE_COUNT; i++) {
      fibres.push({
        angle: i * TAU / FIBRE_COUNT + (Math.random() - 0.5) * 0.3,
        phase: Math.random() * TAU,
        curlPhase: Math.random() * TAU,
        speed: 0.3 + Math.random() * 0.4,
        length: 0.13 + Math.random() * 0.1,
      });
    }

    /** @param {number} x */
    function waveBend(x) {
      // the voice wave bends like a nerve; x 0..1 from its left to its right end
      const { time } = motion;
      const bend = 0.045 * Math.sin(x * 3.1 + time * 0.35) + 0.028 * Math.sin(x * 6.3 - time * 0.5);
      return size * bend * Math.sin(x * Math.PI);
    }

    /** @param {number} x  @param {number} shift */
    function waveRipple(x, shift) {
      const { time } = motion;
      return Math.sin(x * 7 + time * 3 + shift) * 0.5 + Math.sin(x * 17 - time * 5 + shift * 2.3) * 0.3 +
        Math.sin(x * 41 + time * 9 + shift * 4.1) * 0.2 + (Math.random() - 0.5) * 0.1;
    }

    /** @param {number} x */
    const waveX = (x) => size * 0.72 * (x - 0.5);

    /** @param {number} x */
    function wavePoint(x) {
      const cos = Math.cos(motion.waveAngle);
      const sin = Math.sin(motion.waveAngle);
      const px = waveX(x);
      const py = waveBend(x);
      return [middle + px * cos - py * sin, middle + px * sin + py * cos];
    }

    /** @param {Fibre} fibre  @param {number} along */
    function fibrePoint(fibre, along) {
      // along 0..1 from the core to the tip
      const sway = 0.5 * Math.sin(fibre.phase + motion.time * 0.22) +
        0.25 * Math.sin(along * 4 + fibre.curlPhase - motion.time * 0.35);
      const angle = fibre.angle + motion.turn + along * sway;
      const reach = 1 + 0.5 * motion.loudness + 0.3 * motion.thinking;
      const distance = size * (0.02 + fibre.length * reach * along);
      return [middle + Math.cos(angle) * distance, middle + Math.sin(angle) * distance];
    }

    return { size, middle, fibres, waveX, waveBend, waveRipple, wavePoint, fibrePoint };
  }

  /* ---------- fresh ink for one frame ---------- */
  /** @param {Anatomy} anatomy  @param {BrainMotion} motion */
  function createInk(anatomy, motion) {
    const { size, middle, fibres } = anatomy;
    const scale = size / 768;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');

    /** @param {number[]} spot  @param {number} edge  @param {string} color */
    function drawSpeck([x, y], edge, color) {
      ctx.fillStyle = color;
      ctx.fillRect(x - edge / 2, y - edge / 2, edge, edge);
    }

    /** @param {number} x  @param {number} y  @param {number} radius  @param {[number, string][]} stops */
    function fillGlow(x, y, radius, stops) {
      const glow = ctx.createRadialGradient(x, y, 0, x, y, radius);
      stops.forEach(([offset, color]) => glow.addColorStop(offset, color));
      ctx.fillStyle = glow;
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    }

    /** @param {number} index  @param {number[]} color  @param {number} lineWidth  @param {number} alpha
     *  @param {number} strength */
    function drawWaveLine(index, color, lineWidth, alpha, strength) {
      ctx.beginPath();
      for (let i = 0; i <= 120; i++) {
        const x = i / 120;
        const envelope = Math.pow(Math.sin(x * Math.PI), 1.5);
        const centreBoost = 1 + 1.1 * Math.exp(-Math.pow((x - 0.5) / 0.11, 2));
        const amplitude = size * (0.012 + 0.1 * motion.loudness) * envelope * centreBoost * (index === 2 ? 1.5 : 1);
        const y = anatomy.waveBend(x) + anatomy.waveRipple(x, index * 3) * amplitude * strength;
        if (i) ctx.lineTo(anatomy.waveX(x), y);
        else ctx.moveTo(anatomy.waveX(x), y);
      }
      const fade = ctx.createLinearGradient(-size * 0.36, 0, size * 0.36, 0);
      [[0, 0], [0.3, 0.6], [0.5, 1], [0.7, 0.6], [1, 0]].forEach(([offset, share]) => {
        fade.addColorStop(offset, rgba(color, alpha * strength * share));
      });
      ctx.strokeStyle = fade;
      ctx.lineWidth = lineWidth * scale;
      ctx.stroke();
    }

    /** @param {number} strength */
    function drawVoiceWave(strength) {
      ctx.save();
      ctx.translate(middle, middle);
      ctx.rotate(motion.waveAngle);
      drawWaveLine(0, WHITE, 1.3, 0.5, strength);
      drawWaveLine(1, motion.accent, 1, 0.3, strength);
      drawWaveLine(2, motion.color, 1, 0.3, strength);
      ctx.restore();
    }

    /** @param {number} strength */
    function drawCore(strength) {
      const { loudness, thinking, beat, color } = motion;
      const radius = size * (0.035 + 0.07 * loudness + 0.02 * thinking);
      const alpha = (0.007 + 0.028 * loudness + 0.01 * thinking + 0.014 * beat) * strength;
      fillGlow(middle, middle, radius,
        [[0, rgba(WHITE, alpha)], [0.35, rgba(color, alpha * 0.6)], [1, 'rgba(0,0,0,0)']]);
    }

    /** @param {number} density */
    function drawDust(density) {
      // specks that fall in from outside (far less while idle)
      const count = Math.floor(5 * motion.dust * density + Math.random());
      for (let i = 0; i < count; i++) {
        const angle = Math.random() * TAU;
        const distance = size * (0.14 + Math.random() * 0.34);
        /** @type {[number, number]} */
        const spot = [middle + Math.cos(angle) * distance, middle + Math.sin(angle) * distance];
        drawSpeck(spot, 2 * scale, rgba(i % 3 ? motion.color : WHITE, 0.7));
      }
    }

    /** @param {number} strength */
    function drawLobes(strength) {
      const { beat, loudness, time, color } = motion;
      const radius = size * (0.085 + 0.02 * beat + 0.03 * loudness);
      [-1, 1].forEach((side) => {
        const x = middle + side * size * (0.045 + 0.01 * beat);
        const y = middle + size * 0.008 * Math.sin(time * 0.5 + side);
        fillGlow(x, y, radius, [[0, rgba(color, (0.012 + 0.012 * beat) * strength)], [1, rgba(color, 0)]]);
      });
    }

    /** @param {number[][]} points  @param {string} color */
    function strokePoints(points, color) {
      ctx.beginPath();
      points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.strokeStyle = color;
      ctx.stroke();
    }

    /** @param {number} strength */
    function drawFibres(strength) {
      // smooth curves with a short bright stretch travelling along each one (inward, or outward while speaking)
      const { activity, speaking, loudness, thinking } = motion;
      ctx.lineWidth = 1.2 * scale;
      fibres.forEach((fibre, i) => {
        const points = [];
        for (let j = 0; j <= FIBRE_POINTS; j++) points.push(anatomy.fibrePoint(fibre, j / FIBRE_POINTS));
        strokePoints(points, rgba(i % 4 ? motion.color : motion.accent, 0.035 * strength));
        const travelled = (activity * fibre.speed + fibre.phase) % 1.6;
        const bright = Math.round((speaking < 0.5 ? 1.25 - travelled : travelled) * FIBRE_POINTS);
        if (strength <= 0.9 || bright < 1 || bright > FIBRE_POINTS - 2) return;
        strokePoints(points.slice(bright - 1, bright + 3), rgba(WHITE, 0.05 + 0.12 * loudness + 0.08 * thinking));
      });
    }

    /** @param {Intro} intro */
    function draw(intro) {
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, size, size);
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineJoin = 'round';
      drawVoiceWave(intro.strength[PARTS.WAVE]);
      drawCore(intro.strength[PARTS.CORE]);
      intro.takeArrivals().forEach((spot) => drawSpeck(spot, 1.4 * scale, rgba(WHITE, 0.95)));
      drawDust(intro.dustDensity());
      drawLobes(intro.strength[PARTS.CORE]);
      drawFibres(intro.strength[PARTS.FIBRE]);
    }

    return { canvas, draw };
  }

  /* ---------- intro: faint 1 px pixels all over the window, sucked in at random, each landing on its own spot.
     strength: per part how much of it is built (its share of arrived pixels, eased); 1 without an intro ---------- */
  /** @param {Anatomy} anatomy  @param {BrainMotion} motion  @param {HTMLCanvasElement} brainCanvas
   *  @param {number} particleShare */
  function createIntro(anatomy, motion, brainCanvas, particleShare) {
    const { size, middle, fibres } = anatomy;
    const strength = [1, 1, 1, 1];
    /** @type {?HTMLCanvasElement} */
    let overlay = null;
    /** @type {?CanvasRenderingContext2D} */
    let overlayContext = null;
    /** @type {?IntroPixel[]} */
    let pixels = null;
    let elapsed = Infinity;   // seconds since the start, at normal speed
    let stretch = 1;          // how much longer than normal this intro is
    /** @type {number[]} */
    let totals = [];
    /** @type {number[]} */
    let arrived = [];
    /** @type {number[][]} */
    let arrivals = [];        // spots reached since the last frame

    function randomPart() {
      const choice = Math.random();
      if (choice < 0.24) return PARTS.CORE;
      if (choice < 0.56) return PARTS.WAVE;
      return choice < 0.88 ? PARTS.FIBRE : PARTS.BODY;
    }

    // about normally distributed around 0
    const randomSpread = () => Math.random() + Math.random() + Math.random() - 1.5;

    /** @param {number} part */
    function randomTarget(part) {
      // returns the function that finds the pixel's spot; the wave and the fibres move while it is on its way
      if (part === PARTS.WAVE) {
        const x = 0.5 + (Math.random() + Math.random() - 1) * 0.5;
        return () => anatomy.wavePoint(x);
      }
      if (part === PARTS.FIBRE) {
        const fibre = fibres[Math.floor(Math.random() * fibres.length)];
        const along = Math.random();
        return () => anatomy.fibrePoint(fibre, along);
      }
      let spot;
      if (part === PARTS.CORE) {
        spot = [middle + randomSpread() * 0.07 * size, middle + randomSpread() * 0.055 * size];
      } else {
        const distance = (0.03 + 0.15 * Math.sqrt(Math.random())) * size;
        const angle = Math.random() * TAU;
        spot = [middle + Math.cos(angle) * distance, middle + Math.sin(angle) * distance];
      }
      return () => spot;
    }

    function createPixel() {
      const part = randomPart();
      return {
        part,
        startX: Math.random() * overlay.width,
        startY: Math.random() * overlay.height,
        target: randomTarget(part),
        delay: 0.5 + Math.random() * 3.6,
        duration: 1 + Math.random() * 1.1,
        curve: (Math.random() - 0.5) * 0.55,
      };
    }

    function end() {
      if (overlay) overlay.remove();
      overlay = overlayContext = pixels = null;
      elapsed = Infinity;
      strength.fill(1);
    }

    /** @param {number} seconds */
    function start(seconds) {
      end();
      stretch = model.introSeconds(seconds) / INTRO_LENGTH;
      elapsed = 0;
      strength.fill(0);
      arrivals = [];
      overlay = document.createElement('canvas');
      overlay.style.cssText =
        'position:fixed;left:0;top:0;width:100vw;height:100vh;pointer-events:none;z-index:102';
      overlay.width = window.innerWidth;
      overlay.height = window.innerHeight;
      document.body.appendChild(overlay);
      overlayContext = overlay.getContext('2d');
      const count = model.particleCount(overlay.width, overlay.height, particleShare);
      pixels = Array.from({ length: count }, createPixel);
      totals = strength.map((_, part) => pixels.filter((pixel) => pixel.part === part).length || 1);
      arrived = [0, 0, 0, 0];
    }

    function step() {
      if (!pixels) return;
      elapsed += 1 / STEPS_PER_SECOND / stretch;
      strength.forEach((value, part) => {   // each part only shines as much as its pixels have arrived
        strength[part] = value + (arrived[part] / totals[part] - value) * 0.04;
      });
    }

    /** @param {IntroPixel} pixel  @param {DOMRect} box  @param {number} fadeIn */
    function drawPixel(pixel, box, fadeIn) {
      // returns false once the pixel has landed
      const progress = (elapsed - pixel.delay) / pixel.duration;
      if (progress < 0) {   // far out: barely visible
        overlayContext.fillStyle = rgba(motion.color, 0.07 * fadeIn);
        overlayContext.fillRect(pixel.startX, pixel.startY, 1, 1);
        return true;
      }
      const spot = pixel.target();
      if (progress >= 1) {
        arrivals.push(spot);
        arrived[pixel.part]++;
        return false;
      }
      const near = progress * progress * progress;
      const dx = box.left + spot[0] / size * box.width - pixel.startX;
      const dy = box.top + spot[1] / size * box.height - pixel.startY;
      const sideways = Math.sin(progress * Math.PI) * pixel.curve * (1 - near);
      overlayContext.fillStyle = rgba(motion.color, 0.07 + 0.93 * near);   // lights up as it closes in
      overlayContext.fillRect(
        pixel.startX + dx * near - dy * sideways, pixel.startY + dy * near + dx * sideways, 1, 1);
      return true;
    }

    function draw() {
      if (!pixels) return;
      if (elapsed > INTRO_LENGTH) {
        end();
        return;
      }
      overlayContext.clearRect(0, 0, overlay.width, overlay.height);
      const box = brainCanvas.getBoundingClientRect();
      const fadeIn = smoothstep(0, 0.6, elapsed);
      pixels = pixels.filter((pixel) => drawPixel(pixel, box, fadeIn));
    }

    function takeArrivals() {
      const spots = arrivals;
      arrivals = [];
      return spots;
    }

    return {
      strength, start, end, step, draw, takeArrivals,
      dustDensity: () => smoothstep(5.4, 6.6, elapsed),
      // while the pixels come in the vortex pulls harder
      pull: () => (pixels ? (1 - smoothstep(2.2, 4.8, elapsed)) * smoothstep(0, 0.6, elapsed) : 0),
    };
  }

  /** Returns null without WebGL or when the graphics driver rejects a shader.
   *  @param {HTMLCanvasElement} canvas  @param {{detail?: number, fps?: number}} [options]  detail: 0.5, 0.75 or 1
   *  @returns {?RunningBrain} */
  window.JarvisBrain = function (canvas, options = {}) {
    const { size, particles } = model.quality(options.detail ?? 1);
    canvas.width = canvas.height = size;
    const gl = canvas.getContext('webgl', { alpha: false, antialias: false });
    if (!gl) return null;
    let vortex;
    try {
      vortex = createVortex(gl, size);
    } catch (error) {
      console.warn('jarvis-brain: ' + error.message);
      return null;
    }
    const motion = model.createMotion();
    const anatomy = createAnatomy(size, motion);
    const ink = createInk(anatomy, motion);
    const intro = createIntro(anatomy, motion, canvas, particles);
    let fps = model.frameLimit(options.fps);
    let frameRequest = 0;
    let lastFrame = 0;
    let pendingSteps = 0;

    /** @param {number} seconds */
    function takeSteps(seconds) {
      // whole simulation steps for the time that passed; after a long pause the backlog is dropped
      pendingSteps += seconds * STEPS_PER_SECOND;
      const steps = Math.min(MAX_STEPS_PER_FRAME, Math.floor(pendingSteps));
      pendingSteps -= steps;
      if (pendingSteps > MAX_STEPS_PER_FRAME) pendingSteps = 0;
      return steps;
    }

    /** @param {number} now */
    function frame(now) {
      frameRequest = requestAnimationFrame(frame);
      const elapsed = (now - lastFrame) / 1000;
      if (elapsed < 1 / fps - 0.002) return;
      lastFrame = now;
      const steps = takeSteps(Math.min(0.1, elapsed));
      if (steps < 1) return;
      const startedAt = performance.now();
      for (let i = 0; i < steps; i++) {
        model.stepMotion(motion);
        intro.step();
      }
      ink.draw(intro);
      vortex.runFeedback(steps, ink.canvas, motion, intro.pull());
      vortex.show(motion, intro.strength[PARTS.CORE]);
      intro.draw();
      brain.ms = performance.now() - startedAt;
    }

    function destroy() {
      cancelAnimationFrame(frameRequest);
      intro.end();
    }

    /** @type {RunningBrain} */
    const brain = {
      canvas,
      ms: 0,   // drawing time of the last frame
      setFps: (value) => { fps = model.frameLimit(value); },
      setState: (state) => { if (Object.hasOwn(STATES, state)) motion.state = state; },
      setLevel: (level) => { motion.level = Math.max(0, Math.min(1, Number(level) || 0)); },
      intro: (seconds) => {
        vortex.clear();
        intro.start(seconds);
      },
      destroy,
    };
    canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      destroy();
    });
    frameRequest = requestAnimationFrame((now) => {
      lastFrame = now;
      frameRequest = requestAnimationFrame(frame);
    });
    return brain;
  };
})();
