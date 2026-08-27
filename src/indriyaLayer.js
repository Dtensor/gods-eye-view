// indriyaLayer.js — overlay LOCAL sibling apps' data onto the GEV globe.
//
// Two opt-in toggles, one shared factory:
//   • INDRIYA — the 12-instrument sensorium (:8940/api/instruments): quakes at
//     true epicenters + single-value instruments ringed around the view, each
//     coloured by its live/empty/degraded state, button shows the freshness verdict.
//   • NETRA — upcoming imaging-satellite OVERPASSES (:8914/api/overpasses): the
//     satellites that will image this point in the next 24h, ringed and labelled
//     "<sat> · in Xh", button shows the pass count.
//
// Both are self-contained: they never touch GEV's DataLayerManager, so they
// cannot break the built-in layers, and each fails soft to "<app> offline".

import * as Cesium from 'cesium';
import { startStreetDrive } from './streetDrive.js';

const STATE_COLOR = { live: '#22c55e', empty: '#9ca3af', 'n/a': '#818cf8', degraded: '#ef4444' };
const FRESH_COLOR = { LIVE: '#22c55e', PARTIAL: '#9ca3af', DEGRADED: '#ef4444' };
// entity categories -> colour (offices amber, sites orange, incidents red, else cyan)
const CAT_COLOR = {
  hq: '#f59e0b', office: '#f59e0b', factory: '#fb923c', warehouse: '#fb923c',
  plant: '#fb923c', event: '#ef4444', incident: '#ef4444', mention: '#22d3ee',
};

function esc(s) {
  return String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
}

function viewCenter(viewer) {
  const carto = viewer.camera.positionCartographic;
  return [Cesium.Math.toDegrees(carto.latitude), Cesium.Math.toDegrees(carto.longitude)];
}

function baseButton(label, bottom, tint) {
  const btn = document.createElement('button');
  btn.textContent = `◐ ${label}`;
  Object.assign(btn.style, {
    position: 'fixed', right: '14px', bottom, zIndex: '9999',
    font: '11px ui-monospace, SFMono-Regular, monospace', letterSpacing: '.08em',
    padding: '8px 12px', background: 'rgba(10,14,20,.82)', color: tint,
    border: '1px solid #2b3a4a', borderRadius: '8px', cursor: 'pointer',
  });
  document.body.appendChild(btn);
  return btn;
}

// One toggle: fetch a GeoJSON feed for the current view, style + add it, or remove.
// cfg: { label, bottom, tint, url(lat,lon), style(entity), status(geojson) }
function makeToggle(viewer, cfg) {
  const btn = baseButton(cfg.label, cfg.bottom, cfg.tint);
  let ds = null;
  let busy = false;

  async function show() {
    if (busy) return;
    busy = true;
    btn.textContent = '◐ …';
    try {
      const [lat, lon] = viewCenter(viewer);
      const r = await fetch(cfg.url(lat, lon));
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const gj = await r.json();
      ds = await Cesium.GeoJsonDataSource.load(gj, { clampToGround: false });
      ds.entities.values.forEach((ent) => cfg.style(ent));
      await viewer.dataSources.add(ds);
      const [text, color] = cfg.status(gj);
      btn.textContent = `● ${text}`;
      btn.style.color = color;
    } catch (e) {
      btn.textContent = `○ ${cfg.label.toLowerCase()} offline`;
      btn.style.color = '#ef4444';
      console.warn(`[${cfg.label}] overlay unavailable:`, e);
      ds = null;
    } finally {
      busy = false;
    }
  }

  function hide() {
    if (ds) { viewer.dataSources.remove(ds, true); ds = null; }
    btn.textContent = `◐ ${cfg.label}`;
    btn.style.color = cfg.tint;
  }

  btn.addEventListener('click', () => { ds ? hide() : show(); });
  return btn;
}

