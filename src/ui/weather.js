(() => {
  // WMO weather codes, grouped.
  const describe = (code) =>
    code === 0 ? 'Clear' : code <= 3 ? 'Cloudy' : code <= 48 ? 'Fog' : code <= 67 ? 'Rain'
      : code <= 77 ? 'Snow' : code <= 82 ? 'Showers' : code <= 86 ? 'Snow showers' : 'Thunderstorm';

  async function show(load) {
    try {
      const w = await load();
      if (!w) return;
      const days = w.days.slice(0, 4).map((d) =>
        `${new Date(`${d.date}T00:00`).toLocaleDateString([], { weekday: 'short' })} ` +
        `${Math.round(d.min)}–${Math.round(d.max)}°C ${describe(d.code)}, rain ${d.rain ?? '?'}%`);
      $('weather').textContent =
        `${w.city}: ${Math.round(w.now.temp)}°C ${describe(w.now.code)}\n${days.join('\n')}\nWeather data by Open-Meteo.com`;
    } catch (err) {
      $('weather').textContent = errorText(err);
    }
  }

  $('cityForm').onsubmit = (e) => {
    e.preventDefault();
    show(() => window.weather.setCity(e.target.city.value));
  };
  show(() => window.weather.get());
  setInterval(() => show(() => window.weather.get()), 30 * 60_000);
})();
