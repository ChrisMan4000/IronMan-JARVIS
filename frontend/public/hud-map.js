/* NETWORK TRAFFIC // WORLD: a dot map of the world with this PC's connections as arcs from home. It zooms to where they go. */
/* exported drawMap, startMap */
/** @type {number[][]} */
const mapDots = []; // [lon, lat] of the land dots, every two degrees
/** @type {?boolean} */
let mapReady = null; // null = loading, false = not available
/** @typedef {(lon: number, lat: number) => [number, number]} ToCanvas  a place on earth on the canvas */
/** @type {{scale: ?number, lon: number, lat: number, lastFrame: ?number}} */
const mapView = { scale: null, lon: 0, lat: 0, lastFrame: null }; // pixels per degree and the middle; glides to the target
/** @type {{phase: number, lastFrame: ?number}} */
const mapPulse = { phase: 0, lastFrame: null }; // faster with more traffic
const MAX_ARCS = 40;
const onlyJarvis = () => window.HUDS.net_j; // the button: all traffic or only that of Jarvis
/** @type {?Rect} */
let trafficButton = null; // its place on the canvas

/* ---------- land dots from vendor/world-atlas (2.0.2, ISC), kept in the project: no download at run time ---------- */
/** @typedef {{transform: {scale: number[], translate: number[]}, arcs: number[][][], objects: Record<string, any>}} Topology */
/** TopoJSON -> list of polygons, each a list of rings of [lon, lat].
 *  @param {Topology} topology */
function topologyPolygons(topology) {
  const { scale, translate } = topology.transform;
  const arcs = topology.arcs.map((arcPoints) => {
    let x = 0;
    let y = 0;
    return arcPoints.map(([dx, dy]) => {
      x += dx;
      y += dy;
      return [x * scale[0] + translate[0], y * scale[1] + translate[1]];
    });
  });
  // a negative number means the arc ~index backwards; joined arcs share their end point
  /** @param {number[]} indices */
  const ring = (indices) =>
    indices.flatMap((index, i) => {
      const points = index < 0 ? arcs[~index].slice().reverse() : arcs[index];
      return i ? points.slice(1) : points;
    });
  /** @param {any} geometry */
  const polygonsOf = (geometry) => {
    if (geometry.type === 'GeometryCollection') return geometry.geometries.flatMap(polygonsOf);
    if (geometry.type === 'Polygon') return [geometry.arcs];
    return geometry.type === 'MultiPolygon' ? geometry.arcs : [];
  };
  return Object.values(topology.objects)
    .flatMap(polygonsOf)
    .map((rings) => rings.map(ring));
}

async function loadMap() {
  try {
    const topology = await (await fetch('vendor/world-atlas/land-110m.json')).json();
    const canvas = document.createElement('canvas');
    canvas.width = 360;
    canvas.height = 180;
    const c = canvas.getContext('2d');
    c.fillStyle = '#fff';
    for (const polygon of topologyPolygons(topology)) {
      c.beginPath();
      for (const ring of polygon) {
        ring.forEach(([lon, lat], i) => (i ? c.lineTo(lon + 180, 90 - lat) : c.moveTo(lon + 180, 90 - lat)));
        c.closePath();
      }
      c.fill('evenodd');
    }
    const pixels = c.getImageData(0, 0, 360, 180).data;
    for (let y = 1; y < 180; y += 2) {
      for (let x = 1; x < 360; x += 2) {
        const lat = 90 - y;
        const isLand = pixels[(y * 360 + x) * 4 + 3] > 128;
        if (isLand && lat < 84 && lat > -58) mapDots.push([x - 180, lat]);
      }
    }
    mapReady = true;
  } catch (error) {
    console.warn('world map not loaded:', error);
    mapReady = false;
  }
}

/** @param {MouseEvent} event */
function switchTraffic({ clientX, clientY }) {
  if (!trafficButton) return;
  const { x, y, w, h } = trafficButton;
  if (clientX < x || clientX > x + w || clientY < y || clientY > y + h) return;
  JarvisSettings.set('net_j', !onlyJarvis());
}