function labelGraphics(text, color) {
  return new Cesium.LabelGraphics({
    text, font: '11px ui-monospace, monospace', fillColor: color,
    showBackground: true,
    backgroundColor: Cesium.Color.fromCssColorString('rgba(6,10,16,.78)'),
    pixelOffset: new Cesium.Cartesian2(10, 0),
    horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
    disableDepthTestDistance: Number.POSITIVE_INFINITY,
    scaleByDistance: new Cesium.NearFarScalar(1.0e4, 1.0, 6.0e6, 0.35),
  });
}

// Shared entity data source, so the search box and the voice tool plot into the
// same layer (a new search replaces the old points, never stacks them).
let entityDS = null;

// Plot an entity GeoJSON (from /api/entities or /api/skill) onto the globe:
// category-coloured points, name labels, fly to fit. Returns the collection's
// properties ({n_located, n_extracted, n_unresolved}). Exported so the voice
// tool (gevActions.js) reuses the exact same plotting as the search box.
export async function plotEntityGeoJSON(viewer, gj, { flyTo = true } = {}) {
  if (entityDS) { viewer.dataSources.remove(entityDS, true); entityDS = null; }
  entityDS = await Cesium.GeoJsonDataSource.load(gj, { clampToGround: false });
  entityDS.entities.values.forEach((ent) => {
    const get = (k) => ent.properties?.[k]?.getValue?.();
    // A route LineString (kind=route) gets a cyan polyline, no point/label.
    if (ent.polyline) {
      ent.polyline.material = Cesium.Color.fromCssColorString('#22d3ee').withAlpha(0.85);
      ent.polyline.width = 3;
      ent.polyline.clampToGround = false;
      return;
    }
    const cat = (get('category') || 'mention').toLowerCase();
    const col = Cesium.Color.fromCssColorString(CAT_COLOR[cat] || '#ffffff');
    // Tier-2: a real photo (image_url) renders as a billboard; otherwise a
    // coloured point. The resolver degrades — no photo just means the dot + emoji.
    const img = get('image_url');
    if (img) {
      ent.billboard = new Cesium.BillboardGraphics({
        image: img, width: 46, height: 46,
        verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
    } else {
      ent.point = new Cesium.PointGraphics({
        pixelSize: 13, color: col, outlineColor: Cesium.Color.BLACK, outlineWidth: 2,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
    }
    // journey stops carry an order number + a type emoji ("1. 🛕 Ayodhya").
    const icon = get('icon');
    const order = get('order');
    const prefix = (order != null ? `${order}. ` : '') + (icon ? `${icon} ` : '');
    ent.label = labelGraphics(prefix + (get('name') || ''), col);
  });
  await viewer.dataSources.add(entityDS);
  const p = gj.properties || {};
  if (flyTo && p.n_located) viewer.flyTo(entityDS, { duration: 2 });
  return p;
}

// ENTITIES search — type/paste text (or a skill's output), plot the places it
// names as clickable points with notes. The visible half of entity-search-on-a-globe.
function mountEntitySearch(viewer) {
  const box = document.createElement('input');
  box.type = 'text';
  box.placeholder = '"journey <route>" / "news <event>" / "drive A to B" — Enter';
  Object.assign(box.style, {
    position: 'fixed', right: '14px', bottom: '196px', zIndex: '9999', width: '250px',
    font: '11px ui-monospace, monospace', padding: '8px 10px',
    background: 'rgba(10,14,20,.9)', color: '#e5e7eb', border: '1px solid #2b3a4a',
    borderRadius: '8px', outline: 'none',
  });
  document.body.appendChild(box);

  const pop = document.createElement('div');
  Object.assign(pop.style, {
    position: 'fixed', zIndex: '10000', maxWidth: '260px', display: 'none',
    font: '12px ui-monospace, monospace', padding: '8px 10px', lineHeight: '1.4',
    background: 'rgba(6,10,16,.96)', color: '#e5e7eb', border: '1px solid #2b3a4a',
    borderRadius: '8px', pointerEvents: 'none',
  });
  document.body.appendChild(pop);

  // Whitelisted skills the box can RUN (first word routes here); anything else
  // is treated as raw text to geocode directly.
  const SKILLS = ['freeintel', 'ra', 'chetna', 'pragya'];

  async function driveAB(a, b) {
    box.value = `… routing ${a} → ${b} …`;
    box.style.borderColor = '#f59e0b';
    try {
      const r = await fetch('http://localhost:8940/api/geocode', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ places: [a, b] }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const gj = await r.json();
      const feats = gj.features || [];
      if (feats.length < 2) {
        box.value = 'need two findable places to drive';
        box.style.borderColor = '#ef4444';
        return;
      }
      const [lon0, lat0] = feats[0].geometry.coordinates;
      const [lon1, lat1] = feats[1].geometry.coordinates;
      box.value = `driving ${String(feats[0].properties.name).split(',')[0]} → ${String(feats[1].properties.name).split(',')[0]}`;
      box.style.borderColor = '#22d3ee';
      await startStreetDrive(viewer, [lat0, lon0], [lat1, lon1], 25);
    } catch (e) {
      box.value = 'drive offline';
      box.style.borderColor = '#ef4444';
      console.warn('[drive]', e);
    }
  }

  async function newsPlot(query) {
    box.value = `… searching news for ${query.slice(0, 22)} …`;
    box.style.borderColor = '#f59e0b';
    try {
      const r = await fetch('http://localhost:8940/api/websearch', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const res = await r.json();
      if (!res.ok) { box.value = `news: ${res.error}`.slice(0, 40); box.style.borderColor = '#ef4444'; return; }
      const p = await plotEntityGeoJSON(viewer, res.entities);
      box.value = `${p.n_located} places · ${res.sources.length} sources (${res.provider})`;
      box.style.borderColor = p.n_located ? '#22c55e' : '#ef4444';
    } catch (e) {
      box.value = 'news search offline';
      box.style.borderColor = '#ef4444';
      console.warn('[news]', e);
    }
  }

  async function journeyPlot(route, art, model) {
    box.value = `… charting ${route.slice(0, 16)}${model ? ' (' + model + ')' : ''}${art ? ' art' : ''} …`;
    box.style.borderColor = '#f59e0b';
    try {
      const r = await fetch('http://localhost:8940/api/journey', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ route, art: !!art, model: model || 'auto' }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const res = await r.json();
      if (!res.ok) { box.value = 'no stops charted'; box.style.borderColor = '#ef4444'; return; }
      const p = await plotEntityGeoJSON(viewer, res.entities);
      box.value = `${p.n_located} of ${res.stops} stops charted`;
      box.style.borderColor = p.n_located ? '#22c55e' : '#ef4444';
    } catch (e) {
      box.value = 'journey offline';
      box.style.borderColor = '#ef4444';
      console.warn('[journey]', e);
    }
  }

  async function plot(input) {
    // "journey <route>" (photos) or "journey art <route>" (generated art), with
    // an optional brain: "journey opus <route>", "journey art gemini <route>".
    if (/^journey\s+/i.test(input)) {
      let rest = input.replace(/^journey\s+/i, '');
      let art = false;
      let model;
      let m;
      while ((m = rest.match(/^(art|opus|gemini|auto)\s+/i))) {
        const kw = m[1].toLowerCase();
        if (kw === 'art') art = true;
        else model = kw;
        rest = rest.slice(m[0].length);
      }
      await journeyPlot(rest.trim(), art, model);
      return;
    }
    // "news <query>" -> live web/news search, plot the places named + a route line.
    const newsM = input.match(/^news\s+(.+)$/i);
    if (newsM) { await newsPlot(newsM[1].trim()); return; }
    // "drive <A> to <B>" -> a ground-level street drive between two places.
    const driveM = input.match(/^drive\s+(.+?)\s+to\s+(.+)$/i);
    if (driveM) { await driveAB(driveM[1].trim(), driveM[2].trim()); return; }
    box.value = '… searching …';
    box.style.borderColor = '#f59e0b';
    try {
      const words = input.trim().split(/\s+/);
      const skill = words[0].toLowerCase();
      const isSkill = SKILLS.includes(skill) && words.length > 1;
      let gj;
      if (isSkill) {
        box.value = `… running ${skill} …`;
        const r = await fetch('http://localhost:8940/api/skill', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ skill, query: words.slice(1).join(' ') }),
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const res = await r.json();
        if (!res.ok) { box.value = `${skill}: ${res.error}`.slice(0, 40); box.style.borderColor = '#ef4444'; return; }
        gj = res.entities;
      } else {
        const r = await fetch('http://localhost:8940/api/entities', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: input }),
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        gj = await r.json();
      }
      const p = await plotEntityGeoJSON(viewer, gj);
      box.value = `${p.n_located}/${p.n_extracted} plotted`
        + (p.n_unresolved ? ` · ${p.n_unresolved} unplaced` : '');
      box.style.borderColor = p.n_located ? '#22c55e' : '#ef4444';
    } catch (e) {
      box.value = 'entity search offline';
      box.style.borderColor = '#ef4444';
      console.warn('[entities]', e);
    }
  }

  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && box.value.trim()) plot(box.value.trim());
  });
  box.addEventListener('focus', () => { box.style.borderColor = '#2b3a4a'; });

  const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
  handler.setInputAction((click) => {
    const picked = viewer.scene.pick(click.position);
    const note = picked?.id?.properties?.note?.getValue?.();
    if (picked?.id && note !== undefined) {
      const pr = picked.id.properties;
      const name = pr?.name?.getValue?.() || '';
      const cat = pr?.category?.getValue?.() || '';
      const conf = pr?.confidence?.getValue?.() || '';
      pop.innerHTML = `<b>${esc(name)}</b><br>`
        + (cat ? `<span style="opacity:.6">${esc(cat)}</span>` : '')
        + (conf ? ` <span style="opacity:.5">· ${esc(conf)}</span>` : '')
        + (cat || conf ? '<br>' : '')
        + esc(note);
      pop.style.left = `${click.position.x + 14}px`;
      pop.style.top = `${click.position.y + 14}px`;
      pop.style.display = 'block';
    } else {
      pop.style.display = 'none';
    }
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
}

export function mountIndriyaLayer(viewer) {
  mountEntitySearch(viewer);
  // INDRIYA — the sensorium, coloured by instrument state.
  makeToggle(viewer, {
    label: 'INDRIYA', bottom: '120px', tint: '#8fd0ff',
    url: (lat, lon) => `http://localhost:8940/api/instruments?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`,
    style: (ent) => {
      const get = (k) => ent.properties?.[k]?.getValue?.();
      const state = get('state') || 'live';
      const col = Cesium.Color.fromCssColorString(STATE_COLOR[state] || '#8fd0ff');
      ent.point = new Cesium.PointGraphics({
        pixelSize: get('summary') ? 9 : 12, color: col,
        outlineColor: Cesium.Color.BLACK, outlineWidth: 1,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
      const label = get('label') || '';
      const title = get('title') || '';
      ent.label = labelGraphics(title ? `${label} · ${title}` : label, col);
    },
    status: (gj) => {
      const f = gj.properties?.freshness || '';
      return [`INDRIYA${f ? ' ' + f : ''}`, FRESH_COLOR[f] || '#8fd0ff'];
    },
  });

  // NETRA — upcoming imaging-satellite overpasses, in a distinct cyan.
  const NETRA = '#22d3ee';
  makeToggle(viewer, {
    label: 'NETRA', bottom: '158px', tint: NETRA,
    url: (lat, lon) => `http://localhost:8914/api/overpasses?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`,
    style: (ent) => {
      const get = (k) => ent.properties?.[k]?.getValue?.();
      const col = Cesium.Color.fromCssColorString(NETRA);
      ent.point = new Cesium.PointGraphics({
        pixelSize: 10, color: col,
        outlineColor: Cesium.Color.BLACK, outlineWidth: 1,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
      ent.label = labelGraphics(get('title') || get('satellite') || 'overpass', col);
    },
    status: (gj) => {
      const n = gj.properties?.n_passes ?? 0;
      const ok = gj.properties?.available;
      return ok ? [`NETRA ${n} passes/24h`, NETRA] : ['NETRA no sgp4/TLE', '#9ca3af'];
    },
  });
}
