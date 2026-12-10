// Weather from Open-Meteo (free for non-commercial use). Android offers no way to read the phone's weather app.
const fs = require('node:fs');

async function getJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error('Weather service is unavailable.');
  return response.json();
}

class Weather {
  constructor(file) {
    this.file = file;
    try {
      this.place = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      this.place = null;
    }
  }

  async setCity(name) {
    const query = new URLSearchParams({ name, count: '1' });
    const found = (await getJson(`https://geocoding-api.open-meteo.com/v1/search?${query}`)).results?.[0];
    if (!found) throw new Error('City not found.');
    this.place = { name: found.name, latitude: found.latitude, longitude: found.longitude };
    fs.writeFileSync(this.file, JSON.stringify(this.place));
  }

  async forecast() {
    if (!this.place) return null;
    const query = new URLSearchParams({
      latitude: this.place.latitude,
      longitude: this.place.longitude,
      current: 'temperature_2m,weather_code',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
      timezone: 'auto',
      forecast_days: '7',
    });
    const data = await getJson(`https://api.open-meteo.com/v1/forecast?${query}`);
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

module.exports = { Weather };