function startMap() {
  loadMap();
  hudCanvas.addEventListener('click', switchTraffic);
}

/* ---------- drawing ---------- */
function shownConnections() {
  const connections = hw.conns || [];
  if (!onlyJarvis()) return connections;
  return connections.filter((connection) => connection.j > 0).map((connection) => ({ ...connection, n: connection.j }));
}

/** The view that shows home and all connections; the whole world without any.
 *  @param {MapArea} area  @param {Connection[]} connections */
function targetView(area, connections) {
  const worldScale = area.w / 360;
  const points = connections.filter(({ lon, lat }) => Number.isFinite(lon) && Number.isFinite(lat)).slice(0, MAX_ARCS);
  if (!points.length) return { scale: worldScale, lon: 0, lat: 13 };
  const lons = [HOME_CFG.lon, ...points.map((point) => point.lon)];
  const lats = [HOME_CFG.lat, ...points.map((point) => point.lat)];
  const [west, east, south, north] = [Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)];
  const lonSpan = Math.max((east - west) * 1.3 + 16, 30);
  const latSpan = Math.max((north - south) * 1.3 + 16, (30 * 142) / 360);
  return {
    scale: Math.max(worldScale, Math.min(area.w / lonSpan, area.h / latSpan)),
    lon: (west + east) / 2,
    lat: (south + north) / 2,
  };
}

/** During the boot capture the view jumps to the whole world, because hud-boot.js draws the dots itself.
 *  @param {number} t  @param {{scale: number, lon: number, lat: number}} target */
function moveMapView(t, target) {
  const seconds = Math.min(100, t - (mapView.lastFrame ?? t)) / 1000;
  const jump = JarvisHud.bootHandOver.active || mapView.scale === null;
  const share = jump ? 1 : 1 - Math.exp(-seconds * 3);
  mapView.lastFrame = t;
  for (const key of ['scale', 'lon', 'lat']) mapView[key] += (target[key] - mapView[key]) * share;
}

/** @param {MapArea} area  @param {ToCanvas} toCanvas  @param {string} color */
function drawGrid(area, toCanvas, color) {
  g.strokeStyle = color;
  g.lineWidth = u;
  g.globalAlpha = 0.08;
  for (let lon = -180; lon <= 180; lon += 30) line(...toCanvas(lon, area.latTop), ...toCanvas(lon, area.latBottom));
  for (let lat = -30; lat <= 60; lat += 30) line(...toCanvas(-180, lat), ...toCanvas(180, lat));
}

/** @param {Frame} f  @param {MapArea} area  @param {ToCanvas} toCanvas */
function drawLand(f, area, toCanvas) {
  if (JarvisHud.bootHandOver.active) {
    JarvisHud.bootHandOver.mapDots = mapDots;
    return;
  }
  if (!mapReady) {
    const text = mapReady === null ? 'LOADING MAP...' : 'MAP DATA UNAVAILABLE';
    drawText(text, area.left + area.width / 2, area.top + area.h / 2, 14 * u, f.dim, 'center');
    return;
  }
  const size = Math.max(0.4 * u, mapView.scale * 1.5);
  g.fillStyle = f.color;
  g.globalAlpha = 0.5;
  for (const [lon, lat] of mapDots) {
    const [x, y] = toCanvas(lon, lat);
    const visible = x > area.x - 6 && x < area.x + area.w + 6 && y > area.top - 6 && y < area.top + area.h + 6;
    if (visible) g.fillRect(x, y, size, size);
  }
  g.globalAlpha = 1;
}

/** An arc from home with two light pulses on it and a ripple at its end.
 *  @param {Connection} connection  @param {number} index  @param {number[]} home  @param {number[]} end
 *  @param {MapArea} area */
