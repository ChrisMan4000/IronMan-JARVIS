/* hud-terrain.js - 3D voice spectrogram for the BIOMETRIC // AUDIO SPECTROGRAM box (plain WebGL, no libraries; only used with a graphics card).
   const s = VoiceTerrain(canvas);                               // null = no WebGL
   s.setState('idle'|'listening'|'thinking'|'speaking');         // orange = listening, blue = speaking
   s.setSource(x);   // an AnalyserNode, or {bands: () => 256 dB values or null} when the sound itself is not in the browser (Qwen voice)
   s.draw(ms);  s.project(x, y, off);  s.freqPos(hz);  s.destroy();

   GL setup, eased state colours and the feedback "afterglow" pass come from hud-brain.js.
   One height map: x = time (ring buffer), y = frequency (log). The graphics card lifts the mesh, so the
   processor only writes one thin column per step. Band range and count must match SPEC_* in jarvis_voice/hud_server.py. */
(function () {
'use strict';
const T = 512, F = 320, RW = 1024, FH = 512, SEC = 6, HZ = T/SEC, FMIN = 70, FMAX = 9000, GLOW = 512;
// quiet to loud, per state: like a heat picture, but in the HUD's orange and blue
const PAL = {
  idle:      [[.00,.03,.06],[.02,.13,.24],[.04,.34,.50],[.16,.66,.84],[.70,.94,1.0]],
  thinking:  [[.00,.03,.06],[.02,.13,.24],[.04,.34,.50],[.16,.66,.84],[.70,.94,1.0]],
  listening: [[.05,.01,.05],[.30,.03,.17],[.80,.13,.06],[1.0,.50,.08],[1.0,.95,.62]],
  speaking:  [[.03,.01,.09],[.12,.05,.42],[.05,.21,.82],[.08,.66,1.0],[.84,.99,1.0]]};
const CAM = {eye:[0,1.80,1.42], at:[.05,.13,.02], f:.425, h:.74};              // eye, target, tan of the half angle, height
const AX = 1.0, AZ = .62;                                                   // half size: time, frequency

const SURF_V = 'attribute vec2 p;uniform sampler2D hm;uniform mat4 m;uniform float head,H,t;varying float vh,va,vf;varying vec3 vn;'+
 'float ht(vec2 q){float x=fract(head-(1.-q.x)*'+((T-2)/RW).toFixed(5)+');'+
 'return texture2D(hm,vec2(x,(q.y*'+(F-1)+'.+.5)/'+FH+'.)).r*texture2D(hm,vec2(x,'+((F+1.5)/FH).toFixed(6)+')).r;}'+      // row F+1 = how much of a column is still there
 'void main(){float h=ht(p);vec2 e=vec2('+(1/T).toFixed(6)+','+(1/F).toFixed(6)+');'+
 'float dx=ht(vec2(min(p.x+e.x,1.),p.y))-ht(vec2(max(p.x-e.x,0.),p.y)),dy=ht(vec2(p.x,min(p.y+e.y,1.)))-ht(vec2(p.x,max(p.y-e.y,0.)));'+
 'vn=normalize(vec3(-dx*22.,1.,dy*20.));vh=h;va=1.-p.x;vf=p.y;'+
 'float y=pow(h,1.35)*H+.006*sin(p.x*9.+t*.9)*sin(p.y*7.-t*.6)*(1.-h);'+
 'gl_Position=m*vec4((p.x*2.-1.)*'+AX.toFixed(2)+',y,(1.-p.y*2.)*'+AZ.toFixed(2)+',1.);}';
const SURF_F = 'precision highp float;varying float vh,va,vf;varying vec3 vn;uniform vec3 c0,c1,c2,c3,c4;uniform float glow;'+
 'vec3 ramp(float x){return x<.22?mix(c0,c1,x/.22):x<.48?mix(c1,c2,(x-.22)/.26):x<.74?mix(c2,c3,(x-.48)/.26):mix(c3,c4,(x-.74)/.26);}'+
 'void main(){vec3 n=normalize(vn);float l=.52+.62*max(dot(n,normalize(vec3(.45,.6,.65))),0.);'+
 'vec3 k=ramp(clamp(vh*1.03,0.,1.))*mix(l,1.,vh*.5);'+
 'float gx=abs(fract(va*'+(SEC*2).toFixed(1)+')-.5),gy=abs(fract(vf*8.)-.5);k+=c2*.22*(smoothstep(.485,.5,gx)+smoothstep(.475,.5,gy))*(1.-smoothstep(.02,.16,vh));'+
 'k+=(c4*.45+c3*.35)*exp(-va*150.)*(.25+vh);'+                              // bright "now" edge
 'k*=1.-.55*smoothstep(.55,1.,va);if(glow>.5)k*=smoothstep(.34,.85,vh);gl_FragColor=vec4(k,1.);}';
const QV = 'attribute vec2 p;varying vec2 v;void main(){v=p;gl_Position=vec4(p*2.-1.,0.,1.);}';
// brain-vortex feedback: last picture is warped and faded, new light goes on top. Here the light rises like heat.
const FB_F = 'precision highp float;varying vec2 v;uniform sampler2D prev,ink;uniform float t;void main(){vec2 c=v;'+
 'c.y-=.0042;c.x+=.0016*sin(v.y*13.+t*1.3)+.0010*sin(v.y*29.-t*2.1+v.x*8.);vec2 e=vec2(1.6/'+GLOW+'.,0.);'+
 'vec3 a=texture2D(prev,c).rgb*.6+(texture2D(prev,c+e.xy).rgb+texture2D(prev,c-e.xy).rgb+texture2D(prev,c+e.yx).rgb+texture2D(prev,c-e.yx).rgb)*.1;'+
 'gl_FragColor=vec4(max(a*.935-.002,0.)+texture2D(ink,v).rgb*.10,1.);}';
const OUT_F = 'precision highp float;varying vec2 v;uniform sampler2D buf;uniform float amt;void main(){vec3 k=texture2D(buf,v).rgb*amt;'+
 'k*=smoothstep(0.,.05,v.x)*smoothstep(1.,.95,v.x)*smoothstep(1.,.9,v.y);gl_FragColor=vec4(k,1.);}';

window.VoiceTerrain = function (cv) {
  const gl = cv.getContext('webgl', {alpha:false, antialias:true});
  if (!gl || !gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS) || !gl.getExtension('OES_element_index_uint')) return null;
  let P;
  const prog = (vs, fs, names) => { const p = gl.createProgram();
    [[gl.VERTEX_SHADER,vs],[gl.FRAGMENT_SHADER,fs]].forEach(([ty,src]) => { const s = gl.createShader(ty); gl.shaderSource(s,src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); gl.attachShader(p, s); });
    gl.bindAttribLocation(p,0,'p'); gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {}; names.split(',').forEach(n => u[n] = gl.getUniformLocation(p,n)); return {p, u}; };
  try { P = {surf:prog(SURF_V,SURF_F,'hm,m,head,H,t,c0,c1,c2,c3,c4,glow'), fb:prog(QV,FB_F,'prev,ink,t'), out:prog(QV,OUT_F,'buf,amt')}; }
  catch (e) { if (window.console) console.warn('voice-terrain: ' + e.message); return null; }

  const tex = (w, h, fmt, wrapS, data) => { const x = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D,x); gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
    gl.texImage2D(gl.TEXTURE_2D,0,fmt,w,h,0,fmt,gl.UNSIGNED_BYTE,data||null);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,wrapS); gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE); return x; };
  // ring of 1024 columns (WebGL 1 only wraps powers of two); the newest 512 are shown, 320 of the 512 rows are used
  const data = new Uint8Array(RW*FH), hm = tex(RW,FH,gl.LUMINANCE,gl.REPEAT,data);
  // mesh
  const verts = new Float32Array(T*F*2), idx = new Uint32Array((T-1)*(F-1)*6); let q = 0;
  for (let y = 0; y < F; y++) for (let x = 0; x < T; x++) { verts[q++] = x/(T-1); verts[q++] = y/(F-1); }
  q = 0; for (let y = 0; y < F-1; y++) for (let x = 0; x < T-1; x++) { const a = y*T+x; idx[q++]=a; idx[q++]=a+1; idx[q++]=a+T; idx[q++]=a+1; idx[q++]=a+T+1; idx[q++]=a+T; }
  const vb = gl.createBuffer(), ib = gl.createBuffer(), qb = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER,vb); gl.bufferData(gl.ARRAY_BUFFER,verts,gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER,qb); gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([0,0,1,0,0,1,1,1]),gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,idx,gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  const use = b => { gl.bindBuffer(gl.ARRAY_BUFFER,b); gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0); };
  // glow buffers: [0],[1] ping-pong, [2] ink with depth
  const G = [0,1,2].map(i => { const t = tex(GLOW,GLOW,gl.RGBA,gl.CLAMP_TO_EDGE), f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER,f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,t,0);
    if (i === 2) { const d = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER,d); gl.renderbufferStorage(gl.RENDERBUFFER,gl.DEPTH_COMPONENT16,GLOW,GLOW); gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,d); }
    gl.clearColor(0,0,0,1); gl.clear(gl.COLOR_BUFFER_BIT); return {t, f}; });
  let cur = 0;

  // ---------- state ----------
  let state = 'idle', src = null, an = null, spec = null, ref = -40, head = 0, last = 0, acc = 0, t = 0, dead = false;
  const MELT = 2.0, FADE = 2.6;                                              // speed of the change: old hills sink, colours fade (per second)
  const gain = new Float32Array(RW).fill(1), melting = new Uint8Array(RW);   // per column; columns of an earlier voice melt away
  let fresh = 99;                                                            // columns since the last change
  const col = PAL.idle.map(c => c.slice()), cam = CAM, row = new Float32Array(F), prev = new Float32Array(F), sharp = new Float32Array(F);
  let M = null;

  // ---------- one column in dB: log frequency scale, voice gets most of the room ----------
  function fromAnalyser() {
    const n = an.frequencyBinCount, hz = an.context.sampleRate/2/n; if (!spec || spec.length !== n) spec = new Float32Array(n);
    an.getFloatFrequencyData(spec);
    for (let y = 0; y < F; y++) { const a = FMIN*Math.pow(FMAX/FMIN,y/(F-1))/hz, b = FMIN*Math.pow(FMAX/FMIN,(y+1)/(F-1))/hz, i0 = Math.floor(a);
      let db = -200;
      if (b-a < 1.2) db = spec[Math.min(n-1,i0)]*(1-a+i0)+spec[Math.min(n-1,i0+1)]*(a-i0);
      else for (let i = i0; i <= Math.min(n-1,b); i++) if (spec[i] > db) db = spec[i];
      row[y] = isFinite(db) ? db : -200; }
    return true;
  }
  function fromBands() {
    const b = src.bands && src.bands(); if (!b || !b.length) return false;
    for (let y = 0; y < F; y++) { const x = y/(F-1)*(b.length-1), i = Math.floor(x), k = x-i; row[y] = b[i]*(1-k)+b[Math.min(b.length-1,i+1)]*k; }
    return true;
  }
  // the HUD's own analysers are too coarse for a voice (1024): hang a finer one behind them, it only listens
  function setSource(x) {
    if (x === src) return;
    if (an && src) try { src.disconnect(an); } catch (e) { /* already gone */ }
    src = x; an = null; ref = -40;
    if (x && x.context && x.connect) { an = x.context.createAnalyser(); an.fftSize = 4096; an.smoothingTimeConstant = 0; x.connect(an); }
  }
  function column() {
    head = (head+1)%RW; fresh++; melting[head] = 0; gain[head] = Math.min(1, .35+fresh/25);      // a new voice grows in softly
    const live = src && (state === 'listening' || state === 'speaking') && (an ? fromAnalyser() : fromBands());
    if (live) {
      let pk = -200; for (let y = 0; y < F; y++) if (row[y] > pk) pk = row[y];
      if (pk > -75) ref = Math.max(ref-3/HZ, pk);                            // loudest part lately: quiet microphones get up to 16 dB help
      const boost = Math.max(0, Math.min(16, -30-ref));
      for (let y = 0; y < F; y++) { const f = FMIN*Math.pow(FMAX/FMIN,y/(F-1));                   // voices get quieter with pitch: lift the highs
        row[y] = Math.max(0, Math.min(1, (row[y]+boost+3.0*Math.log2(f/500+.35)+88)/76)); }
      for (let y = 0; y < F; y++) { let m = 0; for (let i = -7; i <= 7; i++) m += row[Math.max(0, Math.min(F-1, y+i))]; sharp[y] = m/15; }
      for (let y = 0; y < F; y++) row[y] = Math.max(0, Math.min(1, row[y]*.94+(row[y]-sharp[y])*1.1));      // cut the tones of a voice out as separate ridges
    } else row.fill(0);
    for (let y = 0; y < F; y++) { const v = Math.max(an ? row[y] : prev[y]+(row[y]-prev[y])*.6, prev[y]*.93); prev[y] = v; data[y*RW+head] = v*255; }
  }

  // ---------- camera ----------
  const sub = (a, b) => [a[0]-b[0],a[1]-b[1],a[2]-b[2]], dot = (a, b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2],
    cross = (a, b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]], norm = a => { const l = Math.hypot(a[0],a[1],a[2]); return [a[0]/l,a[1]/l,a[2]/l]; };
  function matrix(asp) {
    const sway = .035*Math.sin(t*.32), e = [cam.eye[0]+sway*cam.eye[2], cam.eye[1]+.02*Math.sin(t*.23), cam.eye[2]-sway*cam.eye[0]];
    const z = norm(sub(e,cam.at)), x = norm(cross([0,1,0],z)), y = cross(z,x), k = cam.f*Math.max(1, 1.62/asp), n = .1, fr = 8;
    const V = [x[0],y[0],z[0],0, x[1],y[1],z[1],0, x[2],y[2],z[2],0, -dot(x,e),-dot(y,e),-dot(z,e),1];
    const A = 1/(k*asp), B = 1/k, C = (fr+n)/(n-fr), D = 2*fr*n/(n-fr), m = new Float32Array(16);
    for (let c = 0; c < 4; c++) { m[c*4] = V[c*4]*A; m[c*4+1] = V[c*4+1]*B; m[c*4+2] = V[c*4+2]*C+V[c*4+3]*D; m[c*4+3] = -V[c*4+2]; }
    return m;
  }
  function surface(glow) {
    const s = P.surf, u = s.u; gl.useProgram(s.p); use(vb); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,ib);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D,hm);
    gl.uniform1i(u.hm,0); gl.uniformMatrix4fv(u.m,false,M); gl.uniform1f(u.head,(head+.5)/RW); gl.uniform1f(u.H,cam.h); gl.uniform1f(u.t,t);
    gl.uniform1f(u.glow,glow);
    ['c0','c1','c2','c3','c4'].forEach((n,i) => gl.uniform3fv(u[n],col[i]));
    gl.enable(gl.DEPTH_TEST); gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT); gl.drawElements(gl.TRIANGLES,idx.length,gl.UNSIGNED_INT,0); gl.disable(gl.DEPTH_TEST);
  }
  const quad = () => { use(qb); gl.drawArrays(gl.TRIANGLE_STRIP,0,4); };

  function draw(ms) {
    if (dead) return;
    const dt = Math.min(.1, Math.max(0,(ms-last)/1000)); last = ms; t += dt;
    const sink = Math.exp(-dt*MELT);
    for (let x = 0; x < RW; x++) { if (melting[x]) gain[x] *= sink; data[(F+1)*RW+x] = gain[x]*255; }
    acc += dt*HZ; let n = Math.min(8,Math.floor(acc)); acc -= n; if (acc > 8) acc = 0;
    while (n-- > 0) column();
    const e1 = 1-Math.exp(-dt*(state === 'listening' ? 2*FADE : FADE));       // your own voice shows its colour faster
    PAL[state].forEach((c,i) => { for (let j = 0; j < 3; j++) col[i][j] += (c[j]-col[i][j])*e1; });
    const dpr = Math.min(2, window.devicePixelRatio||1), w = Math.max(2,Math.round(cv.clientWidth*dpr)), h = Math.max(2,Math.round(cv.clientHeight*dpr));
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    M = matrix(w/h);
    gl.disable(gl.BLEND); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D,hm); gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,RW,F+2,gl.LUMINANCE,gl.UNSIGNED_BYTE,data);
    // afterglow
    gl.bindFramebuffer(gl.FRAMEBUFFER,G[2].f); gl.viewport(0,0,GLOW,GLOW); surface(1);
    gl.useProgram(P.fb.p); gl.uniform1i(P.fb.u.prev,0); gl.uniform1i(P.fb.u.ink,1); gl.uniform1f(P.fb.u.t,t);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D,G[2].t); gl.activeTexture(gl.TEXTURE0);
    gl.bindFramebuffer(gl.FRAMEBUFFER,G[1-cur].f); gl.bindTexture(gl.TEXTURE_2D,G[cur].t); quad(); cur = 1-cur;
    // picture
    gl.bindFramebuffer(gl.FRAMEBUFFER,null); gl.viewport(0,0,w,h); surface(0);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE,gl.ONE); gl.useProgram(P.out.p); gl.uniform1i(P.out.u.buf,0); gl.uniform1f(P.out.u.amt,.45);
    gl.bindTexture(gl.TEXTURE_2D,G[cur].t); quad(); gl.disable(gl.BLEND);
  }

  // screen position (0..1) of a point on the floor: x 0..1 = old..now, y 0..1 = low..high
  function project(x, y, off) { if (!M) return [0,0]; off = off||[0,0]; const p = [(x*2-1)*AX+off[0],0,(1-y*2)*AZ+off[1]];
    const w = M[3]*p[0]+M[7]*p[1]+M[11]*p[2]+M[15]; return [(M[0]*p[0]+M[8]*p[2]+M[12])/w*.5+.5, .5-(M[1]*p[0]+M[9]*p[2]+M[13])/w*.5]; }
  return {canvas:cv, draw, project, sec:SEC, freqPos: f => Math.log(f/FMIN)/Math.log(FMAX/FMIN),
    setState: s => { if (!PAL[s] || s === state) return; state = s; fresh = 0; melting.fill(1); },
    setSource,
    destroy: () => { dead = true; setSource(null); const x = gl.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); }};
};
})();
