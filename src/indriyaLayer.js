// indriyaLayer.js — overlay the LOCAL indriya sensorium onto the GEV globe.
//
// The bridge that makes gods-eye-view show *our* instruments: indriya (a sibling
// local app on :8940) exposes /api/instruments as GeoJSON — quakes at their true
// epicenters, single-value instruments (weather, air, space weather, tides…)
// ringed around the queried point, each tagged with a freshness state. This
// module adds one opt-in toggle button and, when on, fetches that GeoJSON for the
// current view centre and drops coloured, labelled points on the Earth.
//
// Deliberately self-contained: it does NOT touch GEV's DataLayerManager, so it
// cannot break the built-in layers. Fails soft — if indriya is not running the
// button just reads "indriya offline".

import * as Cesium from 'cesium';

const INDRIYA_URL = 'http://localhost:8940/api/instruments';
// instrument state -> colour (matches indriya's own live/empty/degraded palette)
const STATE_COLOR = { live: '#22c55e', empty: '#9ca3af', 'n/a': '#818cf8', degraded: '#ef4444' };
const FRESH_COLOR = { LIVE: '#22c55e', PARTIAL: '#9ca3af', DEGRADED: '#ef4444' };

export function mountIndriyaLayer(viewer) {
  const btn = document.createElement('button');
  btn.textContent = '◐ INDRIYA';
  btn.title = 'Overlay the local indriya sensorium (weather, quakes, air, space…)';
  Object.assign(btn.style, {
    position: 'fixed', right: '14px', bottom: '120px', zIndex: '9999',
    font: '11px ui-monospace, SFMono-Regular, monospace', letterSpacing: '.08em',
    padding: '8px 12px', background: 'rgba(10,14,20,.82)', color: '#8fd0ff',
    border: '1px solid #2b3a4a', borderRadius: '8px', cursor: 'pointer',
  });
  document.body.appendChild(btn);

  let ds = null;   // active GeoJsonDataSource, or null when hidden
  let busy = false;

  function viewCenter() {
    // Camera position lon/lat — always valid, and close enough to the framed
    // region for GEV's near-nadir framing. (A screen-centre pick would be more
    // exact but can miss when the ray clears the globe at a shallow angle.)
    const carto = viewer.camera.positionCartographic;
    return [Cesium.Math.toDegrees(carto.latitude), Cesium.Math.toDegrees(carto.longitude)];
  }

  function styleEntity(ent) {
    const prop = (k) => ent.properties?.[k]?.getValue?.();
    const state = prop('state') || 'live';
    const col = Cesium.Color.fromCssColorString(STATE_COLOR[state] || '#8fd0ff');
    const summary = prop('summary');
    ent.point = new Cesium.PointGraphics({
      pixelSize: summary ? 9 : 12, color: col,
      outlineColor: Cesium.Color.BLACK, outlineWidth: 1,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    });
    const label = prop('label') || '';
    const title = prop('title') || '';
    ent.label = new Cesium.LabelGraphics({
      text: title ? `${label} · ${title}` : label,
      font: '11px ui-monospace, monospace', fillColor: col,
      showBackground: true,
      backgroundColor: Cesium.Color.fromCssColorString('rgba(6,10,16,.78)'),
      pixelOffset: new Cesium.Cartesian2(10, 0),
      horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
      scaleByDistance: new Cesium.NearFarScalar(1.0e4, 1.0, 6.0e6, 0.35),
    });
  }

  async function show() {
    if (busy) return;
    busy = true;
    btn.textContent = '◐ …';
    try {
      const [lat, lon] = viewCenter();
      const r = await fetch(`${INDRIYA_URL}?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const gj = await r.json();
      ds = await Cesium.GeoJsonDataSource.load(gj, { clampToGround: false });
      ds.entities.values.forEach(styleEntity);
      await viewer.dataSources.add(ds);
      const fresh = gj.properties?.freshness || '';
      btn.textContent = `● INDRIYA${fresh ? ' ' + fresh : ''}`;
      btn.style.color = FRESH_COLOR[fresh] || '#8fd0ff';
    } catch (e) {
      btn.textContent = '○ indriya offline';
      btn.style.color = '#ef4444';
      console.warn('[indriya] overlay unavailable (is `indriya serve` up on :8940?):', e);
      ds = null;
    } finally {
      busy = false;
    }
  }

  function hide() {
    if (ds) {
      viewer.dataSources.remove(ds, true);
      ds = null;
    }
    btn.textContent = '◐ INDRIYA';
    btn.style.color = '#8fd0ff';
  }

  btn.addEventListener('click', () => { ds ? hide() : show(); });
  return btn;
}
