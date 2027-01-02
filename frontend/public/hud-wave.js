/* hud-wave.js - the picture of the NEURAL CORE box: a glitching wave of points with the activity in its centre, a number that is
   made of points too (WebGL 2, no libraries; only used with a graphics card).
   const wave = JarvisWave(canvas);      // null = no WebGL 2; the canvas need not be in the page
   wave.draw({t, width, height, activity, color, text});   // width and height in pixels of the canvas, activity 0..1
   wave.stage();                         // how far labels and crosshairs are, see stageAt
   wave.restart();                       // jumps to the empty line and builds the wave up (boot animation)

   It repeats every 12.2 seconds: wave, smear, crushed to a line, built up again. Every place comes from the clock in the vertex
   shader; the processor only moves the points of the number when the text changes. Light goes on black: draw the canvas with
   'lighter'. hud-neural.js puts it into the box. */

/**
 * @typedef {object} WaveScene  @property {number} t  ms  @property {number} width  @property {number} height
 * @property {number} activity  0..1  @property {number[]} color  red, green, blue 0..1  @property {string} text  like "42%"
 * @typedef {Record<'smear'|'collapse'|'flash'|'line'|'grainR'|'grainL'|'branch'|'hull'|'spikes'|'dense'|'cross'|'crossOut'|'label'|
 *   'typed'|'fresh'|'digits', number>} WaveStage  all 0..1
 * @typedef {object} RunningWave  @property {HTMLCanvasElement} canvas  @property {(scene: WaveScene) => void} draw
 * @property {() => WaveStage} stage  @property {() => void} restart
 * @typedef {{char: string, x: number, y: number, size: number}} PlacedChar
 */
