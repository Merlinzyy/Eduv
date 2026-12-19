import { areaKey, fold } from './ui.js';

function distance(a, b) {
  const radians = angle => angle * Math.PI / 180;
  const h = Math.sin(radians(a.lat - b.lat) / 2) ** 2 + Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(radians(a.lng - b.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
}

// Listing payloads are replaced on every successful refresh.
const searchText = new WeakMap();

function matchesWords(tutor, words) {
  if (!words.length) return true;
  let text = searchText.get(tutor);
  if (text === undefined) {
    text = fold([tutor.name, tutor.title, ...tutor.subjects, tutor.district].join(' '));
    searchText.set(tutor, text);
  }
  return words.every(word => text.includes(word));
}

export function selectTutors(listings, { area, subject, mode, query, order }) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const gps = area.kind === 'gps';
  const district = area.kind === 'ADM2' || area.kind === 'ADM2H';
  const cityKey = areaKey(area.city);
  const districtKey = district ? areaKey(area.name) : '';
  const distances = gps && order === 'recommended' ? new Map() : null;
  const list = listings.filter(tutor => {
    if (subject && !tutor.subjects.includes(subject)) return false;
    if (mode !== 'all' && tutor.mode !== mode && tutor.mode !== 'both') return false;
    if (gps) {
      const km = distance(tutor, area);
      if (!(km <= 25)) return false;
      distances?.set(tutor, km);
    } else if (area.kind !== 'country') {
      if (areaKey(tutor.city) !== cityKey) return false;
      if (district && areaKey(tutor.district) !== districtKey) return false;
      if (area.kind === 'ADM1H' && !(distance(tutor, area) <= 55)) return false;
    }
    return matchesWords(tutor, words);
  });
  const orders = {
    'price-low': (a, b) => a.rate - b.rate, 'price-high': (a, b) => b.rate - a.rate,
    rating: (a, b) => (b.rating ?? 0) - (a.rating ?? 0), students: (a, b) => b.students - a.students,
  };
  const sort = orders[order] ?? (distances ? (a, b) => distances.get(a) - distances.get(b) : null);
  return sort ? list.sort(sort) : list;
}
