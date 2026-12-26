/* hud-terrain.js - 3D voice spectrogram for the BIOMETRIC // AUDIO SPECTROGRAM box (plain WebGL, no libraries; only
   used with a graphics card).
   const s = VoiceTerrain(canvas);                               // null = no WebGL
   s.setState('idle'|'listening'|'thinking'|'speaking');         // orange = listening, blue = speaking
   s.setSource(x);   // an AnalyserNode, or {bands: () => 256 dB values or null} when the sound itself is not in the
                     // browser (Qwen voice)
   s.draw(ms);  s.project(x, y, off);  s.freqPos(hz);  s.sec;  s.destroy();

   The shader and texture helpers are JarvisGl of hud-webgl.js; eased state colours and the "afterglow" pass work as in
   hud-brain.js.
   One height map: x = time (ring buffer), y = frequency (log). The graphics card lifts the mesh, so the
   processor only writes one thin column per step. Band range and count must match SPEC_* in
   jarvis_voice/hud_server.py. */

/* ---------- model: sound levels and camera without WebGL ---------- */
/**
 * @typedef {object} RunningTerrain
 * @property {HTMLCanvasElement} canvas  @property {(ms: number) => void} draw  @property {(state: string) => void} setState
 * @property {(source: ?SoundSource) => void} setSource  the sound to show  @property {number} sec  length of the time axis
 * @property {(frequency: number) => number} freqPos  0..1 on the frequency axis
 * @property {(x: number, y: number, offset: [number, number]) => [number, number]} project  a place on the floor as part of the canvas
 * @property {() => void} destroy
 */