const JarvisWaveModel = (() => {
  'use strict';
  const LOOP_SECONDS = 12.2;
  const LINE_SECONDS = 3.4;        // here only the crushed line is left
  const PICTURE = { width: 1024, height: 512, spanX: 0.84, spanY: 0.42 };   // the number's picture and its size in the wave
  const DIGIT = { size: 400, advance: 203, baseline: 142 };
  const PERCENT = { size: 230, advance: 180, baseline: -22 };

  /** Smooth step from 0 at `from` to 1 at `to`.  @param {number} t  @param {number} from  @param {number} to */
  function ramp(t, from, to) {
    const x = Math.max(0, Math.min(1, (t - from) / (to - from)));
    return x * x * (3 - 2 * x);
  }
  /** Up between a and b, down between c and d.
   *  @param {number} t  @param {number} a  @param {number} b  @param {number} c  @param {number} d */
  const pulse = (t, a, b, c, d) => ramp(t, a, b) * (1 - ramp(t, c, d));

  /** What is visible at second t of the loop.  @param {number} t  @returns {WaveStage} */
  function stageAt(t) {
    /** Everything is there until the crush, then it comes back between two times.  @param {number} from  @param {number} to */
    const back = (from, to) => (t < 3.5 ? 1 : ramp(t, from, to));
    return {
      smear: pulse(t, 1.95, 3.0, 4.0, 5.0),
      collapse: pulse(t, 2.75, 3.25, 3.7, 3.72),
      flash: pulse(t, 2.7, 3.15, 3.4, 4.3),
      line: back(3.72, 4.9),
      grainR: back(4.15, 4.6),
      grainL: back(8.9, 10),
      branch: back(4.7, 7.4),
      hull: pulse(t, 5.3, 7.1, 9.0, 10),
      spikes: back(6.0, 7.0),
      dense: t < 3.5 ? 1 : 0.12 * ramp(t, 3.72, 4.6) + 0.33 * ramp(t, 5, 7.4) + 0.55 * ramp(t, 8, 10.4),
      cross: t < 3.3 ? 1 - ramp(t, 2.75, 3) : 1,
      crossOut: t < 3.3 ? 1 : ramp(t, 3.62, 3.95),
      label: t < 3.5 ? 1 - ramp(t, 2.1, 3.05) : 1,
      typed: back(3.8, 4.5),
      fresh: t > 3.6 ? 1 - ramp(t, 4.7, 5.2) : 0,
      digits: 1 - pulse(t, 2.85, 3.2, 3.62, 4.05),
    };
  }

  /** A small random generator: the same numbers with every start.  @param {number} seed */
  function seeded(seed) {
    let state = seed;
    return () => {
      state = (state * 16807) % 2147483647;
      return state / 2147483647;
    };
  }

  /** Centres the text in the picture; the percent sign is small and raised.  @param {string} text  @returns {PlacedChar[]} */
  function placeChars(text) {
    const chars = [...text].map((char) => ({ char, shape: char === '%' ? PERCENT : DIGIT }));
    let left = (PICTURE.width - chars.reduce((sum, { shape }) => sum + shape.advance, 0)) / 2;
    return chars.map(({ char, shape }) => {
      const x = left + shape.advance / 2;
      left += shape.advance;
      return { char, x, y: PICTURE.height / 2 + shape.baseline, size: shape.size };
    });
  }

  /** The points of the wave, four numbers each: kind, place on the line 0..1, lane, random. The kinds are the branches of
   *  POINT_VERTEX.  @returns {Float32Array<ArrayBuffer>} */
  function wavePoints() {
    const random = seeded(31);
    /** @type {number[]} */
    const values = [];
    /** @param {number} kind  @param {number} lanes  @param {number} count  points per lane */
    const add = (kind, lanes, count) => {
      for (let lane = 0; lane < lanes; lane++) {
        for (let i = 0; i < count; i++) values.push(kind, (i + 0.5) / count, lane, random());
      }
    };
    add(0, 44, 620);               // strands of the core
    add(1, 6, 210);                // dotted hills
    add(2, 15, 13 * 110);          // spikes
    for (let i = 0; i < 30000; i++) values.push(3, random(), Math.floor(random() * 9), random());   // grain
    add(4, 2, 1900);               // hull
    add(5, 110, 14);               // loose pieces
    add(6, 190, 26);               // short dashes
    add(7, 5, 460);                // bright axis
    return new Float32Array(values);
  }

  return { LOOP_SECONDS, LINE_SECONDS, PICTURE, ramp, stageAt, seeded, placeChars, wavePoints };
})();

