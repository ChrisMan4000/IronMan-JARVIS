/* Shader and texture helpers for the two WebGL pictures of the HUD: hud-brain.js and hud-terrain.js. Loaded before both. */
/* exported JarvisGl */
const JarvisGl = (() => {
  'use strict';
  /** @param {WebGLRenderingContext} gl  @param {number} type  @param {string} source  @returns {WebGLShader} */
  function compileShader(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    return shader;
  }

  /** Throws when the graphics driver rejects a shader.
   *  @param {WebGLRenderingContext} gl  @param {string} vertexSource  @param {string} fragmentSource
   *  @param {string[]} uniformNames
   *  @returns {{program: WebGLProgram, uniforms: Record<string, WebGLUniformLocation>}} */
  function linkProgram(gl, vertexSource, fragmentSource, uniformNames) {
    const program = gl.createProgram();
    gl.attachShader(program, compileShader(gl, gl.VERTEX_SHADER, vertexSource));
    gl.attachShader(program, compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource));
    gl.bindAttribLocation(program, 0, 'p');
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    /** @type {Record<string, WebGLUniformLocation>} */
    const uniforms = {};
    uniformNames.forEach((name) => { uniforms[name] = gl.getUniformLocation(program, name); });
    return { program, uniforms };
  }

  /** @param {WebGLRenderingContext} gl
   *  @param {{width: number, height: number, format: number, wrap: number, data?: ?Uint8Array}} options
   *  @returns {WebGLTexture} */
  function createTexture(gl, { width, height, format, wrap, data = null }) {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, format, width, height, 0, format, gl.UNSIGNED_BYTE, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  return { linkProgram, createTexture };
})();