function drawConnection(connection, index, home, end, area) {
  const { phase } = mapPulse;
  const [homeX, homeY] = home;
  const [endX, endY] = end;
  const color = connection.n >= 3 ? COLOR.orange : COLOR.frame;
  const distance = Math.hypot(endX - homeX, endY - homeY);
  const room = homeY + endY - 2 * area.top - 4 * u; // the arc must stay inside the map
  const lift = Math.max(0, Math.min(area.h * 0.6, distance * 0.5 + 12 * u, room));
  const bendX = (homeX + endX) / 2;
  const bendY = (homeY + endY) / 2 - lift;
  g.globalAlpha = 0.12;
  g.strokeStyle = color;
  g.lineWidth = u;
  line(homeX, homeY, endX, endY);
  g.globalAlpha = 0.6;
  g.lineWidth = 1.4 * u;
  g.beginPath();
  g.moveTo(homeX, homeY);
  g.quadraticCurveTo(bendX, bendY, endX, endY);
  g.stroke();
  const TRAIL = 6;
  for (let pulse = 0; pulse < 2; pulse++) {
    for (let j = 0; j < TRAIL; j++) {
      const part = ((phase * 0.6 + index * 0.17 + pulse * 0.5) % 1) - j * 0.02;
      if (part < 0) continue;
      const rest = 1 - part;
      const x = rest * rest * homeX + 2 * rest * part * bendX + part * part * endX;
      const y = rest * rest * homeY + 2 * rest * part * bendY + part * part * endY;
      g.globalAlpha = (1 - j / TRAIL) * 0.95;
      g.fillStyle = j ? color : '#ffffff';
      dot(x, y, Math.max(0.6, 2.4 - j * 0.35) * u);
    }
  }
  const ripple = (phase * 0.8 + index * 0.3) % 1;
  g.globalAlpha = (1 - ripple) * 0.9;
  g.strokeStyle = color;
  g.lineWidth = 1.5 * u;
  circle(endX, endY, (2 + ripple * 8) * u);
  g.globalAlpha = 1;
  g.fillStyle = color;
  dot(endX, endY, 2.4 * u);
}

/** @param {number} t */
function movePulse(t) {
  const seconds = Math.min(100, t - (mapPulse.lastFrame ?? t)) / 1000;
  const net = hw.net || { down_mbps: 0, up_mbps: 0 };
  mapPulse.lastFrame = t;
  mapPulse.phase += seconds * (0.25 + Math.min(2, (net.down_mbps + net.up_mbps) / 25));
}

/** @param {Frame} f  @param {number} right  @param {number} bottom */
function drawLegendCompact(f, right, bottom) {
  const x = right - 136;
  const y = bottom - 60;
  /** @param {string} label  @param {number} left  @param {number} baseline */
  const text = (label, left, baseline) => drawText(label, left, baseline, 10, f.dim);
  g.fillRect(x - 6, y - 4, 142, 62);
  g.lineWidth = 2.5;
  g.strokeStyle = COLOR.frame;
  line(x, y + 6, x + 14, y + 6);
  text('BLUE: 1-2 CONN.', x + 20, y + 10);
  g.strokeStyle = COLOR.orange;
  line(x, y + 20, x + 14, y + 20);
  text('ORANGE: 3+ CONN.', x + 20, y + 24);
  g.lineWidth = 1.5;
  circle(x + 7, y + 34, 3.5);
  text('HOME: ' + HOME_CFG.name.toUpperCase(), x + 20, y + 38);
  text('PULSE = NET SPEED', x, y + 52);
}

/** @param {Frame} f  @param {number} right  @param {number} bottom */
function drawLegendWide(f, right, bottom) {
  const x = right - 470 * u;
  const y = bottom - 30 * u;
  /** @param {string} label  @param {number} offset */
  const text = (label, offset) => drawText(label, x + offset * u, y + 11 * u, 10 * u, f.dim);
  g.fillRect(x - 6 * u, y - 4 * u, 482 * u, 24 * u);
  g.lineWidth = 2.5 * u;
  g.strokeStyle = COLOR.frame;
  line(x, y + 7 * u, x + 16 * u, y + 7 * u);
  text('BLUE: 1-2 CONN.', 22);
  g.strokeStyle = COLOR.orange;
  line(x + 120 * u, y + 7 * u, x + 136 * u, y + 7 * u);
  text('ORANGE: 3+ CONN.', 142);
  g.lineWidth = 1.5 * u;
  circle(x + 262 * u, y + 7 * u, 4 * u);
  text('HOME: ' + HOME_CFG.name.toUpperCase(), 272);
  text('PULSE = NET SPEED', 360);
}

