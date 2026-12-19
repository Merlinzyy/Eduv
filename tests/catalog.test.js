import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { selectTutors } from '../public/catalog.js';
import * as ui from '../public/ui.js';

const area = { kind: 'country' };
const tutor = { id: 1, lat: 0, lng: .2, city: 'TP. Đà Nẵng', district: 'Quận Hải Châu',
  name: 'Đào', title: 'Gia sư', subjects: ['Toán'], mode: 'both', rate: 100, students: 3, rating: 4 };
const near = { ...tutor, id: 2, lng: .1, rate: 200, students: 1, rating: 5, district: 'Cẩm Lệ' };
const list = [tutor, near];
const ids = (options, rows = list) => selectTutors(rows, {
  query: '', mode: 'all', order: 'recommended', area, ...options,
}).map(row => row.id);

test('Vietnamese search and combined filters', () => {
  assert.deepEqual(ids({ query: 'dao TOAN chau', mode: 'online', subject: 'Toán' }), [1]);
  assert.deepEqual(ids({ subject: 'Anh' }), []);
  assert.deepEqual(ids({ mode: 'offline' }, [{ ...near, mode: 'online' }]), []);
});
test('district and city aliases', () => {
  const district = { kind: 'ADM2H', city: 'Đà Nẵng', name: 'Hải Châu' };
  assert.deepEqual(ids({ area: district }), [1]);
  assert.deepEqual(ids({ area: { ...district, city: 'Huế' } }), []);
});
test('GPS 25 km and nearest first, one distance per row', () => {
  let reads = 0;
  const rows = [...list, { ...near, lng: .23 }, { ...near, lng: NaN }]
    .map(row => ({ ...row, get lng() { reads++; return row.lng; } }));
  const gps = { kind: 'gps', lat: 0, lng: 0 };
  assert.deepEqual(ids({ area: gps }, rows), [2, 1]);
  assert.equal(reads, rows.length);
  assert.deepEqual(ids({ area: gps, order: 'price-low' }), [1, 2]);
});
test('55 km historical area and sorting without input mutation', () => {
  assert.deepEqual(ids({ area: { kind: 'ADM1H', city: tutor.city, lat: 0, lng: 0 } },
    [tutor, { ...near, lng: .5 }]), [1]);
  for (const order of ['rating', 'price-high']) assert.deepEqual(ids({ order }), [2, 1]);
  for (const order of ['students', 'price-low']) assert.deepEqual(ids({ order }), [1, 2]);
  assert.deepEqual(ids({}), [1, 2]);
});
test('skip empty searches, reuse text, refresh on new payload', () => {
  let reads = 0;
  const row = { ...tutor, get title() { reads++; return 'Đại số'; } };
  ids({}, [row]);
  assert.equal(reads, 0);
  for (const query of ['dai', 'so']) assert.deepEqual(ids({ query }, [row]), [1]);
  assert.equal(reads, 1);
  assert.deepEqual(ids({ query: 'dai' }, [{ ...row, title: 'Hình học' }]), []);
});

function source(file) {
  return readFileSync(new URL('../public/' + file, import.meta.url), 'utf8').replace(/^import .*$/gm, '');
}
function gpsFixture() {
  const ctx = vm.createContext({
    navigator: { geolocation: { getCurrentPosition(ok, fail) { ctx.ok = ok; ctx.fail = fail; } } },
    document: { querySelectorAll: () => [] },
    sessionStorage: { setItem() { throw Error('blocked'); } },
    dialogs: { current: () => '', area() { ctx.prompted = true; } },
  });
  vm.runInContext(source('app.js').split('const chatWidget =')[0] +
    '\nrender = () => {}; toast = () => {}; locate();', ctx);
  return ctx;
}
test('late GPS success and denial respect manual choice even without session storage', () => {
  for (const success of [true, false]) {
    const ctx = gpsFixture();
    vm.runInContext('setArea(nationwide)', ctx);
    if (success) ctx.ok({ coords: { latitude: 1, longitude: 2 } });
    else ctx.fail({ code: 1 });
    assert.ok(vm.runInContext('area === nationwide && !mustChooseArea && !locating', ctx));
    assert.ok(!ctx.prompted);
  }
});
test('normal GPS success and denial still work with blocked storage', () => {
  const ctx = gpsFixture();
  ctx.ok({ coords: { latitude: 1, longitude: 2 } });
  assert.equal(vm.runInContext('area.lng', ctx), 2);
  const denied = gpsFixture();
  denied.fail({ code: 1 });
  assert.ok(denied.prompted);
});
test('popup updates on district change and skips identical renders', () => {
  const popups = [];
  const layer = { addTo() { return this; }, clearLayers() {}, bindPopup(html) { popups.push(html); } };
  const ctx = vm.createContext({ ...ui, L: { marker: () => layer, layerGroup: () => layer,
    divIcon() {}, latLngBounds() {} } });
  vm.runInContext(source('map.js').replaceAll('export function', 'function') +
    '\nbaseMap = () => ({ fitBounds() {} });', ctx);
  const map = ctx.createMap();
  map.showTutors([tutor], area);
  map.showTutors([tutor], area);
  map.showTutors([{ ...tutor, district: 'Cẩm Lệ' }], area);
  assert.equal(popups.length, 2);
  assert.match(popups[1], /Cẩm Lệ/);
});
