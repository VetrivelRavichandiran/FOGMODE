/** Maps: Google Maps (preferred) with Nominatim/OSRM free fallback (always available without an API key). */
import type { AppContext } from '../context.js';
import { cacheFor } from './cache.js';

export interface GeoPoint { lat: number; lng: number; formattedAddress: string }

export async function geocode(ctx: AppContext, address: string): Promise<GeoPoint | null> {
  const key = ctx.config.maps.googleMapsApiKey;
  const cache = cacheFor(ctx);
  const ck = `geocode:${address}`;
  const cached = await cache.get<GeoPoint>(ck);
  if (cached) return cached;

  if (key) {
    try {
      const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(address)}&key=${key}`;
      const res = await fetch(url);
      if (res.ok) {
        const j = await res.json() as any;
        const r = j?.results?.[0];
        if (r?.geometry?.location) {
          const out: GeoPoint = { lat: r.geometry.location.lat, lng: r.geometry.location.lng, formattedAddress: r.formatted_address };
          await cache.set(ck, out, 86400);
          return out;
        }
      }
    } catch {}
  }

  // Free fallback: Nominatim (OpenStreetMap). Always available without an API key,
  // like Open-Meteo for weather. Rate limit: 1 req/sec per OSM policy.
  try {
    const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(address)}&format=json&limit=1`;
    const res = await fetch(url, { headers: { 'User-Agent': 'FOGMODE/1.0' } });
    if (res.ok) {
      const j = await res.json() as any;
      const r = Array.isArray(j) ? j[0] : null;
      if (r?.lat && r?.lon) {
        const out: GeoPoint = { lat: Number(r.lat), lng: Number(r.lon), formattedAddress: r.display_name ?? address };
        await cache.set(ck, out, 86400);
        return out;
      }
    }
  } catch {}
  return null;
}

export interface DirectionsResult { distanceText: string; durationText: string; distanceMeters: number; durationSeconds: number; polyline: string | null }

export async function directions(ctx: AppContext, origin: string, destination: string, mode: 'walking' | 'driving' | 'transit' = 'walking'): Promise<DirectionsResult | null> {
  const key = ctx.config.maps.googleMapsApiKey;
  const cache = cacheFor(ctx);
  const ck = `dir:${origin}:${destination}:${mode}`;
  const cached = await cache.get<DirectionsResult>(ck);
  if (cached) return cached;

  if (key) {
    try {
      const url = `https://maps.googleapis.com/maps/api/directions/json?origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(destination)}&mode=${mode}&key=${key}`;
      const res = await fetch(url);
      if (res.ok) {
        const j = await res.json() as any;
        const leg = j?.routes?.[0]?.legs?.[0];
        if (leg) {
          const out: DirectionsResult = {
            distanceText: leg.distance?.text ?? '',
            durationText: leg.duration?.text ?? '',
            distanceMeters: leg.distance?.value ?? 0,
            durationSeconds: leg.duration?.value ?? 0,
            polyline: j.routes[0].overview_polyline?.points ?? null,
          };
          await cache.set(ck, out, 3600);
          return out;
        }
      }
    } catch {}
  }

  // Free fallback: Nominatim + OSRM. Always available without an API key,
  // like Open-Meteo for weather. Rate limits: Nominatim 1 req/sec; OSRM public demo server best-effort, no SLA.
  try {
    const o = await geocode(ctx, origin);
    const d = await geocode(ctx, destination);
    if (!o || !d) return null;
    const profile = mode === 'driving' ? 'driving' : mode === 'transit' ? 'driving' : 'foot';
    const url = `https://router.project-osrm.org/route/v1/${profile}/${o.lng},${o.lat};${d.lng},${d.lat}?overview=full&geometries=polyline`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const j = await res.json() as any;
    const route = j?.routes?.[0];
    if (!route) return null;
    const meters = Math.round(route.distance ?? 0);
    const seconds = Math.round(route.duration ?? 0);
    const out: DirectionsResult = {
      distanceText: meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${meters} m`,
      durationText: seconds >= 3600 ? `${Math.round(seconds / 3600)} h` : `${Math.round(seconds / 60)} min`,
      distanceMeters: meters,
      durationSeconds: seconds,
      polyline: route.geometry ?? null,
    };
    await cache.set(ck, out, 3600);
    return out;
  } catch { return null; }
}