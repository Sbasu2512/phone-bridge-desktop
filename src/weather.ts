// Weather from Open-Meteo (free for non-commercial use). Android offers no way to read the phone's weather app.
import fs from 'node:fs';
import type { Forecast, Place } from './types';

type Geocoding = { results?: Place[] };
type ForecastData = {
  current: { temperature_2m: number; weather_code: number };
  daily: {
    time: string[];
    weather_code: number[];
    temperature_2m_max: number[];
    temperature_2m_min: number[];
    precipitation_probability_max: number[];
  };
};

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error('Weather service is unavailable.');
  return (await response.json()) as T;
}

export class Weather {
  private place: Place | null;

  constructor(private readonly file: string) {
    try {
      this.place = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      this.place = null;
    }
  }

  async setCity(name: string): Promise<void> {
    const query = new URLSearchParams({ name, count: '1' });
    const found = (await getJson<Geocoding>(`https://geocoding-api.open-meteo.com/v1/search?${query}`)).results?.[0];
    if (!found) throw new Error('City not found.');
    this.place = { name: found.name, latitude: found.latitude, longitude: found.longitude };
    fs.writeFileSync(this.file, JSON.stringify(this.place));
  }

  async forecast(): Promise<Forecast | null> {
    if (!this.place) return null;
    const query = new URLSearchParams({
      latitude: String(this.place.latitude),
      longitude: String(this.place.longitude),
      current: 'temperature_2m,weather_code',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
      timezone: 'auto',
      forecast_days: '7',
    });
    const data = await getJson<ForecastData>(`https://api.open-meteo.com/v1/forecast?${query}`);
    const d = data.daily;
    return {
      city: this.place.name,
      now: { temp: data.current.temperature_2m, code: data.current.weather_code },
      days: d.time.map((date, i) => ({
        date,
        code: d.weather_code[i],
        max: d.temperature_2m_max[i],
        min: d.temperature_2m_min[i],
        rain: d.precipitation_probability_max[i],
      })),
    };
  }
}