/** The six places with the most connections.
 *  @param {Frame} f  @param {Connection[]} connections  @param {number} x  @param {number} bottom */
function drawConnectionList(f, connections, x, bottom) {
  const countries = new Set(connections.map((connection) => connection.country));
  const top = bottom - 132 * u;
  g.fillStyle = 'rgba(2,6,11,.8)';
  g.fillRect(x - 6 * u, top - 16 * u, 350 * u, 132 * u);
  drawText(connections.length + ' CONNECTIONS // ' + countries.size + ' COUNTRIES', x, top, 12 * u, f.color);
  const busiest = [...connections].sort((a, b) => b.n - a.n).slice(0, 6);
  busiest.forEach(({ city, country, org }, i) => {
    const y = top + (i + 1) * 18 * u;
    drawText((city || '?').slice(0, 16) + ', ' + (country || '').slice(0, 14), x, y, 11 * u, f.dim);
    drawText(
      String(org || '')
        .slice(0, 18)
        .toUpperCase(),
      x + 230 * u,
      y,
      10 * u,
      'rgba(180,230,255,.55)',
    );
  });
}

/** @param {Frame} f  @param {Panel} p */
function drawMap(f, p) {
  const area = JarvisHud.mapArea(p, u);
  const connections = JarvisHud.bootHandOver.active ? [] : shownConnections();
  const arcs = connections.slice(0, MAX_ARCS);
  const middleX = area.x + area.w / 2;
  const middleY = area.top + area.h / 2;
  /** @type {ToCanvas} */
  const toCanvas = (lon, lat) => [
    middleX + (lon - mapView.lon) * mapView.scale,
    middleY - (lat - mapView.lat) * mapView.scale,
  ];
  drawBox(p.x, p.y, p.w, p.h, 'NETWORK TRAFFIC // WORLD');
  moveMapView(f.t, targetView(area, connections));
  movePulse(f.t);
  const home = toCanvas(HOME_CFG.lon, HOME_CFG.lat);
  g.save();
  g.beginPath();
  g.rect(area.x - 2 * u, area.top - 2 * u, area.w + 4 * u, area.h + 4 * u);
  g.clip();
  drawGrid(area, toCanvas, f.color);
  drawLand(f, area, toCanvas);
  g.save();
  g.globalCompositeOperation = 'lighter';
  arcs.forEach((connection, i) => drawConnection(connection, i, home, toCanvas(connection.lon, connection.lat), area));
  g.restore();
  g.globalAlpha = 1;
  g.strokeStyle = COLOR.orange;
  g.lineWidth = 2 * u;
  circle(...home, 5 * u + 2 * u * Math.sin(f.t / 300));
  g.restore();
  g.fillStyle = COLOR.orange;
  dot(...home, 2.5 * u);
  drawText(HOME_CFG.name.toUpperCase(), home[0] + 9 * u, home[1] - 7 * u, 11 * u, COLOR.orange);

  const buttonWidth = 92 * u;
  const buttonX = p.x + p.w - buttonWidth - 14 * u;
  const filtered = onlyJarvis();
  const label = filtered ? 'JARVIS ONLY' : 'ALL TRAFFIC';
  trafficButton = drawButton(buttonX, p.y + 6 * u, buttonWidth, 16 * u, label, filtered);
  g.globalAlpha = 1;
  g.setLineDash([]);
  g.fillStyle = 'rgba(2,6,11,.8)';
  (f.compact ? drawLegendCompact : drawLegendWide)(f, area.left + area.width, p.y + p.h);
  drawConnectionList(f, arcs, area.left, p.y + p.h);
}