/** @typedef {{matrix: Float32Array, head: number, time: number, colors: number[][]}} TerrainScene */
const JarvisTerrainModel = (() => {
  'use strict';
  const COLUMNS = 512;             // shown at once
  const ROWS = 320;                // frequencies per column
  const SECONDS = 6;               // time the terrain shows
  const COLUMNS_PER_SECOND = COLUMNS / SECONDS;
  const MIN_HZ = 70;
  const MAX_HZ = 9000;
  const HALF_TIME = 1.0;           // half size of the floor along the time and the frequency axis
  const HALF_FREQUENCY = 0.62;
  const SILENCE_DB = -200;
  const CAMERA = {
    eye: [0, 1.80, 1.42], target: [0.05, 0.13, 0.02],
    lens: 0.425,                   // tan of the half angle
    near: 0.1, far: 8,
  };
  /** @param {number} value  @param {number} low  @param {number} high */
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

  /* ---------- log frequency scale: voice gets most of the room ---------- */
  /** @param {number} row */
  const rowFrequency = (row) => MIN_HZ * Math.pow(MAX_HZ / MIN_HZ, row / (ROWS - 1));
  /** @param {number} hz */
  const frequencyPosition = (hz) => Math.log(hz / MIN_HZ) / Math.log(MAX_HZ / MIN_HZ);

  /** @param {Float32Array} spectrum  @param {number} binHz  @param {Float32Array} column */
  function sampleSpectrum(spectrum, binHz, column) {
    // the analyser's evenly spaced bins -> rows; low rows lie between two bins, high rows cover several
    const lastBin = spectrum.length - 1;
    for (let row = 0; row < ROWS; row++) {
      const from = rowFrequency(row) / binHz;
      const to = rowFrequency(row + 1) / binHz;
      const bin = Math.floor(from);
      let level = SILENCE_DB;
      if (to - from < 1.2) {
        const share = from - bin;
        level = spectrum[Math.min(lastBin, bin)] * (1 - share) + spectrum[Math.min(lastBin, bin + 1)] * share;
      } else {
        for (let i = bin; i <= Math.min(lastBin, to); i++) level = Math.max(level, spectrum[i]);
      }
      column[row] = isFinite(level) ? level : SILENCE_DB;
    }
  }

  /** @param {number[]} bands  @param {Float32Array} column */
  function sampleBands(bands, column) {
    // bands already on the log scale, only stretched to the number of rows
    for (let row = 0; row < ROWS; row++) {
      const position = row / (ROWS - 1) * (bands.length - 1);
      const band = Math.floor(position);
      const share = position - band;
      column[row] = bands[band] * (1 - share) + bands[Math.min(bands.length - 1, band + 1)] * share;
    }
  }

  function createLeveller() {
    // dB values -> heights 0..1, in place. Remembers the loudest part lately: quiet microphones get up to 16 dB help
    let reference = -40;
    const blurred = new Float32Array(ROWS);

    /** @param {Float32Array} column */
    function level(column) {
      const peak = column.reduce((highest, db) => Math.max(highest, db), SILENCE_DB);
      if (peak > -75) reference = Math.max(reference - 3 / COLUMNS_PER_SECOND, peak);
      const boost = clamp(-30 - reference, 0, 16);
      for (let row = 0; row < ROWS; row++) {
        const treble = 3 * Math.log2(rowFrequency(row) / 500 + 0.35);   // voices get quieter with pitch: lift the highs
        column[row] = clamp((column[row] + boost + treble + 88) / 76, 0, 1);
      }
      sharpen(column);
    }

    /** @param {Float32Array} column */
    function sharpen(column) {
      // cut the tones of a voice out as separate ridges
      for (let row = 0; row < ROWS; row++) {
        let sum = 0;
        for (let i = -7; i <= 7; i++) sum += column[clamp(row + i, 0, ROWS - 1)];
        blurred[row] = sum / 15;
      }
      for (let row = 0; row < ROWS; row++) {
        column[row] = clamp(column[row] * 0.94 + (column[row] - blurred[row]) * 1.1, 0, 1);
      }
    }

    return { level, reset: () => { reference = -40; } };
  }

  /* ---------- camera ---------- */
  /** @param {number[]} a  @param {number[]} b */
  const subtract = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  /** @param {number[]} a  @param {number[]} b */
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  /** @param {number[]} a  @param {number[]} b */
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  /** @param {number[]} a */
  const normalize = (a) => a.map((part) => part / Math.hypot(...a));

  /** @param {number} aspect  @param {number} time */
  function cameraMatrix(aspect, time) {
    // projection * view, column by column as WebGL wants it; the camera sways a little
    const { eye: [eyeX, eyeY, eyeZ], target, lens, near, far } = CAMERA;
    const sway = 0.035 * Math.sin(time * 0.32);
    const eye = [eyeX + sway * eyeZ, eyeY + 0.02 * Math.sin(time * 0.23), eyeZ - sway * eyeX];
    const back = normalize(subtract(eye, target));
    const right = normalize(cross([0, 1, 0], back));
    const up = cross(back, right);
    const view = [
      right[0], up[0], back[0], 0,
      right[1], up[1], back[1], 0,
      right[2], up[2], back[2], 0,
      -dot(right, eye), -dot(up, eye), -dot(back, eye), 1,
    ];
    const zoom = lens * Math.max(1, 1.62 / aspect);   // narrow boxes: step back so the whole floor stays visible
    const depthScale = (far + near) / (near - far);
    const depthOffset = 2 * far * near / (near - far);
    const matrix = new Float32Array(16);
    for (let column = 0; column < 4; column++) {
      const [x, y, z, w] = view.slice(column * 4, column * 4 + 4);
      matrix.set([x / (zoom * aspect), y / zoom, z * depthScale + w * depthOffset, -z], column * 4);
    }
    return matrix;
  }

  /** @param {number[] | Float32Array} matrix  @param {number} x  @param {number} y  @param {number[]} [offset]
   *  @returns {[number, number]} */
  function projectFloor(matrix, x, y, offset = [0, 0]) {
    // screen position (0..1) of a point on the floor: x 0..1 = old..now, y 0..1 = low..high
    const px = (x * 2 - 1) * HALF_TIME + offset[0];
    const pz = (1 - y * 2) * HALF_FREQUENCY + offset[1];
    const at = (/** @type {number} */ row) => matrix[row] * px + matrix[8 + row] * pz + matrix[12 + row];
    return [at(0) / at(3) * 0.5 + 0.5, 0.5 - at(1) / at(3) * 0.5];
  }

  return {
    COLUMNS, ROWS, SECONDS, COLUMNS_PER_SECOND, HALF_TIME, HALF_FREQUENCY, frequencyPosition, sampleSpectrum,
    sampleBands, createLeveller, cameraMatrix, projectFloor,
  };
})();

