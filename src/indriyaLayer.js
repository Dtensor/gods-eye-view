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

const STATE_COLOR = { live: '#22c55e', empty: '#9ca3af', 'n/a': '#818cf8', degraded: '#ef4444' };
const FRESH_COLOR = { LIVE: '#22c55e', PARTIAL: '#9ca3af', DEGRADED: '#ef4444' };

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

export function mountIndriyaLayer(viewer) {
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