(function () {
  'use strict';
  const { LOOP_SECONDS, LINE_SECONDS, PICTURE, stageAt, seeded, placeChars, wavePoints } = JarvisWaveModel;
  const POINTS_PER_CHAR = 2000;
  const MAX_CHARS = 4;             // "100%"
  const MORPH_SECONDS = 0.35;
  // the HUD's orange (#ff9a3d) in every state, a bit deeper here because the glow makes it lighter
  const NUMBER_COLOR = [1, 0.55, 0.17];
  const FONT = '"Wave Digits","Saira Condensed","Arial Narrow",sans-serif';
  const FONT_FILE = 'fonts/SairaCondensed-SemiBold.woff2';

  /* ---------- shaders; x runs from -1 to 1 over the box, y has the same unit ---------- */
  const NOISE = `
float h1(float n){return fract(sin(mod(n,6283.)*12.9898)*43758.5453);}
float h2(vec2 p){p=fract(p*vec2(.1031,.1130));p+=dot(p,p.yx+33.33);return fract((p.x+p.y)*p.x*17.17);}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(h2(i),h2(i+vec2(1,0)),f.x),mix(h2(i+vec2(0,1)),h2(i+vec2(1,1)),f.x),f.y);}
float fb(vec2 p){return (vn(p)*.55+vn(p*2.1+7.)*.3+vn(p*4.3+3.)*.15)*2.-1.;}`;

  const POINT_VERTEX = `#version 300 es
precision highp float;
layout(location=0) in vec4 a;     // kind, place 0..1, lane, random
layout(location=1) in vec4 b;     // particle number: from xy, to xy
uniform float T,uAct,uAspect,uPx,uLine,uBranch,uHull,uSpike,uDense,uCol,uGL,uGR,uMorph,uDig;
out vec4 vC;
${NOISE}
void main(){
  float k=a.x,u=a.y,l=a.z,s=a.w,x=0.,y=0.,al=0.,wh=.5,sz=1.;
  float push=.75+.75*uAct;
  if(k<.5){                                             // strands of the core
    float a0=-.52+.3*h1(l+1.),a1=.5-.35*h1(l+5.);
    x=mix(a0,a1,u);
    float env=smoothstep(0.,.18,u)*smoothstep(1.,.72,u);
    float amp=(.02+.085*pow(h1(l+9.),2.2))*push;
    y=(fb(vec2(x*6.+l*7.3,T*.55+l))*amp*1.9+fb(vec2(x*46.,T*1.5+l))*.007)*env;
    x+=(s-.5)*.004;
    float gate=vn(vec2(x*15.+l*4.,T*.8+l));
    al=smoothstep(.25,.55,gate)*.55*step(l,uDense*44.); wh=.15+.6*gate*h1(l*3.);
  }else if(k<1.5){                                      // dotted hills, three lines each
    float top=l<3.?1.:-1.,i=mod(l,3.),g=l<3.?0.:1.;
    x=(g<.5?mix(-.30,.06,u):mix(-.11,.22,u))+(.05*fb(vec2(T*.23,g*9.)));
    float c=(g<.5?-.185:.005)+.05*fb(vec2(T*.23,g*9.));
    float d=x-c,w=d<0.?.05:.07;
    float hill=exp(-d*d/(w*w*1.6))+.42*exp(-pow((d-.1)/.045,2.))*(.7+.6*vn(vec2(x*60.,g+T)));
    float big=.11+.24*pow(vn(vec2(T*.42+g*5.,g*3.)),1.3);
    y=top*hill*big*push*(1.-.07*i)+fb(vec2(x*9.+i*5.+g*20.,T*.4))*.05*(1.15-uBranch*.7)+fb(vec2(x*55.,T+i))*.006;
    y*=mix(.25,1.,uBranch); x=mix(-.12+(x+.12)*.55,x,uBranch);
    al=smoothstep(0.,.06,uBranch)*(.72-.2*i)*smoothstep(0.,.05,u)*smoothstep(1.,.9,u); wh=1.; sz=.85;
  }else if(k<2.5){                                      // spikes: combs of upright lines
    float r=.9+1.1*h1(l*3.7),tt=T*r+h1(l)*9.,n=floor(tt),f=fract(tt);
    float q=h1(n*1.7+l*13.);
    float cx=mix(-.47,.45,pow(h1(n*3.1+l*7.),1.15)); float sgn=h1(n*5.3+l*2.)<.5?-1.:1.;
    float H=(.045+.46*pow(q,2.6)*(.35+.9*uAct))*smoothstep(0.,.14,f)*(1.-smoothstep(.55,1.,f))*(.9+.1*h1(floor(T*24.)+l));
    float w=.016+.034*q,bar=(floor(u*13.)/12.)*2.-1.;
    float hh=H*pow(max(0.,1.-abs(bar)),1.15)+.004;
    float v=fract(u*13.); x=cx+bar*w; y=sgn*v*hh; x+=(h1(s*77.+floor(T*18.))-.5)*.0022;
    al=uSpike*mix(.95,.6,v)*smoothstep(.05,.5,q)*(.75+.25*step(.3,s)); wh=.5; 
  }else if(k<3.5){                                      // grain columns, out to both ends
    float cols=230.,c=floor(u*cols);
    x=mix(-.86,.9,(c+h1(c*7.))/cols)+(h1(s*41.)-.5)*.005;
    float e=vn(vec2(c*.16,floor(T*7.)*.31)),e2=h1(c*3.+floor(T*5.));
    float hh=.02+.11*pow(e,2.2)*(.5+.7*e2)*push;
    float n=(h1(s*17.3+l)+h1(s*31.7+l)+h1(s*53.9+l))/1.5-1.;
    y=n*hh*1.5;
    float mid=smoothstep(-.52,-.4,x)*smoothstep(.45,.3,x);
    al=.5*smoothstep(.9,.72,abs(x))*max(max(mid*.5*min(1.,uDense*1.9),smoothstep(.16,.45,x)*uGR),smoothstep(-.3,-.55,x)*uGL)*step(.25,h1(s*7.+floor(T*14.)));
    wh=.3;
  }else if(k<4.5){                                      // pointed hull on the left, torn to the right
    float top=l<.5?1.:-1.,q=u;
    x=mix(-.7,.56,q);
    float body=.165*pow(sin(3.1416*pow(q,.78)),1.05);
    float rough=(1.-uHull)*.13*fb(vec2(q*9.+top*4.,T*.6))+.012*fb(vec2(q*50.,T+top));
    float in_=s<.55?1.:pow(s,.7);
    y=top*body*in_+rough; x+=(1.-uHull)*.12*fb(vec2(q*4.,T*.5+top))+(s>.55?(h1(s*99.)-.5)*.03:0.);
    float tear=smoothstep(.34,.6,vn(vec2(q*22.+top*9.,T*.5)));
    al=uHull*(s<.55?mix(.5,tear*tear*.4,smoothstep(.1,.3,q)):.2*smoothstep(.45,.05,q)); wh=.75;
  }else if(k<5.5){                                      // loose pieces around it
    float n=floor(T*.45+h1(l)*7.),f=fract(T*.45+h1(l)*7.);
    float an=h1(l*2.3+n)*6.283,ra=.75+.4*h1(l*5.+n);
    x=cos(an)*.56*ra+f*.02; y=sin(an)*.2*ra*(.6+uAct*.7);
    float sl=(h1(l*9.+n)-.5)*.5-x*sign(y)*.7,len=.01+.05*pow(h1(l*4.+n),2.);
    x+=(u-.5)*len; y+=(u-.5)*len*sl+fb(vec2(u*9.,l))*.003;
    al=.4*step(.5,uBranch*.9+.05)*smoothstep(0.,.1,f)*(1.-smoothstep(.6,1.,f))*step(.3,h1(l+n*3.)); wh=.9;
  }else if(k<6.5){                                      // short level dashes
    float n=floor(T*3.+h1(l)*5.);
    float g=(h1(l*3.+n)+h1(l*7.+n)+h1(l*11.+n))/1.5-1.;
    x=mix(-.56,.56,h1(l*2.1+n*.7))+u*(.02+.09*h1(l*8.+n)); y=g*.085*push;
    al=.5*uDense*step(.2,h1(l+n)); wh=.7;
  }else if(k<7.5){                                      // the bright axis
    x=mix(-.28,.5,u)*mix(.05,1.,uLine)+.05*(1.-uLine); y=(l-2.)*.0035*(1.-.6*u)+fb(vec2(x*20.,T+l))*.002;
    al=.8*smoothstep(0.,.2,u)*smoothstep(1.,.6,u)*step(.01,uLine); wh=1.;
  }else{                                                // the number made of points
    float e=clamp(uMorph*1.6-s*.6,0.,1.); e=e*e*(3.-2.*e);
    vec2 p=mix(b.xy,b.zw,e);
    float away=sin(e*3.1416)*step(.0001,distance(b.xy,b.zw));   // only digits that change fly
    p+=vec2((h1(s*13.)-.5)*.1,(h1(s*29.)-.5)*.02)*away;
    float n=floor(T*2.2+h1(s*57.)*9.),f=fract(T*2.2+h1(s*57.)*9.);
    if(h1(s*83.+n)<.07+.1*uAct) p.x+=(h1(s*19.+n)<.5?-1.:1.)*f*f*.16;    // some are carried off along the wave
    p.x+=step(.93,h1(floor(p.y*90.)+floor(T*9.)*3.))*.018;
    p.y=(floor(p.y*190.)+.5)/190.*mix(.02,1.,uDig);
    x=p.x;y=p.y; al=.8*(.65+.35*h1(s*7.+floor(T*12.)))*smoothstep(0.,.2,uDig); wh=.9; sz=1.;
  }
  if(k<7.5){
    y*=(1.-uCol*.985)*clamp(uAspect*1.4,1.,1.35);       // tall boxes get a taller wave
    al*=(1.-uCol*.55)*.8*min(1.,pow(uPx,1.6));          // small boxes: the same points on fewer pixels, so less light each
  }
  gl_Position=vec4(x,(y+.015)/uAspect,0.,1.);
  gl_PointSize=max(1.,uPx*sz*(wh>.85?1.25:1.));
  vC=vec4(vec3(wh),al);
}`;

  const POINT_FRAGMENT = `#version 300 es
precision mediump float;
in vec4 vC;
out vec4 o;
uniform vec3 uLo, uHi;
void main() { o = vec4(mix(uLo, uHi, vC.r) * vC.a, vC.a); }`;

  const QUAD_VERTEX = `#version 300 es
in vec2 p;
out vec2 v;
void main() { v = p * .5 + .5; gl_Position = vec4(p, 0., 1.); }`;

  // the number: first a dark halo (multiplied), then a faint body under its points (added)
  const NUMBER_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v;
out vec4 o;
uniform sampler2D uT;
uniform float T, uAspect, uDig, uHalo, uAct;
uniform vec3 uHi;
${NOISE}
float ink(vec2 q, float lod) {
  vec2 c = vec2(q.x / ${PICTURE.spanX} + .5, (q.y - .015) / (${PICTURE.spanY} * max(uDig, .012)) + .5);
  if (c.x < 0. || c.x > 1. || c.y < 0. || c.y > 1.) return 0.;
  return textureLod(uT, c, lod).r;
}
void main() {
  vec2 q = vec2(v.x * 2. - 1., (v.y * 2. - 1.) * uAspect);
  if (uHalo > .5) {
    float halo = clamp(ink(q, 4.) * 1.8 + ink(q, 5.5) * 2.4, 0., 1.) * smoothstep(.1, .8, uDig);
    o = vec4(vec3(1. - halo * .96), 1.);
    return;
  }
  float row = floor(q.y * 120.), tick = floor(T * 11.);
  float cut = step(.955 - .05 * uAct, h1(row * 1.3 + tick * 7.)) * (h1(row + tick) - .5) * .09;   // single rows slip sideways
  float body = ink(q + vec2(cut, 0.), 0.) * .6;
  o = vec4(uHi * body * smoothstep(0., .15, uDig) * mix(1.6, 1., uDig), body);
}`;

  // last pass: rows are pulled out to the right from every bright point ("pixel sort"), glow, the beam of the crush
  const FINISH_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v;
out vec4 o;
uniform sampler2D uP;
uniform float T, uSmear, uFlash, uAspect;
uniform vec2 uRes;
uniform vec3 uHi;
${NOISE}
void main() {
  float row = floor(v.y * uRes.y * .5);
  float length_ = h1(row * .731 + floor(T * 6.) * .17);
  vec3 c = texture(uP, v).rgb;
  if (uSmear > .003) {
    float reach = uSmear * (.04 + .62 * length_ * length_);
    float jitter = h1(dot(floor(v * uRes), vec2(1., 57.))) / 44.;
    vec3 streak = vec3(0.);
    for (int i = 0; i < 44; i++) {
      float k = float(i) / 44. + jitter;
      vec2 from = v - vec2(k * reach, 0.);
      if (from.x < 0.) break;
      streak = max(streak, texture(uP, from).rgb * pow(1. - min(k, 1.), 1.7));
    }
    c = max(c * (1. - .55 * uSmear), streak * (.55 + .35 * h1(row * 1.93)));
  }
  c += textureLod(uP, v, 2.).rgb * .225 + textureLod(uP, v, 3.5).rgb * .21 + textureLod(uP, v, 5.).rgb * .225;
  float y = (v.y - .5) * uAspect - .0075;
  float beam = exp(-abs(y) * (30. + 260. * v.x)) * exp(-v.x * 3.1) * (.75 + .25 * h1(row));
  beam += exp(-abs(y) * 520.) * .55 * exp(-pow((v.x - .5) * 2.6, 2.));
  c += uHi * beam * uFlash * 1.15;
  o = vec4(min(c, 1.), 1.);
}`;

  const POINT_UNIFORMS = ['T', 'uAct', 'uAspect', 'uPx', 'uLine', 'uBranch', 'uHull', 'uSpike', 'uDense', 'uCol', 'uGL', 'uGR',
    'uMorph', 'uDig', 'uLo', 'uHi'];

  /* ---------- the number as a picture and as points ---------- */
  /** @param {() => void} onFont  called when the digits' own font has arrived */
  function createNumberPicture(onFont) {
    const canvas = document.createElement('canvas');
    canvas.width = PICTURE.width;
    canvas.height = PICTURE.height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    /** @type {Map<string, Float32Array>} */
    const shapes = new Map();

    /** @param {PlacedChar[]} chars */
    function paint(chars) {
      context.fillStyle = '#000';
      context.fillRect(0, 0, PICTURE.width, PICTURE.height);
      context.fillStyle = '#fff';
      context.textAlign = 'center';
      chars.forEach(({ char, x, y, size }) => {
        context.font = '600 ' + size + 'px ' + FONT;
        context.fillText(char, x, y);
      });
    }

    /** Random places inside a character, as [x, y, x, y ...] around the middle of the picture.
     *  @param {string} char  @returns {Float32Array} */
    function pointsOf(char) {
      const known = shapes.get(char);
      if (known) return known;
      const { width, height, spanX, spanY } = PICTURE;
      paint(placeChars(char));
      const { data } = context.getImageData(0, 0, width, height);
      /** @type {number[][]} */
      const inside = [];
      for (let y = 0; y < height; y += 2) {
        for (let x = 0; x < width; x += 2) if (data[(y * width + x) * 4] > 128) inside.push([x, y]);
      }
      const random = seeded(99);
      const points = new Float32Array(POINTS_PER_CHAR * 2);
      for (let i = 0; i < POINTS_PER_CHAR; i++) {
        const [x, y] = inside[Math.floor(random() * inside.length)] || [width / 2, height / 2];
        points[i * 2] = ((x + random() * 2) / width - 0.5) * spanX;
        points[i * 2 + 1] = (0.5 - (y + random() * 2) / height) * spanY;
      }
      shapes.set(char, points);
      return points;
    }

    if (window.FontFace) {
      new FontFace('Wave Digits', 'url(' + FONT_FILE + ')', { weight: '600' }).load().then((font) => {
        document.fonts.add(font);
        shapes.clear();
        onFont();
      }).catch(() => {}); // the next font of the list is fine too
    }
    return { canvas, paint, pointsOf };
  }

  /* ---------- WebGL ---------- */
  /** @param {WebGL2RenderingContext} gl */
  function createRenderer(gl) {
    // throws when the driver rejects a shader
    const points = JarvisGl.linkProgram(gl, POINT_VERTEX, POINT_FRAGMENT, POINT_UNIFORMS);
    const number = JarvisGl.linkProgram(gl, QUAD_VERTEX, NUMBER_FRAGMENT, ['uT', 'T', 'uAspect', 'uDig', 'uHalo', 'uAct', 'uHi']);
    const finish = JarvisGl.linkProgram(gl, QUAD_VERTEX, FINISH_FRAGMENT, ['uP', 'T', 'uSmear', 'uFlash', 'uAspect', 'uRes', 'uHi']);

    /** @param {number} slot  @param {number} size  @param {Float32Array<ArrayBuffer>} data  @param {number} [usage] */
    function attribute(slot, size, data, usage = gl.STATIC_DRAW) {
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, usage);
      gl.enableVertexAttribArray(slot);
      gl.vertexAttribPointer(slot, size, gl.FLOAT, false, 0, 0);
      return buffer;
    }
    function vertexArray() {
      const array = gl.createVertexArray();
      gl.bindVertexArray(array);
      return array;
    }
    const waveData = wavePoints();
    const waveArray = vertexArray();
    attribute(0, 4, waveData);
    const quadArray = vertexArray();
    attribute(0, 2, new Float32Array([-1, -1, 3, -1, -1, 3]));
    const numberCount = POINTS_PER_CHAR * MAX_CHARS;
    const random = seeded(77);
    const numberArray = vertexArray();
    attribute(0, 4, Float32Array.from({ length: numberCount * 4 }, (_, i) => [8, 0, 0, random()][i % 4]));
    const numberBuffer = attribute(1, 4, new Float32Array(numberCount * 4), gl.DYNAMIC_DRAW);

    function mipmapTexture() {
      const texture = JarvisGl.createTexture(gl, { width: 1, height: 1, format: gl.RGBA, wrap: gl.CLAMP_TO_EDGE });
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      return texture;
    }
    const numberTexture = mipmapTexture();
    const sceneTexture = mipmapTexture();
    const framebuffer = gl.createFramebuffer();
    let width = 0;
    let height = 0;

    /** @param {number} newWidth  @param {number} newHeight */
    function resize(newWidth, newHeight) {
      if (newWidth === width && newHeight === height) return;
      width = gl.canvas.width = newWidth;
      height = gl.canvas.height = newHeight;
      gl.bindTexture(gl.TEXTURE_2D, sceneTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sceneTexture, 0);
    }

    /** @param {HTMLCanvasElement} picture  @param {Float32Array<ArrayBuffer>} places */
    function setNumber(picture, places) {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.bindTexture(gl.TEXTURE_2D, numberTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.bindBuffer(gl.ARRAY_BUFFER, numberBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, places, gl.DYNAMIC_DRAW);
    }

    /** @param {{program: WebGLProgram, uniforms: Record<string, WebGLUniformLocation>}} program
     *  @param {Record<string, number | number[]>} values */
    function use({ program, uniforms }, values) {
      gl.useProgram(program);
      for (const [name, value] of Object.entries(values)) {
        if (typeof value === 'number') gl.uniform1f(uniforms[name], value);
        else if (value.length === 2) gl.uniform2fv(uniforms[name], value);
        else gl.uniform3fv(uniforms[name], value);
      }
    }

    /** @param {WaveStage} stage  @param {{seconds: number, activity: number, color: number[], light: number[], morph: number}} look */
    function draw(stage, { seconds, activity, color, light, morph }) {
      const uAspect = height / width;
      const pointValues = {
        T: seconds, uAct: activity, uAspect, uPx: width / 620, uMorph: morph, uDig: stage.digits, uLo: color, uHi: light,
        uLine: stage.line, uBranch: stage.branch, uHull: stage.hull, uSpike: stage.spikes, uDense: stage.dense,
        uCol: stage.collapse, uGL: stage.grainL, uGR: stage.grainR,
      };
      gl.activeTexture(gl.TEXTURE0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      use(points, pointValues);
      gl.bindVertexArray(waveArray);
      gl.vertexAttrib4f(1, 0, 0, 0, 0);
      gl.drawArrays(gl.POINTS, 0, waveData.length / 4);

      gl.bindVertexArray(quadArray);
      gl.bindTexture(gl.TEXTURE_2D, numberTexture);
      use(number, { T: seconds, uAspect, uDig: stage.digits, uAct: activity, uHi: NUMBER_COLOR, uHalo: 1 });
      gl.blendFunc(gl.ZERO, gl.SRC_COLOR);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      use(number, { uHalo: 0 });
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.blendEquation(gl.MAX);      // overlapping points must not add up to yellow
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      use(points, { uLo: NUMBER_COLOR, uHi: NUMBER_COLOR });
      gl.bindVertexArray(numberArray);
      gl.drawArrays(gl.POINTS, 0, numberCount);
      gl.blendEquation(gl.FUNC_ADD);

      gl.disable(gl.BLEND);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, sceneTexture);
      gl.generateMipmap(gl.TEXTURE_2D);
      use(finish, { T: seconds, uSmear: stage.smear, uFlash: stage.flash, uAspect, uRes: [width, height], uHi: light });
      gl.bindVertexArray(quadArray);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    return { resize, setNumber, draw };
  }

  /** @param {HTMLCanvasElement} canvas  @returns {?RunningWave} */
  function JarvisWave(canvas) {
    const gl = /** @type {?WebGL2RenderingContext} */ (
      canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: true }));
    if (!gl) return null;
    /** @type {ReturnType<typeof createRenderer>} */
    let renderer;
    try {
      renderer = createRenderer(gl);
    } catch (error) {
      console.warn('NEURAL CORE wave:', error);
      return null;
    }
    const places = new Float32Array(POINTS_PER_CHAR * MAX_CHARS * 4);   // from x, y and to x, y of every point
    let shown = '';
    let isFirst = true;
    let morphStart = 0;
    let loopSecond = 5;
    let lastTime = 0;
    const picture = createNumberPicture(() => { shown = ''; });

    /** @param {string} text  @param {number} t */
    function showText(text, t) {
      if (text === shown) return;
      const { width, spanX } = PICTURE;
      const chars = placeChars(text);
      // the slots count from the right, so the percent sign keeps its points; a missing digit hides in its neighbour
      for (let slot = 0; slot < MAX_CHARS; slot++) {
        const { char, x } = chars[Math.max(0, chars.length - 1 - slot)];
        const points = picture.pointsOf(char);
        const offset = (x / width - 0.5) * spanX;
        for (let i = 0; i < POINTS_PER_CHAR; i++) {
          const at = (slot * POINTS_PER_CHAR + i) * 4;
          const toX = points[i * 2] + offset;
          const toY = points[i * 2 + 1];
          places[at] = isFirst ? toX : places[at + 2];
          places[at + 1] = isFirst ? toY : places[at + 3];
          places[at + 2] = toX;
          places[at + 3] = toY;
        }
      }
      picture.paint(chars);
      renderer.setNumber(picture.canvas, places);
      shown = text;
      isFirst = false;
      morphStart = t;
    }

    return {
      canvas,
      stage: () => stageAt(loopSecond),
      restart: () => { loopSecond = LINE_SECONDS; },
      draw({ t, width, height, activity, color, text }) {
        loopSecond = (loopSecond + Math.max(0, Math.min(200, t - lastTime)) / 1000) % LOOP_SECONDS;
        lastTime = t;
        renderer.resize(width, height);
        showText(text, t);
        renderer.draw(stageAt(loopSecond), {
          seconds: (t / 1000) % 3600,
          activity,
          color,
          light: color.map((part) => part + (1 - part) * 0.72),
          morph: Math.min(1, (t - morphStart) / 1000 / MORPH_SECONDS),
        });
      },
    };
  }

  window.JarvisWave = JarvisWave;
})();
