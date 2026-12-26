// Tests for frontend/public/hud-map.js: the world map with the connections of this PC.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openHud } from './hud-page.mjs';
import { plain } from './fake-page.mjs';

const f = { t: 0, rgb: '1,2,3', color: '#fff', dim: '#aaa', compact: true };
const panel = { x: 100, y: 500, w: 500, h: 300 };
const CONNECTIONS = [
  { lat: 48.8, lon: 2.3, n: 2, j: 1, city: 'Paris', country: 'FR', org: 'Org' },
  { lat: 40.7, lon: -74, n: 5, city: 'New York', country: 'US' },
];
function mapPage(options) {
  const page = openHud({ upTo: 'hud-map.js', ...options });
  page.run('hw').conns = CONNECTIONS;
  page.show = () => {
    page.drawn();
    page.run('drawMap')(f, panel);
    return page.drawn();
  };
  return page;
}

test('TopoJSON arcs are joined to rings, also backwards', () => {
  const topology = {
    transform: { scale: [2, 1], translate: [10, 0] },
    arcs: [[[0, 0], [1, 0], [0, 1]], [[0, 0], [1, 1]]],
    objects: { land: { type: 'GeometryCollection', geometries: [{ type: 'Polygon', arcs: [[0, -2]] }] } },
  };
  assert.deepEqual(plain(mapPage().run('topologyPolygons')(topology)), [[[[10, 0], [12, 0], [12, 1], [10, 0]]]]);
});

test('land dots leave out Antarctica', async () => {
  const page = mapPage({ land: (lon) => lon < 0 });
  await page.settle();
  const dots = plain(page.run('mapDots'));
  assert.ok(dots.length > 1000);
  assert.ok(dots.every(([lon, lat]) => lon < 0 && lat > -58 && lat < 84));
});

test('the list starts with the busiest place; the map moves to the connections', () => {
  const page = mapPage();
  const texts = page.show();
  assert.ok(texts.includes('2 CONNECTIONS // 2 COUNTRIES'));
  assert.ok(texts.indexOf('New York, US') < texts.indexOf('Paris, FR'));
  const view = plain(page.run('mapView'));
  assert.ok(Math.abs(view.lon - (-74 + 2.3) / 2) < 1e-9);
  assert.ok(view.scale > 1);
});

test('the button filters for the connections of Jarvis and saves that', () => {
  const page = mapPage();
  assert.ok(page.show().includes('ALL TRAFFIC'));
  const { x, y } = page.run('trafficButton');
  page.byId('cv').dispatch('click', { clientX: x - 5, clientY: y + 2 });
  assert.equal(page.window.HUDS.net_j, false);
  page.byId('cv').dispatch('click', { clientX: x + 5, clientY: y + 2 });
  const texts = page.show();
  assert.ok(texts.includes('JARVIS ONLY') && texts.includes('1 CONNECTIONS // 1 COUNTRIES'));
});

test('during the boot animation the dots are handed over instead of drawn', () => {
  const page = mapPage();
  page.window.JarvisHud.bootHandOver.active = true;
  page.run('drawMap')(f, panel);
  assert.equal(page.window.JarvisHud.bootHandOver.mapDots, page.run('mapDots'));
});
