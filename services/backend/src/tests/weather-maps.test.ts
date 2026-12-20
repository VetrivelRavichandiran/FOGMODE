import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime } from '../runtime.js';
import type { AppContext } from '../context.js';
import { getCurrentWeather } from '../services/weather.js';
import { geocode, directions } from '../services/maps.js';

function ctx(over: Record<string, unknown> = {}): AppContext {
  return createRuntime({}, {
    config: {
      local: false, allowDevAuth: false, tableName: 'test', railradarApiKey: null, providerSecretId: null,
      alertsTopicArn: null, eventBusName: null, liveRefreshSeconds: 60, evaluationIntervalMinutes: 2, maxTrainsPerRun: 10,
      allowPublicFallbacks: false,
      ...over,
    } as any,
  });
}

describe('weather service', () => {
  let fetchSpy: any;
  beforeEach(() => { fetchSpy = vi.spyOn(globalThis, 'fetch'); });
  afterEach(() => { fetchSpy.mockRestore(); });

  it('parses OpenWeather response when configured', async () => {
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({
      name: 'Delhi', main: { temp: 30, feels_like: 32, humidity: 40 }, wind: { speed: 3 },
      weather: [{ main: 'Clear', description: 'clear sky', icon: '01d' }], visibility: 10000,
    }), { status: 200 }));
    const c = ctx({ weather: { openWeatherApiKey: 'key', baseUrl: 'https://api.openweathermap.org/data/2.5' } });
    const w = await getCurrentWeather(c, { city: 'Delhi' });
    expect(w).not.toBeNull();
    expect(w!.source).toBe('openweather');
    expect(w!.tempC).toBe(30);
    expect(w!.condition).toBe('Clear');
  });

  it('falls back to Open-Meteo when enabled and OpenWeather missing', async () => {
    fetchSpy.mockImplementation(async (url: string) => {
      if (url.includes('geocoding-api.open-meteo.com')) {
        return new Response(JSON.stringify({ results: [{ name: 'Delhi', latitude: 28.6, longitude: 77.2 }] }), { status: 200 });
      }
      if (url.includes('api.open-meteo.com')) {
        return new Response(JSON.stringify({ current: { temperature_2m: 25, relative_humidity_2m: 50, apparent_temperature: 26, weather_code: 0, wind_speed_10m: 10, visibility: 8000 } }), { status: 200 });
      }
      return new Response('', { status: 404 });
    });
    const c = ctx({ weather: { openWeatherApiKey: null, baseUrl: 'https://api.openweathermap.org/data/2.5' } });
    const w = await getCurrentWeather(c, { city: 'Delhi' });
    expect(w).not.toBeNull();
    expect(w!.source).toBe('open-meteo');
    expect(w!.tempC).toBe(25);
    expect(w!.condition).toBe('Clear');
  });

});

describe('maps service', () => {
  let fetchSpy: any;
  beforeEach(() => { fetchSpy = vi.spyOn(globalThis, 'fetch'); });
  afterEach(() => { fetchSpy.mockRestore(); });

  it('geocode returns null when no provider available', async () => {
    fetchSpy.mockRejectedValue(new Error('network'));
    const c = ctx({ maps: { googleMapsApiKey: null }, allowPublicFallbacks: false });
    expect(await geocode(c, 'New Delhi')).toBeNull();
  });

  it('geocode parses Google response when configured', async () => {
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({
      results: [{ geometry: { location: { lat: 28.6, lng: 77.2 } }, formatted_address: 'New Delhi, India' }],
    }), { status: 200 }));
    const c = ctx({ maps: { googleMapsApiKey: 'key' }, allowPublicFallbacks: false });
    const g = await geocode(c, 'New Delhi');
    expect(g).not.toBeNull();
    expect(g!.lat).toBe(28.6);
    expect(g!.lng).toBe(77.2);
  });

  it('geocode falls back to Nominatim when enabled', async () => {
    fetchSpy.mockResolvedValue(new Response(JSON.stringify([
      { lat: '28.61', lon: '77.21', display_name: 'New Delhi, India' },
    ]), { status: 200 }));
    const c = ctx({ maps: { googleMapsApiKey: null }, allowPublicFallbacks: false });
    const g = await geocode(c, 'New Delhi');
    expect(g).not.toBeNull();
    expect(g!.lat).toBeCloseTo(28.61);
    expect(g!.formattedAddress).toContain('New Delhi');
  });

  it('directions returns null when no provider available', async () => {
    fetchSpy.mockRejectedValue(new Error('network'));
    const c = ctx({ maps: { googleMapsApiKey: null }, allowPublicFallbacks: false });
    expect(await directions(c, 'A', 'B')).toBeNull();
  });

  it('directions parses Google response when configured', async () => {
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({
      routes: [{ legs: [{ distance: { text: '4 km', value: 4000 }, duration: { text: '6 min', value: 360 } }], overview_polyline: { points: 'abc' } }],
    }), { status: 200 }));
    const c = ctx({ maps: { googleMapsApiKey: 'key' }, allowPublicFallbacks: false });
    const d = await directions(c, 'A', 'B');
    expect(d).not.toBeNull();
    expect(d!.distanceMeters).toBe(4000);
    expect(d!.durationSeconds).toBe(360);
    expect(d!.polyline).toBe('abc');
  });

  it('directions falls back to OSRM when enabled', async () => {
    fetchSpy.mockImplementation(async (url: string) => {
      if (url.includes('nominatim.openstreetmap.org')) {
        if (url.includes('q=Origin')) return new Response(JSON.stringify([{ lat: '28.6', lon: '77.2', display_name: 'Origin' }]), { status: 200 });
        return new Response(JSON.stringify([{ lat: '28.7', lon: '77.3', display_name: 'Dest' }]), { status: 200 });
      }
      if (url.includes('router.project-osrm.org')) {
        return new Response(JSON.stringify({ routes: [{ distance: 4200, duration: 340, geometry: 'poly' }] }), { status: 200 });
      }
      return new Response(JSON.stringify([{ lat: '28.6', lon: '77.2', display_name: 'X' }]), { status: 200 });
    });
    const c = ctx({ maps: { googleMapsApiKey: null }, allowPublicFallbacks: false });
    const d = await directions(c, 'Origin', 'Dest');
    expect(d).not.toBeNull();
    expect(d!.distanceMeters).toBe(4200);
    expect(d!.durationSeconds).toBe(340);
  });
});