(function () {
  'use strict';
  const model = JarvisTerrainModel;
  const { COLUMNS, ROWS, SECONDS, COLUMNS_PER_SECOND, HALF_TIME, HALF_FREQUENCY } = model;
  // ring of 1024 columns (WebGL 1 only wraps powers of two); the newest 512 are shown, 320 of the 512 rows are used
  const RING_COLUMNS = 1024;
  const RING_ROWS = 512;
  const FADE_ROW = ROWS + 1;       // this row holds how much of a column is still there
  const GLOW_SIZE = 512;
  const GLOW_AMOUNT = 0.45;
  const HILL_HEIGHT = 0.74;
  const MELT_SPEED = 2.0;          // speed of the change: old hills sink, colours fade (per second)
  const COLOR_SPEED = 2.6;
  const MAX_COLUMNS_PER_FRAME = 8;
  // quiet to loud, per state: like a heat picture, but in the HUD's orange and blue
  const CALM = [[.00, .03, .06], [.02, .13, .24], [.04, .34, .50], [.16, .66, .84], [.70, .94, 1.0]];
  const PALETTES = {
    idle: CALM,
    thinking: CALM,
    listening: [[.05, .01, .05], [.30, .03, .17], [.80, .13, .06], [1.0, .50, .08], [1.0, .95, .62]],
    speaking: [[.03, .01, .09], [.12, .05, .42], [.05, .21, .82], [.08, .66, 1.0], [.84, .99, 1.0]],
  };

  const SURFACE_VERTEX = `
attribute vec2 p;
uniform sampler2D hm;
uniform mat4 m;
uniform float head, H, t;
varying float vh, va, vf;
varying vec3 vn;
float ht(vec2 q) {
  float x = fract(head - (1. - q.x) * ${((COLUMNS - 2) / RING_COLUMNS).toFixed(5)});
  return texture2D(hm, vec2(x, (q.y * ${ROWS - 1}. + .5) / ${RING_ROWS}.)).r
    * texture2D(hm, vec2(x, ${((FADE_ROW + .5) / RING_ROWS).toFixed(6)})).r;
}
void main() {
  float h = ht(p);
  vec2 e = vec2(${(1 / COLUMNS).toFixed(6)}, ${(1 / ROWS).toFixed(6)});
  float dx = ht(vec2(min(p.x + e.x, 1.), p.y)) - ht(vec2(max(p.x - e.x, 0.), p.y));
  float dy = ht(vec2(p.x, min(p.y + e.y, 1.))) - ht(vec2(p.x, max(p.y - e.y, 0.)));
  vn = normalize(vec3(-dx * 22., 1., dy * 20.));
  vh = h;
  va = 1. - p.x;
  vf = p.y;
  float y = pow(h, 1.35) * H + .006 * sin(p.x * 9. + t * .9) * sin(p.y * 7. - t * .6) * (1. - h);
  gl_Position = m * vec4((p.x * 2. - 1.) * ${HALF_TIME.toFixed(2)}, y,
    (1. - p.y * 2.) * ${HALF_FREQUENCY.toFixed(2)}, 1.);
}`;

  const SURFACE_FRAGMENT = `
precision highp float;
varying float vh, va, vf;
varying vec3 vn;
uniform vec3 c0, c1, c2, c3, c4;
uniform float glow;
vec3 ramp(float x) {
  return x < .22 ? mix(c0, c1, x / .22)
    : x < .48 ? mix(c1, c2, (x - .22) / .26)
    : x < .74 ? mix(c2, c3, (x - .48) / .26)
    : mix(c3, c4, (x - .74) / .26);
}
void main() {
  vec3 n = normalize(vn);
  float l = .52 + .62 * max(dot(n, normalize(vec3(.45, .6, .65))), 0.);
  vec3 k = ramp(clamp(vh * 1.03, 0., 1.)) * mix(l, 1., vh * .5);
  float gx = abs(fract(va * ${(SECONDS * 2).toFixed(1)}) - .5), gy = abs(fract(vf * 8.) - .5);
  k += c2 * .22 * (smoothstep(.485, .5, gx) + smoothstep(.475, .5, gy)) * (1. - smoothstep(.02, .16, vh));
  k += (c4 * .45 + c3 * .35) * exp(-va * 150.) * (.25 + vh);   // bright "now" edge
  k *= 1. - .55 * smoothstep(.55, 1., va);
  if (glow > .5) k *= smoothstep(.34, .85, vh);
  gl_FragColor = vec4(k, 1.);
}`;

  const QUAD_VERTEX = `
attribute vec2 p;
varying vec2 v;
void main() { v = p; gl_Position = vec4(p * 2. - 1., 0., 1.); }`;

  // brain-vortex feedback: last picture is warped and faded, new light goes on top. Here the light rises like heat.
  const FEEDBACK_FRAGMENT = `
precision highp float;
varying vec2 v;
uniform sampler2D prev, ink;
uniform float t;
void main() {
  vec2 c = v;
  c.y -= .0042;
  c.x += .0016 * sin(v.y * 13. + t * 1.3) + .0010 * sin(v.y * 29. - t * 2.1 + v.x * 8.);
  vec2 e = vec2(1.6 / ${GLOW_SIZE}., 0.);
  vec3 near = texture2D(prev, c + e.xy).rgb + texture2D(prev, c - e.xy).rgb
    + texture2D(prev, c + e.yx).rgb + texture2D(prev, c - e.yx).rgb;
  vec3 a = texture2D(prev, c).rgb * .6 + near * .1;
  gl_FragColor = vec4(max(a * .935 - .002, 0.) + texture2D(ink, v).rgb * .10, 1.);
}`;

  const GLOW_FRAGMENT = `
precision highp float;
varying vec2 v;
uniform sampler2D buf;
uniform float amt;
void main() {
  vec3 k = texture2D(buf, v).rgb * amt;
  k *= smoothstep(0., .05, v.x) * smoothstep(1., .95, v.x) * smoothstep(1., .9, v.y);
  gl_FragColor = vec4(k, 1.);
}`;

  /* ---------- WebGL ---------- */
  const { linkProgram, createTexture } = JarvisGl;

  /** @param {WebGLRenderingContext} gl  @param {number} target  @param {BufferSource} data */
  function createBuffer(gl, target, data) {
    const buffer = gl.createBuffer();
    gl.bindBuffer(target, buffer);
    gl.bufferData(target, data, gl.STATIC_DRAW);
    return buffer;
  }

  function gridMesh() {
    // one vertex per column and row, two triangles per cell
    const vertices = new Float32Array(COLUMNS * ROWS * 2);
    const indexes = new Uint32Array((COLUMNS - 1) * (ROWS - 1) * 6);
    let v = 0;
    let i = 0;
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLUMNS; x++) {
        vertices[v++] = x / (COLUMNS - 1);
        vertices[v++] = y / (ROWS - 1);
        if (x === COLUMNS - 1 || y === ROWS - 1) continue;
        const corner = y * COLUMNS + x;
        const below = corner + COLUMNS;
        indexes.set([corner, corner + 1, below, corner + 1, below + 1, below], i);
        i += 6;
      }
    }
    return { vertices, indexes };
  }

  /** @param {WebGLRenderingContext} gl  @param {boolean} hasDepth */
  function createGlowBuffer(gl, hasDepth) {
    const texture = createTexture(gl, {
      width: GLOW_SIZE, height: GLOW_SIZE, format: gl.RGBA, wrap: gl.CLAMP_TO_EDGE,
    });
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    if (hasDepth) {
      const depth = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, GLOW_SIZE, GLOW_SIZE);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    }
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return { texture, framebuffer };
  }

  /** @param {WebGLRenderingContext} gl  @param {Uint8Array} heights */
  function createRenderer(gl, heights) {
    // heights: the ring buffer (RING_COLUMNS x RING_ROWS bytes). Throws when the driver rejects a shader
    const surface = linkProgram(gl, SURFACE_VERTEX, SURFACE_FRAGMENT,
      ['hm', 'm', 'head', 'H', 't', 'c0', 'c1', 'c2', 'c3', 'c4', 'glow']);
    const feedback = linkProgram(gl, QUAD_VERTEX, FEEDBACK_FRAGMENT, ['prev', 'ink', 't']);
    const overlay = linkProgram(gl, QUAD_VERTEX, GLOW_FRAGMENT, ['buf', 'amt']);
    const heightMap = createTexture(gl, {
      width: RING_COLUMNS, height: RING_ROWS, format: gl.LUMINANCE, wrap: gl.REPEAT, data: heights,
    });
    const mesh = gridMesh();
    const meshBuffer = createBuffer(gl, gl.ARRAY_BUFFER, mesh.vertices);
    const quadBuffer = createBuffer(gl, gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]));
    createBuffer(gl, gl.ELEMENT_ARRAY_BUFFER, mesh.indexes);
    gl.enableVertexAttribArray(0);
    const ink = createGlowBuffer(gl, true);
    const glow = [createGlowBuffer(gl, false), createGlowBuffer(gl, false)];
    let current = 0;   // the glow buffer with the latest picture

    /** @param {WebGLBuffer} buffer */
    function useVertices(buffer) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    }

    /** @param {WebGLTexture} texture */
    function drawQuad(texture) {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      useVertices(quadBuffer);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    function uploadHeights() {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, heightMap);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texSubImage2D(
        gl.TEXTURE_2D, 0, 0, 0, RING_COLUMNS, FADE_ROW + 1, gl.LUMINANCE, gl.UNSIGNED_BYTE, heights);
    }

    /** @param {TerrainScene} scene  @param {boolean} onlyGlow */
    function drawSurface({ matrix, head, time, colors }, onlyGlow) {
      const { uniforms } = surface;
      gl.useProgram(surface.program);
      useVertices(meshBuffer);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, heightMap);
      gl.uniform1i(uniforms.hm, 0);
      gl.uniformMatrix4fv(uniforms.m, false, matrix);
      gl.uniform1f(uniforms.head, (head + 0.5) / RING_COLUMNS);
      gl.uniform1f(uniforms.H, HILL_HEIGHT);
      gl.uniform1f(uniforms.t, time);
      gl.uniform1f(uniforms.glow, onlyGlow ? 1 : 0);
      colors.forEach((color, i) => gl.uniform3fv(uniforms['c' + i], color));
      gl.enable(gl.DEPTH_TEST);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.drawElements(gl.TRIANGLES, mesh.indexes.length, gl.UNSIGNED_INT, 0);
      gl.disable(gl.DEPTH_TEST);
    }

    /** @param {TerrainScene} scene */
    function updateGlow(scene) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, ink.framebuffer);
      gl.viewport(0, 0, GLOW_SIZE, GLOW_SIZE);
      drawSurface(scene, true);
      gl.useProgram(feedback.program);
      gl.uniform1i(feedback.uniforms.prev, 0);
      gl.uniform1i(feedback.uniforms.ink, 1);
      gl.uniform1f(feedback.uniforms.t, scene.time);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, ink.texture);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, glow[1 - current].framebuffer);
      drawQuad(glow[current].texture);
      current = 1 - current;
    }

    /** @param {TerrainScene} scene  @param {number} width  @param {number} height */
    function draw(scene, width, height) {
      gl.disable(gl.BLEND);
      uploadHeights();
      updateGlow(scene);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, width, height);
      drawSurface(scene, false);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(overlay.program);
      gl.uniform1i(overlay.uniforms.buf, 0);
      gl.uniform1f(overlay.uniforms.amt, GLOW_AMOUNT);
      drawQuad(glow[current].texture);
      gl.disable(gl.BLEND);
    }

    return { draw };
  }

  /* ---------- sound source ---------- */
  function createListener() {
    // the HUD's own analysers are too coarse for a voice (1024): hang a finer one behind them, it only listens
    /** @type {any} an AnalyserNode, or the live engine's imitation without audio graph */
    let source = null;
    /** @type {?AnalyserNode} */
    let analyser = null;
    /** @type {?Float32Array<ArrayBuffer>} */
    let spectrum = null;

    /** Returns true when the source changed.  @param {?SoundSource & Partial<AnalyserNode>} next */
    function setSource(next) {
      if (next === source) return false;
      if (analyser) {
        try {
          source.disconnect(analyser);
        } catch { /* the HUD already took its audio graph apart */ }
      }
      source = next;
      analyser = null;
      if (next && next.context && next.connect) {
        analyser = next.context.createAnalyser();
        analyser.fftSize = 4096;
        analyser.smoothingTimeConstant = 0;
        next.connect(analyser);
        spectrum = new Float32Array(analyser.frequencyBinCount);
      }
      return true;
    }

    /** @param {Float32Array} column */
    function readColumn(column) {
      // dB per row; false = nothing to hear
      if (analyser) {
        analyser.getFloatFrequencyData(spectrum);
        model.sampleSpectrum(spectrum, analyser.context.sampleRate / 2 / spectrum.length, column);
        return true;
      }
      const bands = source && source.bands && source.bands();
      if (!bands || !bands.length) return false;
      model.sampleBands(bands, column);
      return true;
    }

    // bands arrive less often than columns are drawn, so they are eased; an analyser is exact
    return { setSource, readColumn, easing: () => (analyser ? 1 : 0.6) };
  }

  window.VoiceTerrain = function (canvas) {
    const gl = canvas.getContext('webgl', { alpha: false, antialias: true });
    const canDraw = gl && gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS) &&
      gl.getExtension('OES_element_index_uint');
    if (!canDraw) return null;
    const heights = new Uint8Array(RING_COLUMNS * RING_ROWS);
    let renderer;
    try {
      renderer = createRenderer(gl, heights);
    } catch (error) {
      console.warn('voice-terrain: ' + error.message);
      return null;
    }
    const listener = createListener();
    const leveller = model.createLeveller();
    const column = new Float32Array(ROWS);
    const previous = new Float32Array(ROWS);
    const presence = new Float32Array(RING_COLUMNS).fill(1);   // per column: 1 = full height, 0 = melted
    const melting = new Uint8Array(RING_COLUMNS);              // columns of an earlier voice melt away
    const colors = PALETTES.idle.map((color) => color.slice());
    let state = 'idle';
    let head = 0;            // ring position of the newest column
    let freshColumns = 99;   // columns since the last change of the state
    let lastDraw = 0;
    let pendingColumns = 0;
    let time = 0;
    /** @type {?Float32Array} */
    let matrix = null;
    let isDestroyed = false;

    function addColumn() {
      head = (head + 1) % RING_COLUMNS;
      freshColumns++;
      melting[head] = 0;
      presence[head] = Math.min(1, 0.35 + freshColumns / 25);   // a new voice grows in softly
      const isVoice = state === 'listening' || state === 'speaking';
      if (isVoice && listener.readColumn(column)) leveller.level(column);
      else column.fill(0);
      const easing = listener.easing();
      for (let row = 0; row < ROWS; row++) {
        // rises quickly, sinks slowly
        const eased = previous[row] + (column[row] - previous[row]) * easing;
        previous[row] = Math.max(eased, previous[row] * 0.93);
        heights[row * RING_COLUMNS + head] = previous[row] * 255;
      }
    }

    /** @param {number} seconds */
    function meltColumns(seconds) {
      const sink = Math.exp(-seconds * MELT_SPEED);
      for (let i = 0; i < RING_COLUMNS; i++) {
        if (melting[i]) presence[i] *= sink;
        heights[FADE_ROW * RING_COLUMNS + i] = presence[i] * 255;
      }
    }

    /** @param {number} seconds */
    function addColumns(seconds) {
      pendingColumns += seconds * COLUMNS_PER_SECOND;
      const count = Math.min(MAX_COLUMNS_PER_FRAME, Math.floor(pendingColumns));
      pendingColumns -= count;
      if (pendingColumns > MAX_COLUMNS_PER_FRAME) pendingColumns = 0;   // after a long pause drop the backlog
      for (let i = 0; i < count; i++) addColumn();
    }

    /** @param {number} seconds */
    function easeColors(seconds) {
      const speed = state === 'listening' ? 2 * COLOR_SPEED : COLOR_SPEED;   // your own voice shows its colour faster
      const share = 1 - Math.exp(-seconds * speed);
      PALETTES[state].forEach((target, i) => {
        target.forEach((part, j) => { colors[i][j] += (part - colors[i][j]) * share; });
      });
    }

    function fitCanvas() {
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      const width = Math.max(2, Math.round(canvas.clientWidth * ratio));
      const height = Math.max(2, Math.round(canvas.clientHeight * ratio));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
    }

    /** @param {number} ms */
    function draw(ms) {
      if (isDestroyed) return;
      const seconds = Math.min(0.1, Math.max(0, (ms - lastDraw) / 1000));
      lastDraw = ms;
      time += seconds;
      meltColumns(seconds);
      addColumns(seconds);
      easeColors(seconds);
      fitCanvas();
      matrix = model.cameraMatrix(canvas.width / canvas.height, time);
      renderer.draw({ matrix, head, time, colors }, canvas.width, canvas.height);
    }

    /** @param {?SoundSource} source */
    function setSource(source) {
      if (listener.setSource(source)) leveller.reset();
    }

    return {
      canvas,
      draw,
      setSource,
      sec: SECONDS,
      freqPos: model.frequencyPosition,
      project: (x, y, offset) => (matrix ? model.projectFloor(matrix, x, y, offset) : [0, 0]),
      setState(next) {
        if (!Object.hasOwn(PALETTES, next) || next === state) return;
        state = next;
        freshColumns = 0;
        melting.fill(1);
      },
      destroy() {
        isDestroyed = true;
        setSource(null);
        const extension = gl.getExtension('WEBGL_lose_context');
        if (extension) extension.loseContext();
      },
    };
  };
})();
