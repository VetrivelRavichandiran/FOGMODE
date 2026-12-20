/** Weather provider: OpenWeather (preferred) with Open-Meteo free fallback (dev only). Open-Meteo free tier: non-commercial, no API key, fair-use rate limits (approx. 10k requests/day per IP). */
import type { AppContext } from '../context.js';
import { cacheFor } from './cache.js';

export interface WeatherNow {
  location: string;
  tempC: number | null;
  feelsLikeC: number | null;
  humidity: number | null;
  windKph: number | null;
  condition: string;
  description: string;
  icon: string;
  visibilityKm: number | null;
  observedAt: string;
  source: 'openweather' | 'open-meteo';
}

const WMO: Record<number, { condition: string; description: string; icon: string }> = {
  0: { condition: 'Clear', description: 'clear sky', icon: '01d' },
  1: { condition: 'Clear', description: 'mainly clear', icon: '01d' },
  2: { condition: 'Clouds', description: 'partly cloudy', icon: '02d' },
  3: { condition: 'Clouds', description: 'overcast', icon: '04d' },
  45: { condition: 'Fog', description: 'fog', icon: '50d' },
  48: { condition: 'Fog', description: 'depositing rime fog', icon: '50d' },
  51: { condition: 'Drizzle', description: 'light drizzle', icon: '09d' },
  53: { condition: 'Drizzle', description: 'moderate drizzle', icon: '09d' },
  55: { condition: 'Drizzle', description: 'dense drizzle', icon: '09d' },
  61: { condition: 'Rain', description: 'slight rain', icon: '10d' },
  63: { condition: 'Rain', description: 'moderate rain', icon: '10d' },
  65: { condition: 'Rain', description: 'heavy rain', icon: '10d' },
  71: { condition: 'Snow', description: 'slight snow', icon: '13d' },
  73: { condition: 'Snow', description: 'moderate snow', icon: '13d' },
  75: { condition: 'Snow', description: 'heavy snow', icon: '13d' },
  80: { condition: 'Rain', description: 'rain showers', icon: '09d' },
  81: { condition: 'Rain', description: 'moderate rain showers', icon: '09d' },
  82: { condition: 'Rain', description: 'violent rain showers', icon: '09d' },
  95: { condition: 'Thunderstorm', description: 'thunderstorm', icon: '11d' },
  96: { condition: 'Thunderstorm', description: 'thunderstorm with hail', icon: '11d' },
  99: { condition: 'Thunderstorm', description: 'thunderstorm with heavy hail', icon: '11d' },
};

async function openWeather(ctx: AppContext, params: { lat?: number; lon?: number; city?: string }): Promise<WeatherNow | null> {
  const cfg = ctx.config.weather;
  if (!cfg.openWeatherApiKey) return null;
  const q = params.lat != null && params.lon != null
    ? `lat=${params.lat}&lon=${params.lon}`
    : params.city ? `q=${encodeURIComponent(params.city)}` : '';
  if (!q) return null;
  const url = `${cfg.baseUrl}/weather?${q}&units=metric&appid=${cfg.openWeatherApiKey}`;
  let res: Response;
  try { res = await fetch(url); } catch { return null; }
  if (!res.ok) return null;
  const j = await res.json() as any;
  return {
    location: j?.name ?? params.city ?? '',
    tempC: typeof j?.main?.temp === 'number' ? j.main.temp : null,
    feelsLikeC: typeof j?.main?.feels_like === 'number' ? j.main.feels_like : null,
    humidity: typeof j?.main?.humidity === 'number' ? j.main.humidity : null,
    windKph: typeof j?.wind?.speed === 'number' ? Math.round(j.wind.speed * 3.6) : null,
    condition: j?.weather?.[0]?.main ?? 'Unknown',
    description: j?.weather?.[0]?.description ?? '',
    icon: j?.weather?.[0]?.icon ?? '',
    visibilityKm: typeof j?.visibility === 'number' ? Math.round(j.visibility / 100) / 10 : null,
    observedAt: new Date().toISOString(),
    source: 'openweather',
  };
}

async function geocodeCity(city: string): Promise<{ lat: number; lon: number; name: string } | null> {
  try {
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const j = await res.json() as any;
    const r = j?.results?.[0];
    if (!r) return null;
    return { lat: r.latitude, lon: r.longitude, name: r.name };
  } catch { return null; }
}

async function openMeteo(params: { lat?: number; lon?: number; city?: string }): Promise<WeatherNow | null> {
  let lat = params.lat;
  let lon = params.lon;
  let location = params.city ?? '';
  if (lat == null || lon == null) {
    if (!params.city) return null;
    const g = await geocodeCity(params.city);
    if (!g) return null;
    lat = g.lat; lon = g.lon; location = g.name;
  }
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m,visibility&timezone=auto`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const j = await res.json() as any;
    const c = j?.current ?? {};
    const code = typeof c.weather_code === 'number' ? c.weather_code : -1;
    const wmo = WMO[code] ?? { condition: 'Unknown', description: '', icon: '' };
    return {
      location,
      tempC: typeof c.temperature_2m === 'number' ? c.temperature_2m : null,
      feelsLikeC: typeof c.apparent_temperature === 'number' ? c.apparent_temperature : null,
      humidity: typeof c.relative_humidity_2m === 'number' ? c.relative_humidity_2m : null,
      windKph: typeof c.wind_speed_10m === 'number' ? Math.round(c.wind_speed_10m) : null,
      condition: wmo.condition,
      description: wmo.description,
      icon: wmo.icon,
      visibilityKm: typeof c.visibility === 'number' ? Math.round(c.visibility / 100) / 10 : null,
      observedAt: new Date().toISOString(),
      source: 'open-meteo',
    };
  } catch { return null; }
}

export async function getCurrentWeather(ctx: AppContext, params: { lat?: number; lon?: number; city?: string }): Promise<WeatherNow | null> {
  const cache = cacheFor(ctx);
  const cacheKey = `weather:${params.lat ?? ''}:${params.lon ?? ''}:${params.city ?? ''}`;
  const cached = await cache.get<WeatherNow>(cacheKey);
  if (cached) return cached;

  let out = await openWeather(ctx, params);
  // Open-Meteo is a free, keyless source on the public internet; use it whenever
  // OpenWeather is unavailable so weather stays functional without an API key.
  if (!out) out = await openMeteo(params);
  if (out) await cache.set(cacheKey, out, 600);
  return out;
}

export async function getWeatherByStation(ctx: AppContext, stationCode: string): Promise<WeatherNow | null> {
  return getCurrentWeather(ctx, { city: stationCode });
}