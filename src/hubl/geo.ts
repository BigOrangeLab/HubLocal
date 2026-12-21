// SPDX-License-Identifier: GPL-3.0-or-later
//
// geo_distance outside HubDB queries, as a HubSpot portal renders it (the
// geo_distance_* cases in oracle/hubspot-cases.json):
//   location|geo_distance(lat, lon, unit)   distance from a HubDB LOCATION value
//   geo_distance(location, lat, lon, unit)  0.0 or nothing on HubSpot (see below)
// HubDB queries have their own geo_distance filter; see src/providers/hubdb-query.ts.

import type { Environment, RenderContext } from '../core/environment.ts';
import { ExpressionAbort } from '../core/errors.ts';
import { dbl, isNum, isUndefined, toStr } from '../core/runtime.ts';
import { hubdbLocations } from './hubdb.ts';

/** Meters to each unit HubSpot accepts. No unit means meters. */
const UNITS: Record<string, number> = { M: 1, KM: 0.001, MI: 0.000621371, FT: 3.28084 };

/**
 * A latitude past a pole folds back over it, and the longitude moves to the
 * other side: (91, 0) is (89, 180), as on HubSpot (geo_distance_filter_lat_91).
 * Longitudes end up in (-180, 180].
 */
function normalize(lat: number, lon: number): [number, number] {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [lat, lon];
  let flip = false;
  lat = ((lat % 360) + 540) % 360 - 180; // (-180, 180]
  if (lat === -180) lat = 180;
  if (lat > 90) { lat = 180 - lat; flip = true; } else if (lat < -90) { lat = -180 - lat; flip = true; }
  if (flip) lon += 180;
  lon = ((lon % 360) + 540) % 360 - 180;
  if (lon === -180) lon = 180;
  return [lat, lon];
}

/**
 * Distance in meters on the WGS84 ellipsoid (Vincenty's inverse formula).
 * HubSpot's results match this with every coordinate rounded to a 32-bit
 * float, to within a few micrometers.
 */
export function vincentyMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  [lat1, lon1, lat2, lon2] = [lat1, lon1, lat2, lon2].map(Math.fround);
  [lat1, lon1] = normalize(lat1, lon1);
  [lat2, lon2] = normalize(lat2, lon2);
  if (lat1 === lat2 && lon1 === lon2) return 0;
  const a = 6378137;
  const f = 1 / 298.257223563;
  const b = (1 - f) * a;
  const rad = (d: number) => (d * Math.PI) / 180;
  const L = rad(lon2 - lon1);
  const U1 = Math.atan((1 - f) * Math.tan(rad(lat1)));
  const U2 = Math.atan((1 - f) * Math.tan(rad(lat2)));
  const [sinU1, cosU1, sinU2, cosU2] = [Math.sin(U1), Math.cos(U1), Math.sin(U2), Math.cos(U2)];
  let lambda = L;
  let sinSigma = 0, cosSigma = 0, sigma = 0, cos2Alpha = 0, cos2SigmaM = 0;
  for (let i = 0; i < 200; i++) {
    const sinL = Math.sin(lambda), cosL = Math.cos(lambda);
    sinSigma = Math.hypot(cosU2 * sinL, cosU1 * sinU2 - sinU1 * cosU2 * cosL);
    if (sinSigma === 0) return 0;
    cosSigma = sinU1 * sinU2 + cosU1 * cosU2 * cosL;
    sigma = Math.atan2(sinSigma, cosSigma);
    const sinAlpha = (cosU1 * cosU2 * sinL) / sinSigma;
    cos2Alpha = 1 - sinAlpha * sinAlpha;
    cos2SigmaM = cos2Alpha ? cosSigma - (2 * sinU1 * sinU2) / cos2Alpha : 0;
    const C = (f / 16) * cos2Alpha * (4 + f * (4 - 3 * cos2Alpha));
    const prev = lambda;
    lambda = L + (1 - C) * f * sinAlpha * (sigma + C * sinSigma * (cos2SigmaM + C * cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM)));
    if (Math.abs(lambda - prev) <= 1e-12) break;
  }
  const u2 = (cos2Alpha * (a * a - b * b)) / (b * b);
  const A = 1 + (u2 / 16384) * (4096 + u2 * (-768 + u2 * (320 - 175 * u2)));
  const B = (u2 / 1024) * (256 + u2 * (-128 + u2 * (74 - 47 * u2)));
  const dSigma = B * sinSigma * (cos2SigmaM + (B / 4) * (cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM) - (B / 6) * cos2SigmaM * (-3 + 4 * sinSigma * sinSigma) * (-3 + 4 * cos2SigmaM * cos2SigmaM)));
  return b * A * (sigma - dSigma);
}

const isLocation = (v: unknown): v is { lat: number; lon: number } => typeof v === 'object' && v !== null && hubdbLocations.has(v);
/** A coordinate: a number or plain decimal text; NaN for anything else (HubSpot rejects none, "", " 40 " and "0x10"). */
function coordinate(v: unknown): number {
  if (isNum(v)) return Number(toStr(v));
  const s = typeof v === 'string' || (typeof v === 'object' && v !== null) ? toStr(v) : '';
  return /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(s) ? Number(s) : NaN;
}
const given = (v: unknown) => v !== null && v !== undefined && !isUndefined(v);

export function registerGeo(env: Environment): void {
  // HubSpot measures only HubDB location values; anything else comes back
  // unchanged, and none gives nothing.
  env.addFilter('geo_distance', (v, args, _kw, ctx) => {
    if (!given(v)) return undefined;
    if (!isLocation(v)) {
      ctx.warn('geo_distance: the value isn\'t a HubDB location (a LOCATION column\'s value), so HubSpot returns it unchanged');
      return v;
    }
    const [lat, lon, unit] = args;
    const name = given(unit) ? toStr(unit).toUpperCase() : 'M';
    const factor = UNITS[name];
    const la = coordinate(lat), lo = coordinate(lon);
    if (factor === undefined || !Number.isFinite(la) || !Number.isFinite(lo)) {
      ctx.warn(factor === undefined
        ? `geo_distance: unknown unit "${toStr(unit)}"; HubSpot renders nothing. Use M (the default), KM, MI or FT`
        : 'geo_distance: the latitude and longitude must be numbers; HubSpot renders nothing');
      return undefined;
    }
    return dbl(vincentyMeters(v.lat, v.lon, la, lo) * factor);
  });

  // As a function, geo_distance doesn't measure anything on HubSpot. With a
  // location and at least four arguments it gives 0.0 (whatever the other
  // values are), except that a latitude of the number 0 renders nothing, as
  // does anything else (geo_distance_function_*).
  env.addGlobal('geo_distance', function (this: RenderContext, ...args: unknown[]) {
    const [loc, lat] = args;
    if (args.length >= 4 && isLocation(loc) && !(isNum(lat) && Number(toStr(lat)) === 0)) {
      this.warn('geo_distance() as a function gives 0.0 on HubSpot; to measure a distance, use the filter: location|geo_distance(lat, lon, "MI")');
      return dbl(0);
    }
    throw new ExpressionAbort('geo_distance() as a function renders nothing on HubSpot here (it needs a HubDB location and four arguments, and a latitude other than 0); to measure a distance, use the filter: location|geo_distance(lat, lon, "MI")');
  });
}
