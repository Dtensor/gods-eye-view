// streetDrive.js — a ground-level camera drive along the photoreal 3D tiles.
//
// The inverse of GEV's drone-down cockpit: instead of riding an aircraft down,
// this rides the camera FORWARD at ~2.5 m above the ground from one point to
// another, heading in the direction of travel with a slight downward tilt — a
// street-view "drive" over Google Photorealistic 3D Tiles. Self-contained; it
// samples the tile surface height so the camera hugs the street, and cleans up
// its own per-frame listener when the drive ends or is interrupted.

import * as Cesium from 'cesium';

const EYE_ABOVE_GROUND_M = 2.5;   // driver's-eye height over the tile surface
const PITCH_DEG = -6;             // look slightly down at the road ahead

// Great-circle initial bearing from A to B, degrees clockwise from north.
// Exported for unit testing (the one bit of real math here).
export function bearingDeg(lat0, lon0, lat1, lon1) {
  const toRad = Math.PI / 180;
  const φ1 = lat0 * toRad;
  const φ2 = lat1 * toRad;
  const Δλ = (lon1 - lon0) * toRad;
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

function clearDrive(viewer) {
  if (viewer.__streetDriveTick) {
    viewer.__streetDriveTick();   // returns the remover
    viewer.__streetDriveTick = null;
  }
}

export function stopStreetDrive(viewer) {
  clearDrive(viewer);
}

// Drive from [lat,lon] `from` to [lat,lon] `to` over `seconds`. Returns a promise
// that resolves when the drive completes (or is superseded). `nowFn` is injected
// only for tests; runtime uses performance.now.
export async function startStreetDrive(viewer, from, to, seconds = 20, nowFn = null) {
  clearDrive(viewer);
  const [lat0, lon0] = from;
  const [lat1, lon1] = to;
  const now = nowFn || (() => performance.now());
  const heading = Cesium.Math.toRadians(bearingDeg(lat0, lon0, lat1, lon1));
  const pitch = Cesium.Math.toRadians(PITCH_DEG);

  // Drop to the start at street level first, so tiles at ground load before the
  // ride begins (sampleHeight returns nothing over un-streamed tiles).
  await viewer.camera.flyTo({
    destination: Cesium.Cartesian3.fromDegrees(lon0, lat0, 80),
    orientation: { heading, pitch: Cesium.Math.toRadians(-25), roll: 0 },
    duration: 2,
  });

  const t0 = now();
  const durMs = Math.max(1, seconds) * 1000;

  return new Promise((resolve) => {
    const remove = viewer.scene.preUpdate.addEventListener(() => {
      const t = Math.min(1, Math.max(0, (now() - t0) / durMs));
      const lat = lerp(lat0, lat1, t);
      const lon = lerp(lon0, lon1, t);
      const carto = Cesium.Cartographic.fromDegrees(lon, lat);
      let ground = 0;
      try {
        const h = viewer.scene.sampleHeight ? viewer.scene.sampleHeight(carto) : null;
        if (typeof h === 'number' && isFinite(h)) ground = h;
      } catch { /* tiles not ready here — hug the ellipsoid this frame */ }
      viewer.camera.setView({
        destination: Cesium.Cartesian3.fromDegrees(lon, lat, ground + EYE_ABOVE_GROUND_M),
        orientation: { heading, pitch, roll: 0 },
      });
      if (t >= 1) {
        remove();
        viewer.__streetDriveTick = null;
        resolve({ ok: true, arrived: true });
      }
    });
    // store a canceller that removes the listener and resolves
    viewer.__streetDriveTick = () => { remove(); resolve({ ok: true, arrived: false }); return remove; };
  });
}
