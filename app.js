"use strict";

/* =========================================================
   ATMOS
   Weather data, rendering and atmospheric motion
   ========================================================= */

const $ = (id) => document.getElementById(id);

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

const root = document.documentElement;

/* -------------------- Local preferences -------------------- */

const storage = {
  get(key, fallback = null) {
    try {
      return localStorage.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  },

  set(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Local storage is optional.
    }
  },
};

/* -------------------- Location presets -------------------- */

const popularCities = [
  {
    name: "Amsterdam",
    country: "Netherlands",
    latitude: 52.3676,
    longitude: 4.9041,
    timezone: "Europe/Amsterdam",
  },
  {
    name: "London",
    country: "United Kingdom",
    latitude: 51.5072,
    longitude: -0.1276,
    timezone: "Europe/London",
  },
  {
    name: "New York",
    country: "United States",
    latitude: 40.7128,
    longitude: -74.006,
    timezone: "America/New_York",
  },
  {
    name: "Tokyo",
    country: "Japan",
    latitude: 35.6762,
    longitude: 139.6503,
    timezone: "Asia/Tokyo",
  },
  {
    name: "Paris",
    country: "France",
    latitude: 48.8566,
    longitude: 2.3522,
    timezone: "Europe/Paris",
  },
  {
    name: "Tehran",
    country: "Iran",
    latitude: 35.6892,
    longitude: 51.389,
    timezone: "Asia/Tehran",
  },
  {
    name: "Dubai",
    country: "United Arab Emirates",
    latitude: 25.2048,
    longitude: 55.2708,
    timezone: "Asia/Dubai",
  },
];

function getSavedLocation() {
  try {
    const saved = JSON.parse(storage.get("atmos-location"));

    if (
      saved &&
      typeof saved.name === "string" &&
      Number.isFinite(saved.latitude) &&
      Number.isFinite(saved.longitude)
    ) {
      return saved;
    }
  } catch {
    // Fall back to Amsterdam.
  }

  return popularCities[0];
}

const state = {
  location: getSavedLocation(),
  unit: storage.get("atmos-unit") === "F" ? "F" : "C",
  theme: root.dataset.theme || "dark",
  weather: null,
  air: null,
  demo: false,
  requestId: 0,
  loading: false,
};

/* =========================================================
   DATA SERVICE
   Replace this object to integrate a different weather API.
   ========================================================= */

const WeatherService = {
  async request(url, signal) {
    const response = await fetch(url, { signal });

    if (!response.ok) {
      throw new Error(`Weather service returned ${response.status}`);
    }

    const data = await response.json();

    if (data.error) {
      throw new Error(data.reason || "Weather request failed.");
    }

    return data;
  },

  async forecast(location, signal) {
    const params = new URLSearchParams({
      latitude: location.latitude,
      longitude: location.longitude,
      timezone: "auto",
      forecast_days: "8",

      current: [
        "temperature_2m",
        "relative_humidity_2m",
        "apparent_temperature",
        "is_day",
        "weather_code",
        "cloud_cover",
        "pressure_msl",
        "wind_speed_10m",
        "wind_direction_10m",
      ].join(","),

      hourly: [
        "temperature_2m",
        "weather_code",
        "precipitation_probability",
        "is_day",
        "visibility",
        "uv_index",
      ].join(","),

      daily: [
        "weather_code",
        "temperature_2m_max",
        "temperature_2m_min",
        "sunrise",
        "sunset",
        "daylight_duration",
        "precipitation_probability_max",
        "uv_index_max",
      ].join(","),
    });

    const data = await this.request(
      `https://api.open-meteo.com/v1/forecast?${params}`,
      signal,
    );

    if (
      !data.current ||
      !data.hourly?.time?.length ||
      !data.daily?.time?.length ||
      !Number.isFinite(data.current.temperature_2m)
    ) {
      throw new Error("Incomplete forecast received.");
    }

    return data;
  },

  async airQuality(location, signal) {
    const params = new URLSearchParams({
      latitude: location.latitude,
      longitude: location.longitude,
      timezone: "auto",
      current: "us_aqi,pm2_5,pm10",
    });

    const data = await this.request(
      `https://air-quality-api.open-meteo.com/v1/air-quality?${params}`,
      signal,
    );

    return data.current ?? null;
  },

  async searchCities(query, signal) {
    const params = new URLSearchParams({
      name: query,
      count: "8",
      language: "en",
      format: "json",
    });

    const data = await this.request(
      `https://geocoding-api.open-meteo.com/v1/search?${params}`,
      signal,
    );

    return (data.results || []).map((city) => ({
      name: city.name,
      country: city.country || "",
      region: city.admin1 || "",
      latitude: city.latitude,
      longitude: city.longitude,
      timezone: city.timezone || "UTC",
    }));
  },
};

/* =========================================================
   DATE AND NUMBER HELPERS
   ========================================================= */

function safeTimezone(timezone) {
  try {
    new Intl.DateTimeFormat("en", {
      timeZone: timezone,
    });

    return timezone;
  } catch {
    return "UTC";
  }
}

function zonedParts(timezone, date = new Date()) {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: safeTimezone(timezone),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

  return Object.fromEntries(
    formatter
      .formatToParts(date)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  );
}

function getLocalISO(timezone) {
  const parts = zonedParts(timezone);

  return (
    `${parts.year}-${parts.month}-${parts.day}` +
    `T${parts.hour}:${parts.minute}`
  );
}

function formatTime(iso) {
  return typeof iso === "string" ? iso.slice(11, 16) : "--:--";
}

function timeToMinutes(iso) {
  if (typeof iso !== "string" || !iso.includes("T")) {
    return null;
  }

  const [hours, minutes] = iso.split("T")[1].split(":").map(Number);

  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) {
    return null;
  }

  return hours * 60 + minutes;
}

function weekday(iso) {
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "long",
    timeZone: "UTC",
  }).format(new Date(`${iso}T12:00:00Z`));
}

function convertTemperature(value) {
  return state.unit === "F" ? (value * 9) / 5 + 32 : value;
}

function temperature(value, includeDegree = true) {
  if (!Number.isFinite(value)) {
    return "--";
  }

  const rounded = Math.round(convertTemperature(value));

  return `${rounded}${includeDegree ? "°" : ""}`;
}

function measurement(value, suffix = "", digits = 0) {
  if (!Number.isFinite(value)) {
    return "--";
  }

  return `${value.toFixed(digits)}${suffix}`;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function windDirection(degrees) {
  if (!Number.isFinite(degrees)) {
    return "Direction unavailable";
  }

  const directions = [
    "North",
    "Northeast",
    "East",
    "Southeast",
    "South",
    "Southwest",
    "West",
    "Northwest",
  ];

  return directions[Math.round(degrees / 45) % 8];
}

/* =========================================================
   OFFLINE DEMONSTRATION
   Clearly identified as sample data in the interface.
   ========================================================= */

function createDemoWeather(location) {
  const timezone = safeTimezone(location.timezone || "UTC");
  const now = getLocalISO(timezone);

  const date = new Date(`${now.slice(0, 10)}T00:00:00Z`);

  const hourly = {
    time: [],
    temperature_2m: [],
    weather_code: [],
    precipitation_probability: [],
    is_day: [],
    visibility: [],
    uv_index: [],
  };

  const daily = {
    time: [],
    temperature_2m_max: [],
    temperature_2m_min: [],
    weather_code: [],
    sunrise: [],
    sunset: [],
    daylight_duration: [],
    precipitation_probability_max: [],
    uv_index_max: [],
  };

  const highValues = [21, 23, 19, 17, 20, 24, 22, 21];
  const lowValues = [12, 13, 11, 10, 12, 15, 14, 12];
  const weatherCodes = [2, 1, 61, 3, 2, 0, 1, 2];
  const rainValues = [20, 10, 75, 35, 25, 5, 10, 15];

  for (let day = 0; day < 8; day++) {
    const dayDate = new Date(date.getTime() + day * 86400000);

    const dateString = dayDate.toISOString().slice(0, 10);

    daily.time.push(dateString);
    daily.temperature_2m_max.push(highValues[day]);
    daily.temperature_2m_min.push(lowValues[day]);
    daily.weather_code.push(weatherCodes[day]);
    daily.sunrise.push(`${dateString}T06:24`);
    daily.sunset.push(`${dateString}T20:41`);
    daily.daylight_duration.push(51420);
    daily.precipitation_probability_max.push(rainValues[day]);
    daily.uv_index_max.push(3.2 + (day % 3));

    for (let hour = 0; hour < 24; hour++) {
      const hourString = String(hour).padStart(2, "0");

      const wave = (Math.sin(((hour - 9) * Math.PI) / 12) + 1) / 2;

      const temp = lowValues[day] + (highValues[day] - lowValues[day]) * wave;

      const isDay = hour >= 7 && hour < 21;

      hourly.time.push(`${dateString}T${hourString}:00`);
      hourly.temperature_2m.push(temp);
      hourly.weather_code.push(weatherCodes[day]);

      hourly.precipitation_probability.push(
        Math.round(rainValues[day] * (0.35 + 0.65 * wave)),
      );

      hourly.is_day.push(isDay ? 1 : 0);
      hourly.visibility.push(18000 + 3000 * wave);
      hourly.uv_index.push(isDay ? 3.2 * wave : 0);
    }
  }

  const currentHour = Number(now.slice(11, 13));

  return {
    timezone,
    current: {
      time: now,
      temperature_2m: hourly.temperature_2m[currentHour],
      relative_humidity_2m: 72,
      apparent_temperature: hourly.temperature_2m[currentHour] - 1,
      is_day: hourly.is_day[currentHour],
      weather_code: 2,
      cloud_cover: 42,
      pressure_msl: 1016,
      wind_speed_10m: 14,
      wind_direction_10m: 225,
    },
    hourly,
    daily,
  };
}

const demoAir = {
  us_aqi: 32,
  pm2_5: 7.2,
  pm10: 14.6,
};

/* =========================================================
   WEATHER ICONS
   Original inline SVG outline icons.
   ========================================================= */

const iconPaths = {
  sun: `
        <circle cx="12" cy="12" r="4.5"></circle>
        <path d="M12 2v2M12 20v2M2 12h2M20 12h2
                 M5 5l1.5 1.5M17.5 17.5 19 19
                 M5 19l1.5-1.5M17.5 6.5 19 5">
        </path>
    `,

  moon: `
        <path d="M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z">
        </path>
    `,

  cloud: `
        <path d="M6.5 18h11a4.5 4.5 0 0 0 .3-9
                 A6.5 6.5 0 0 0 5.4 10
                 A4.1 4.1 0 0 0 6.5 18Z">
        </path>
    `,

  partly: `
        <path d="M7 9a4 4 0 1 1 7-2"></path>
        <path d="M9 1v1M2 8H1M4 3l1 1M15 3l-1 1"></path>
        <path d="M7 20h11a4 4 0 0 0 .2-8
                 A5.5 5.5 0 0 0 7.5 12
                 A4 4 0 0 0 7 20Z">
        </path>
    `,

  nightCloud: `
        <path d="M13 7A6 6 0 0 1 7 2a6 6 0 0 0-2 10"></path>
        <path d="M7 20h11a4 4 0 0 0 .2-8
                 A5.5 5.5 0 0 0 7.5 12
                 A4 4 0 0 0 7 20Z">
        </path>
    `,

  rain: `
        <path d="M6 15a4 4 0 0 1-.5-8A6 6 0 0 1 17 7
                 a4 4 0 0 1 1 8">
        </path>
        <path d="m8 15-2 4m7-4-2 5m7-5-2 4"></path>
    `,

  snow: `
        <path d="M12 2v20M3 7l18 10M3 17 21 7
                 M9 4l3 3 3-3M9 20l3-3 3 3
                 M3 11l4-1-1-4M18 18l-1-4 4-1
                 M3 13l4 1-1 4M18 6l-1 4 4 1">
        </path>
    `,

  fog: `
        <path d="M4 7h16M2 11h15M7 15h15M4 19h14"></path>
    `,

  storm: `
        <path d="M5 15a4 4 0 0 1 .5-8A6 6 0 0 1 17 7
                 a4 4 0 0 1 1 8">
        </path>
        <path d="m13 11-4 6h4l-1 5 5-7h-4Z"></path>
    `,
};

function weatherInfo(code, isDay = true) {
  if (code === 0) {
    return {
      label: isDay ? "Clear sky" : "Clear night",
      icon: isDay ? "sun" : "moon",
    };
  }

  if (code === 1 || code === 2) {
    return {
      label: code === 1 ? "Mainly clear" : "Partly cloudy",
      icon: isDay ? "partly" : "nightCloud",
    };
  }

  if (code === 3) {
    return { label: "Overcast", icon: "cloud" };
  }

  if ([45, 48].includes(code)) {
    return { label: "Foggy", icon: "fog" };
  }

  if ([51, 53, 55, 56, 57].includes(code)) {
    return { label: "Drizzle", icon: "rain" };
  }

  if ([61, 63, 65, 66, 67].includes(code)) {
    return { label: "Rain", icon: "rain" };
  }

  if ([71, 73, 75, 77, 85, 86].includes(code)) {
    return { label: "Snow", icon: "snow" };
  }

  if ([80, 81, 82].includes(code)) {
    return { label: "Rain showers", icon: "rain" };
  }

  if ([95, 96, 99].includes(code)) {
    return { label: "Thunderstorm", icon: "storm" };
  }

  return {
    label: "Conditions unavailable",
    icon: "cloud",
  };
}

function weatherIcon(code, isDay = true) {
  const info = weatherInfo(code, isDay);

  return `
        <svg
            viewBox="0 0 24 24"
            role="img"
            aria-label="${info.label}"
        >
            ${iconPaths[info.icon]}
        </svg>
    `;
}

/* =========================================================
   TEMPERATURE ANIMATION
   ========================================================= */

const temperatureAnimations = new WeakMap();

function animateTemperature(element, target, suffix = "") {
  const previousAnimation = temperatureAnimations.get(element);

  if (previousAnimation) {
    cancelAnimationFrame(previousAnimation);
  }

  const start = Number.parseFloat(element.textContent);
  const end = Math.round(target);

  if (
    reducedMotion.matches ||
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start === end
  ) {
    element.textContent = Number.isFinite(end) ? `${end}${suffix}` : "--";

    return;
  }

  const duration = 850;
  const startTime = performance.now();

  function frame(now) {
    const progress = Math.min((now - startTime) / duration, 1);
    const eased = 1 - Math.pow(1 - progress, 4);

    const current = Math.round(start + (end - start) * eased);

    element.textContent = `${current}${suffix}`;

    if (progress < 1) {
      const animation = requestAnimationFrame(frame);
      temperatureAnimations.set(element, animation);
    }
  }

  const animation = requestAnimationFrame(frame);
  temperatureAnimations.set(element, animation);
}

function animateUpdate(element) {
  if (reducedMotion.matches) return;

  element.classList.remove("data-update");

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      element.classList.add("data-update");
    });
  });
}

/* =========================================================
   CURRENT CONDITIONS
   ========================================================= */

function renderCurrentWeather() {
  const { current, daily } = state.weather;
  const location = state.location;

  const info = weatherInfo(current.weather_code, Boolean(current.is_day));

  $("heroCity").textContent = location.name;
  $("cityName").textContent = location.name;

  $("locationDetails").textContent = [location.region, location.country]
    .filter(Boolean)
    .filter((value, index, array) => array.indexOf(value) === index)
    .join(", ");

  $("heroCondition").textContent = info.label;
  $("condition").textContent = info.label;

  $("currentIcon").innerHTML = weatherIcon(
    current.weather_code,
    Boolean(current.is_day),
  );

  $("heroIcon").innerHTML = weatherIcon(
    current.weather_code,
    Boolean(current.is_day),
  );

  animateTemperature(
    $("temperature"),
    convertTemperature(current.temperature_2m),
  );

  animateTemperature(
    $("heroTemp"),
    convertTemperature(current.temperature_2m),
    "°",
  );

  $("highTemp").textContent = temperature(daily.temperature_2m_max[0]);

  $("lowTemp").textContent = temperature(daily.temperature_2m_min[0]);

  $("humidity").textContent = measurement(current.relative_humidity_2m, "%");

  $("humidityBar").style.width = `${clamp(
    current.relative_humidity_2m ?? 0,
    0,
    100,
  )}%`;

  $("wind").textContent = measurement(current.wind_speed_10m, " km/h");

  $("windDirection").textContent = windDirection(current.wind_direction_10m);

  $("feelsLike").textContent = temperature(current.apparent_temperature);

  $("pressure").textContent = measurement(current.pressure_msl, " hPa");

  document.querySelectorAll(".metric strong").forEach(animateUpdate);

  updateClock();
}

/* -------------------- Local clock -------------------- */

function updateClock() {
  if (!state.weather) return;

  const timezone = safeTimezone(
    state.weather.timezone || state.location.timezone,
  );

  const now = new Date();

  $("localTime").textContent = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(now);

  $("localDate").textContent = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(now);

  updateSolarPosition();
}

/* =========================================================
   HOURLY FORECAST
   ========================================================= */

function currentHourIndex() {
  const { hourly, current } = state.weather;

  const hourString = current.time.slice(0, 13);

  const exact = hourly.time.findIndex((time) => time.startsWith(hourString));

  if (exact >= 0) {
    return exact;
  }

  const next = hourly.time.findIndex((time) => time >= current.time);

  return next < 0 ? 0 : next;
}

function getUpcomingHours() {
  const { hourly } = state.weather;
  const startIndex = currentHourIndex();

  return hourly.time.slice(startIndex, startIndex + 24).map((time, offset) => {
    const index = startIndex + offset;

    return {
      time,
      temp: hourly.temperature_2m[index],
      code: hourly.weather_code[index],
      rain: hourly.precipitation_probability[index],
      isDay: Boolean(hourly.is_day[index]),
    };
  });
}

function renderHourlyForecast() {
  const hours = getUpcomingHours();
  const container = $("hourlyForecast");

  container.innerHTML = hours
    .map(
      (hour, index) => `
        <article class="hour-item">
            <span class="hour-time">
                ${index === 0 ? "Now" : formatTime(hour.time)}
            </span>

            <span class="weather-icon">
                ${weatherIcon(hour.code, hour.isDay)}
            </span>

            <strong>${temperature(hour.temp)}</strong>

            <span class="hour-rain" title="Precipitation probability">
                ${measurement(hour.rain, "%")}
            </span>
        </article>
    `,
    )
    .join("");

  container.scrollLeft = 0;

  renderTemperatureChart(hours);

  requestAnimationFrame(updateHourlyControls);
}

function updateHourlyControls() {
  const strip = $("hourlyForecast");

  $("hourlyPrev").disabled = strip.scrollLeft <= 2;

  $("hourlyNext").disabled =
    strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 2;
}

function scrollHours(direction) {
  const strip = $("hourlyForecast");

  strip.scrollBy({
    left: direction * strip.clientWidth * 0.8,
    behavior: reducedMotion.matches ? "instant" : "smooth",
  });
}

/* -------------------- SVG temperature chart -------------------- */

function renderTemperatureChart(hours) {
  const validHours = hours.filter((hour) => Number.isFinite(hour.temp));

  const svg = $("temperatureChart");

  if (validHours.length < 2) {
    svg.innerHTML = "";
    $("chartLabels").textContent = "Chart unavailable";
    return;
  }

  const values = validHours.map((hour) => convertTemperature(hour.temp));

  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = Math.max(max - min, 1);

  const points = values.map((value, index) => ({
    x: 8 + (index / (values.length - 1)) * 984,
    y: 183 - ((value - min) / range) * 145,
  }));

  let path = `M ${points[0].x} ${points[0].y}`;

  for (let index = 1; index < points.length; index++) {
    const previous = points[index - 1];
    const current = points[index];
    const middle = (previous.x + current.x) / 2;

    path += `
            C ${middle} ${previous.y},
              ${middle} ${current.y},
              ${current.x} ${current.y}
        `;
  }

  const last = points[points.length - 1];

  const area = `
        ${path}
        L ${last.x} 215
        L ${points[0].x} 215
        Z
    `;

  const grid = [38, 86, 135, 183]
    .map(
      (y) => `
        <line
            x1="0"
            y1="${y}"
            x2="1000"
            y2="${y}"
            stroke="currentColor"
            stroke-opacity=".09"
            stroke-dasharray="4 8"
            vector-effect="non-scaling-stroke"
        ></line>
    `,
    )
    .join("");

  const markers = points
    .map((point, index) => {
      if (index % 4 !== 0 && index !== points.length - 1) {
        return "";
      }

      return `
            <circle
                cx="${point.x}"
                cy="${point.y}"
                r="3.3"
                fill="currentColor"
            >
                <title>
                    ${formatTime(validHours[index].time)}
                    ${temperature(validHours[index].temp)}
                </title>
            </circle>
        `;
    })
    .join("");

  svg.innerHTML = `
        <defs>
            <linearGradient
                id="chartGradient"
                x1="0"
                y1="0"
                x2="0"
                y2="1"
            >
                <stop
                    offset="0%"
                    stop-color="currentColor"
                    stop-opacity=".18"
                ></stop>

                <stop
                    offset="100%"
                    stop-color="currentColor"
                    stop-opacity="0"
                ></stop>
            </linearGradient>
        </defs>

        ${grid}

        <path
            d="${area}"
            fill="url(#chartGradient)"
        ></path>

        <path
            d="${path}"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            vector-effect="non-scaling-stroke"
            pathLength="1"
            class="chart-line"
        ></path>

        ${markers}
    `;

  svg.setAttribute(
    "aria-label",
    `Temperature ranges from ${Math.round(min)} to ` +
      `${Math.round(max)} degrees ${state.unit} over the next 24 hours.`,
  );

  $("chartRange").textContent =
    `${Math.round(min)}° - ${Math.round(max)}° / °${state.unit}`;

  const labelIndices = [
    0,
    Math.floor(validHours.length * 0.25),
    Math.floor(validHours.length * 0.5),
    Math.floor(validHours.length * 0.75),
    validHours.length - 1,
  ];

  $("chartLabels").innerHTML = labelIndices
    .map(
      (index, position) => `
            <span>
                ${position === 0 ? "Now" : formatTime(validHours[index].time)}
            </span>
        `,
    )
    .join("");
}

/* =========================================================
   SEVEN-DAY FORECAST
   ========================================================= */

function renderWeeklyForecast() {
  const daily = state.weather.daily;

  const highValues = daily.temperature_2m_max
    .slice(0, 7)
    .filter(Number.isFinite);

  const lowValues = daily.temperature_2m_min
    .slice(0, 7)
    .filter(Number.isFinite);

  const minTemp = lowValues.length ? Math.min(...lowValues) : 0;
  const maxTemp = highValues.length ? Math.max(...highValues) : 1;

  const range = Math.max(maxTemp - minTemp, 1);

  $("weeklyForecast").innerHTML = daily.time
    .slice(0, 7)
    .map((date, index) => {
      const high = daily.temperature_2m_max[index];
      const low = daily.temperature_2m_min[index];

      const valid = Number.isFinite(high) && Number.isFinite(low);

      const left = valid ? ((low - minTemp) / range) * 100 : 0;

      const width = valid ? Math.max(2, ((high - low) / range) * 100) : 0;

      const dayName = index === 0 ? "Today" : weekday(date);

      return `
                <article class="week-row">
                    <span class="week-day">${dayName}</span>

                    <span class="weather-icon">
                        ${weatherIcon(daily.weather_code[index])}
                    </span>

                    <span
                        class="week-rain"
                        title="Precipitation probability"
                    >
                        ${measurement(
                          daily.precipitation_probability_max[index],
                          "%",
                        )}
                    </span>

                    <div class="week-range">
                        <span class="week-low">
                            ${temperature(low)}
                        </span>

                        <div class="range-track" aria-hidden="true">
                            <div
                                class="range-fill"
                                style="
                                    left:${left}%;
                                    width:${Math.min(width, 100 - left)}%;
                                "
                            ></div>
                        </div>

                        <span>${temperature(high)}</span>
                    </div>
                </article>
            `;
    })
    .join("");

  const rainyDays = daily.precipitation_probability_max
    .slice(0, 7)
    .filter((value) => value >= 50).length;

  const rainText =
    rainyDays === 0
      ? "Rain chances stay below 50% throughout the week."
      : `${rainyDays} ${rainyDays === 1 ? "day has" : "days have"} ` +
        `a precipitation chance of at least 50%.`;

  $("weekSummary").textContent =
    `Temperatures range from ${temperature(minTemp)} to ` +
    `${temperature(maxTemp)} this week. ${rainText}`;
}

/* =========================================================
   SUNRISE AND SUNSET
   ========================================================= */

function renderSolarInformation() {
  const daily = state.weather.daily;

  $("sunrise").textContent = formatTime(daily.sunrise[0]);
  $("sunset").textContent = formatTime(daily.sunset[0]);

  const seconds = daily.daylight_duration[0];

  if (Number.isFinite(seconds)) {
    const totalMinutes = Math.round(seconds / 60);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;

    $("daylight").textContent = `${hours}h ${minutes}m of daylight`;
  } else {
    $("daylight").textContent = "Daylight information unavailable";
  }

  updateSolarPosition();
}

function updateSolarPosition() {
  if (!state.weather) return;

  const { daily, timezone } = state.weather;

  const sunrise = timeToMinutes(daily.sunrise[0]);
  const sunset = timeToMinutes(daily.sunset[0]);

  const now = timeToMinutes(getLocalISO(timezone || "UTC"));

  const marker = $("sunPosition");

  if (
    sunrise === null ||
    sunset === null ||
    now === null ||
    sunset <= sunrise
  ) {
    marker.style.display = "none";
    return;
  }

  marker.style.display = "";

  const progress = clamp((now - sunrise) / (sunset - sunrise), 0, 1);

  // Quadratic Bezier point matching the solar SVG path.
  const x = 25 + 350 * progress;
  const y = 148 - 512 * progress * (1 - progress);

  marker.setAttribute("transform", `translate(${x} ${y})`);

  marker.style.opacity = now < sunrise || now > sunset ? "0.3" : "1";
}

/* =========================================================
   AIR QUALITY
   ========================================================= */

function getAQIInfo(value) {
  if (value <= 50) {
    return {
      label: "Good",
      description: "Air quality is satisfactory.",
    };
  }

  if (value <= 100) {
    return {
      label: "Moderate",
      description: "Air quality is generally acceptable.",
    };
  }

  if (value <= 150) {
    return {
      label: "Sensitive groups",
      description: "Sensitive groups may experience effects.",
    };
  }

  if (value <= 200) {
    return {
      label: "Unhealthy",
      description: "Air pollution may affect everyone.",
    };
  }

  if (value <= 300) {
    return {
      label: "Very unhealthy",
      description: "Health risks are increased for everyone.",
    };
  }

  return {
    label: "Hazardous",
    description: "Air quality is at hazardous levels.",
  };
}

function renderAirQuality() {
  const air = state.air;
  const marker = $("aqiMarker");

  if (!air || !Number.isFinite(air.us_aqi)) {
    $("aqiValue").textContent = "--";
    $("aqiLabel").textContent = "Unavailable";
    $("aqiDescription").textContent =
      "Air quality data could not be retrieved.";

    $("pm25").textContent = "--";
    $("pm10").textContent = "--";

    marker.hidden = true;
    return;
  }

  const value = Math.round(air.us_aqi);
  const info = getAQIInfo(value);

  $("aqiValue").textContent = value;
  $("aqiLabel").textContent = info.label;
  $("aqiDescription").textContent = info.description;

  $("aqiLabel").style.color = value <= 50 ? "var(--accent)" : "var(--text)";

  $("pm25").textContent = measurement(air.pm2_5, " µg/m³", 1);

  $("pm10").textContent = measurement(air.pm10, " µg/m³", 1);

  marker.hidden = false;
  marker.style.left = `${clamp((value / 300) * 100, 0, 100)}%`;

  animateUpdate($("aqiValue"));
}

/* =========================================================
   ADDITIONAL STATISTICS
   ========================================================= */

function describeUV(uv) {
  if (!Number.isFinite(uv)) return "Unavailable";
  if (uv < 3) return "Low";
  if (uv < 6) return "Moderate";
  if (uv < 8) return "High";
  if (uv < 11) return "Very high";

  return "Extreme";
}

function renderStatistics() {
  const { current, daily, hourly } = state.weather;

  const index = currentHourIndex();

  const uv = daily.uv_index_max[0];
  const visibility = hourly.visibility[index];

  $("uvIndex").textContent = measurement(uv, "", 1);

  $("uvDescription").textContent = `${describeUV(uv)} · Daily maximum`;

  $("cloudCover").textContent = measurement(current.cloud_cover, "%");

  $("rainChance").textContent = measurement(
    daily.precipitation_probability_max[0],
    "%",
  );

  $("visibility").textContent = Number.isFinite(visibility)
    ? measurement(visibility / 1000, " km", 1)
    : "--";
}

/* =========================================================
   DASHBOARD CONTROLLER
   ========================================================= */

function renderDashboard() {
  if (!state.weather) return;

  renderCurrentWeather();
  renderHourlyForecast();
  renderWeeklyForecast();
  renderSolarInformation();
  renderAirQuality();
  renderStatistics();

  updateUnitButtons();

  document.title = `${state.location.name} ${temperature(
    state.weather.current.temperature_2m,
  )} | ATMOS`;
}

let activeWeatherController = null;

async function loadWeather(location = state.location) {
  const requestId = ++state.requestId;

  if (activeWeatherController) {
    activeWeatherController.abort();
  }

  const controller = new AbortController();
  activeWeatherController = controller;

  const timeout = setTimeout(() => controller.abort(), 12000);

  state.loading = true;

  $("refreshButton").disabled = true;
  $("refreshButton").classList.add("loading");

  $("dataStatus").textContent = `Updating weather for ${location.name}...`;

  $("heroStatus").textContent = "Updating observation";

  try {
    const [weatherResult, airResult] = await Promise.allSettled([
      WeatherService.forecast(location, controller.signal),
      WeatherService.airQuality(location, controller.signal),
    ]);

    if (requestId !== state.requestId) return;

    if (weatherResult.status !== "fulfilled") {
      throw new Error("Weather service unavailable.");
    }

    state.location = location;
    state.weather = weatherResult.value;

    state.air = airResult.status === "fulfilled" ? airResult.value : null;

    state.demo = false;

    storage.set("atmos-location", JSON.stringify(location));

    renderDashboard();

    $("heroStatus").textContent = "Live weather";

    const observationTime = formatTime(state.weather.current.time);

    $("dataStatus").textContent =
      `Open-Meteo · Weather valid at ${observationTime} local time` +
      (state.air ? "" : " · Air quality unavailable");
  } catch {
    if (requestId !== state.requestId) return;

    const sameLocation =
      state.location.latitude === location.latitude &&
      state.location.longitude === location.longitude;

    if (state.weather && !state.demo && sameLocation) {
      $("heroStatus").textContent = "Last available weather";

      $("dataStatus").textContent =
        "Refresh failed. Showing the last available weather.";
    } else {
      state.location = location;
      state.weather = createDemoWeather(location);
      state.air = demoAir;
      state.demo = true;

      renderDashboard();

      $("heroStatus").textContent = "Demo · Sample weather";

      $("dataStatus").textContent =
        "Sample data only. Connect to the internet and refresh for live weather.";
    }
  } finally {
    clearTimeout(timeout);

    if (requestId === state.requestId) {
      state.loading = false;

      $("refreshButton").disabled = false;
      $("refreshButton").classList.remove("loading");
    }
  }
}

/* =========================================================
   TEMPERATURE UNITS
   ========================================================= */

function updateUnitButtons() {
  const isCelsius = state.unit === "C";

  $("celsius").classList.toggle("selected", isCelsius);
  $("fahrenheit").classList.toggle("selected", !isCelsius);

  $("celsius").setAttribute("aria-pressed", String(isCelsius));

  $("fahrenheit").setAttribute("aria-pressed", String(!isCelsius));
}

function setUnit(unit) {
  if (state.unit === unit) return;

  state.unit = unit;

  storage.set("atmos-unit", unit);

  renderDashboard();
}

/* =========================================================
   CITY SEARCH
   ========================================================= */

let searchTimer;
let activeSearchController = null;
let searchVersion = 0;

function renderSearchResults(cities) {
  const container = $("searchResults");

  container.replaceChildren();

  cities.forEach((city) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "search-result";

    const textContainer = document.createElement("span");
    const name = document.createElement("span");
    const detail = document.createElement("small");
    const arrow = document.createElement("span");

    name.textContent = city.name;

    detail.textContent = [city.region, city.country].filter(Boolean).join(", ");

    arrow.textContent = "↗";
    arrow.setAttribute("aria-hidden", "true");

    textContainer.append(name, detail);
    button.append(textContainer, arrow);

    button.addEventListener("click", () => {
      $("searchDialog").close();

      loadWeather(city);

      $("weather").scrollIntoView({
        behavior: reducedMotion.matches ? "instant" : "smooth",
      });
    });

    container.append(button);
  });
}

function openSearch() {
  closeMenu();

  $("citySearch").value = "";
  $("searchStatus").textContent = "Popular locations";

  renderSearchResults(popularCities);

  if (!$("searchDialog").open) {
    $("searchDialog").showModal();
  }

  $("citySearch").focus();
}

async function performSearch() {
  const query = $("citySearch").value.trim();

  const version = ++searchVersion;

  if (activeSearchController) {
    activeSearchController.abort();
  }

  if (query.length < 2) {
    $("searchStatus").textContent = query
      ? "Type at least two characters."
      : "Popular locations";

    renderSearchResults(popularCities);

    return;
  }

  const controller = new AbortController();
  activeSearchController = controller;

  $("searchStatus").textContent = "Searching locations...";

  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    const cities = await WeatherService.searchCities(query, controller.signal);

    if (version !== searchVersion) return;

    $("searchStatus").textContent = cities.length
      ? "Search results"
      : "No locations found. Try another city.";

    renderSearchResults(cities);
  } catch {
    if (version !== searchVersion) return;

    const normalized = query.toLowerCase();

    const matches = popularCities.filter(
      (city) =>
        city.name.toLowerCase().includes(normalized) ||
        city.country.toLowerCase().includes(normalized),
    );

    $("searchStatus").textContent = matches.length
      ? "Offline locations"
      : "Online search unavailable. Showing popular locations.";

    renderSearchResults(matches.length ? matches : popularCities);
  } finally {
    clearTimeout(timeout);
  }
}

function initializeSearch() {
  ["searchButton", "locationButton", "heroCityButton"].forEach((id) => {
    $(id).addEventListener("click", openSearch);
  });

  $("closeSearch").addEventListener("click", () => {
    $("searchDialog").close();
  });

  $("searchDialog").addEventListener("click", (event) => {
    if (event.target === $("searchDialog")) {
      $("searchDialog").close();
    }
  });

  $("searchDialog").addEventListener("close", () => {
    clearTimeout(searchTimer);
    searchVersion++;

    if (activeSearchController) {
      activeSearchController.abort();
    }
  });

  $("citySearch").addEventListener("input", () => {
    clearTimeout(searchTimer);

    searchVersion++;

    if (activeSearchController) {
      activeSearchController.abort();
    }

    searchTimer = setTimeout(performSearch, 300);
  });

  $("searchForm").addEventListener("submit", (event) => {
    event.preventDefault();
    clearTimeout(searchTimer);
    performSearch();
  });

  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      openSearch();
    }
  });
}

/* =========================================================
   THEME
   ========================================================= */

function applyTheme(theme) {
  state.theme = theme;

  root.dataset.theme = theme;

  const isLight = theme === "light";

  $("themeToggle").setAttribute("aria-pressed", String(isLight));

  $("themeToggle").setAttribute(
    "aria-label",
    isLight ? "Switch to dark mode" : "Switch to light mode",
  );

  document
    .querySelector('meta[name="theme-color"]')
    .setAttribute("content", isLight ? "#f3f2ee" : "#0d0e10");

  storage.set("atmos-theme", theme);
}

function initializeTheme() {
  applyTheme(state.theme);

  $("themeToggle").addEventListener("click", () => {
    applyTheme(state.theme === "dark" ? "light" : "dark");
  });
}

/* =========================================================
   NAVIGATION AND SCROLL REVEALS
   ========================================================= */

function closeMenu() {
  $("navigation").classList.remove("open");
  $("header").classList.remove("menu-open");

  $("menuButton").setAttribute("aria-expanded", "false");
}

function initializeNavigation() {
  const links = [...document.querySelectorAll(".nav-link")];

  const sections = links.map((link) =>
    document.querySelector(link.getAttribute("href")),
  );

  $("menuButton").addEventListener("click", () => {
    const isOpen = $("navigation").classList.toggle("open");

    $("header").classList.toggle("menu-open", isOpen);

    $("menuButton").setAttribute("aria-expanded", String(isOpen));
  });

  links.forEach((link) => {
    link.addEventListener("click", closeMenu);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      closeMenu();
    }
  });

  let ticking = false;

  function updateNavigation() {
    $("header").classList.toggle("scrolled", window.scrollY > 30);

    let activeIndex = 0;

    sections.forEach((section, index) => {
      if (section.getBoundingClientRect().top <= 180) {
        activeIndex = index;
      }
    });

    links.forEach((link, index) => {
      const isActive = index === activeIndex;

      link.classList.toggle("active", isActive);

      if (isActive) {
        link.setAttribute("aria-current", "location");
      } else {
        link.removeAttribute("aria-current");
      }
    });

    ticking = false;
  }

  window.addEventListener(
    "scroll",
    () => {
      if (!ticking) {
        requestAnimationFrame(updateNavigation);
        ticking = true;
      }
    },
    { passive: true },
  );

  window.addEventListener("resize", () => {
    if (window.innerWidth > 850) {
      closeMenu();
    }

    updateHourlyControls();
  });

  updateNavigation();
}

function initializeReveals() {
  const elements = document.querySelectorAll(".reveal");

  if (reducedMotion.matches || !("IntersectionObserver" in window)) {
    elements.forEach((element) => element.classList.add("visible"));

    return;
  }

  root.classList.add("js-enabled");

  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;

        entry.target.classList.add("visible");
        observer.unobserve(entry.target);
      });
    },
    {
      threshold: 0.08,
      rootMargin: "0px 0px -35px 0px",
    },
  );

  elements.forEach((element) => observer.observe(element));
}

/* =========================================================
   ATMOSPHERIC CANVAS
   Procedural silver ribbons, orbital geometry and particles.
   No external artwork or rendering library required.
   ========================================================= */

class Atmosphere {
  constructor(canvas) {
    this.canvas = canvas;
    this.context = canvas.getContext("2d", {
      alpha: true,
    });

    if (!this.context) return;

    this.artwork = canvas.parentElement;

    this.width = 0;
    this.height = 0;
    this.time = 0;

    this.visible = true;
    this.running = false;
    this.lastFrame = 0;
    this.animationId = null;

    this.pointer = {
      x: 0,
      y: 0,
      targetX: 0,
      targetY: 0,
    };

    this.particles = Array.from({ length: 60 }, (_, index) => ({
      x: this.random(index * 7 + 2),
      y: this.random(index * 13 + 9),
      size: this.random(index * 17 + 3) * 1.3 + 0.2,
      opacity: this.random(index * 19 + 4) * 0.42,
      speed: this.random(index * 29 + 7) * 0.45 + 0.1,
    }));

    this.frame = this.frame.bind(this);

    this.resize();
    this.bindEvents();
    this.syncAnimation();
  }

  random(seed) {
    const value = Math.sin(seed * 127.1) * 43758.5453;
    return value - Math.floor(value);
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();

    this.width = rect.width;
    this.height = rect.height;

    const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.25);

    this.canvas.width = Math.round(this.width * pixelRatio);
    this.canvas.height = Math.round(this.height * pixelRatio);

    this.context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);

    this.draw();
  }

  bindEvents() {
    if ("ResizeObserver" in window) {
      this.resizeObserver = new ResizeObserver(() => {
        this.resize();
      });

      this.resizeObserver.observe(this.canvas);
    } else {
      window.addEventListener("resize", () => this.resize());
    }

    if ("IntersectionObserver" in window) {
      this.visibilityObserver = new IntersectionObserver((entries) => {
        this.visible = entries[0].isIntersecting;
        this.syncAnimation();
      });

      this.visibilityObserver.observe(this.canvas);
    }

    document.addEventListener("visibilitychange", () => {
      this.syncAnimation();
    });

    reducedMotion.addEventListener("change", () => {
      this.syncAnimation();
    });

    window.addEventListener(
      "pointermove",
      (event) => {
        if (
          reducedMotion.matches ||
          event.pointerType !== "mouse" ||
          !this.visible
        ) {
          return;
        }

        this.pointer.targetX = event.clientX / window.innerWidth - 0.5;

        this.pointer.targetY = event.clientY / window.innerHeight - 0.5;

        this.artwork.style.setProperty(
          "--parallax-x",
          `${this.pointer.targetX * 20}px`,
        );

        this.artwork.style.setProperty(
          "--parallax-y",
          `${this.pointer.targetY * 16}px`,
        );
      },
      { passive: true },
    );

    this.themeObserver = new MutationObserver(() => {
      this.draw();
    });

    this.themeObserver.observe(root, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
  }

  syncAnimation() {
    const shouldRun =
      this.visible && !document.hidden && !reducedMotion.matches;

    if (shouldRun && !this.running) {
      this.running = true;
      this.lastFrame = 0;
      this.animationId = requestAnimationFrame(this.frame);
    } else if (!shouldRun) {
      this.running = false;

      if (this.animationId !== null) {
        cancelAnimationFrame(this.animationId);
      }

      this.draw();
    }
  }

  frame(timestamp) {
    if (!this.running) return;

    // Cap artwork at approximately 30 FPS.
    const elapsed = timestamp - this.lastFrame;

    if (elapsed >= 50) {
      this.time += Math.min(elapsed, 60) * 0.00024;
      this.lastFrame = timestamp;

      this.pointer.x += (this.pointer.targetX - this.pointer.x) * 0.045;

      this.pointer.y += (this.pointer.targetY - this.pointer.y) * 0.045;

      this.draw();
    }

    this.animationId = requestAnimationFrame(this.frame);
  }

  draw() {
    if (!this.width || !this.height) return;

    const ctx = this.context;
    const w = this.width;
    const h = this.height;

    const dark = root.dataset.theme !== "light";

    ctx.clearRect(0, 0, w, h);

    ctx.save();

    ctx.translate(this.pointer.x * 15, this.pointer.y * 12);

    this.drawGlow(dark);
    this.drawParticles(dark);
    this.drawOrbitalLines(dark);

    // Three distinct layers create depth and overlap.
    this.drawRibbon({
      centerX: 0.59,
      centerY: 0.49,
      radiusX: 0.33,
      radiusY: 0.28,
      rotation: -0.54,
      phase: 0.6,
      thickness: 0.074,
      lines: w < 650 ? 25 : 40,
      opacity: 0.45,
      dark,
    });

    this.drawRibbon({
      centerX: 0.59,
      centerY: 0.48,
      radiusX: 0.295,
      radiusY: 0.32,
      rotation: 0.62,
      phase: 2.3,
      thickness: 0.065,
      lines: w < 650 ? 27 : 42,
      opacity: 0.58,
      dark,
    });

    this.drawRibbon({
      centerX: 0.585,
      centerY: 0.5,
      radiusX: 0.39,
      radiusY: 0.19,
      rotation: -0.29,
      phase: 4.2,
      thickness: 0.075,
      lines: w < 650 ? 34 : 52,
      opacity: 0.85,
      dark,
    });

    this.drawFlowingVeil(dark);
    this.drawHighlights(dark);

    ctx.restore();
  }

  drawGlow(dark) {
    const ctx = this.context;
    const w = this.width;
    const h = this.height;

    const x = w * 0.6;
    const y = h * 0.46;

    const gradient = ctx.createRadialGradient(x, y, 0, x, y, w * 0.42);

    if (dark) {
      gradient.addColorStop(0, "rgba(178,188,207,.08)");
      gradient.addColorStop(0.48, "rgba(153,163,184,.055)");
      gradient.addColorStop(1, "rgba(120,130,150,0)");
    } else {
      gradient.addColorStop(0, "rgba(255,255,255,.65)");
      gradient.addColorStop(0.55, "rgba(100,108,128,.08)");
      gradient.addColorStop(1, "rgba(100,108,128,0)");
    }

    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, w, h);
  }

  drawOrbitalLines(dark) {
    const ctx = this.context;
    const w = this.width;
    const h = this.height;

    ctx.save();

    ctx.translate(w * 0.59, h * 0.49);

    for (let index = 0; index < 5; index++) {
      const rotation =
        -0.7 + index * 0.31 + Math.sin(this.time + index) * 0.025;

      ctx.beginPath();

      ctx.ellipse(
        0,
        0,
        w * (0.3 + index * 0.013),
        h * (0.22 + index * 0.018),
        rotation,
        0,
        Math.PI * 2,
      );

      ctx.strokeStyle = dark
        ? `rgba(220,225,236,${0.055 + index * 0.008})`
        : `rgba(56,62,74,${0.06 + index * 0.008})`;

      ctx.lineWidth = 0.7;
      ctx.stroke();
    }

    ctx.restore();
  }

  drawRibbon(options) {
    const ctx = this.context;

    const {
      centerX,
      centerY,
      radiusX,
      radiusY,
      rotation,
      phase,
      thickness,
      lines,
      opacity,
      dark,
    } = options;

    const w = this.width;
    const h = this.height;
    const t = this.time;

    const samples = w < 650 ? 85 : 125;

    ctx.save();

    ctx.translate(centerX * w, centerY * h);

    ctx.rotate(rotation + Math.sin(t * 0.45 + phase) * 0.035);

    ctx.globalCompositeOperation = dark ? "lighter" : "source-over";

    for (let line = 0; line < lines; line++) {
      const progress = line / Math.max(1, lines - 1);
      const strip = progress - 0.5;

      const edge = Math.abs(strip) * 2;

      const centerLight = Math.pow(Math.max(0, 1 - edge), 1.5);

      const ridge = Math.exp(-Math.pow((progress - 0.72) * 12, 2));

      const alpha = (0.025 + centerLight * 0.19 + ridge * 0.3) * opacity;

      const gradient = ctx.createLinearGradient(
        -w * radiusX,
        -h * radiusY,
        w * radiusX,
        h * radiusY,
      );

      if (dark) {
        gradient.addColorStop(0, `rgba(94,102,122,${alpha * 0.15})`);

        gradient.addColorStop(0.23, `rgba(199,204,218,${alpha * 0.75})`);

        gradient.addColorStop(0.45, `rgba(248,249,255,${alpha * 1.4})`);

        gradient.addColorStop(0.62, `rgba(102,111,131,${alpha * 0.4})`);

        gradient.addColorStop(0.82, `rgba(238,242,255,${alpha * 1.35})`);

        gradient.addColorStop(1, `rgba(142,151,168,${alpha * 0.15})`);
      } else {
        gradient.addColorStop(0, `rgba(75,81,98,${alpha * 0.12})`);

        gradient.addColorStop(0.32, `rgba(43,49,64,${alpha * 0.95})`);

        gradient.addColorStop(0.56, `rgba(137,143,156,${alpha * 0.65})`);

        gradient.addColorStop(0.82, `rgba(48,54,67,${alpha})`);

        gradient.addColorStop(1, `rgba(105,112,129,${alpha * 0.1})`);
      }

      ctx.beginPath();

      for (let sample = 0; sample <= samples; sample++) {
        const angle = (sample / samples) * Math.PI * 2;

        const twist =
          Math.sin(angle * 3 + phase + t * 0.9) * 0.065 +
          Math.cos(angle * 2 - phase + t * 0.52) * 0.038;

        const fold = Math.cos(angle * 2 + phase + t * 0.55);

        const spread = strip * thickness * (0.45 + 0.55 * Math.abs(fold));

        const radius = 1 + twist + strip * 0.11;

        const x =
          Math.cos(angle) * radiusX * w * radius +
          Math.cos(angle + phase) * spread * w;

        const y =
          Math.sin(angle) * radiusY * h * radius +
          Math.sin(angle * 2 + phase + t * 0.5) * h * 0.055 +
          Math.sin(angle + t * 0.35) * spread * h +
          strip * h * 0.05 * fold;

        if (sample === 0) {
          ctx.moveTo(x, y);
        } else {
          ctx.lineTo(x, y);
        }
      }

      ctx.closePath();

      ctx.lineWidth = 0.45 + centerLight * 0.55 + ridge * 0.6;

      ctx.strokeStyle = gradient;
      ctx.stroke();
    }

    ctx.restore();
  }

  drawFlowingVeil(dark) {
    const ctx = this.context;
    const w = this.width;
    const h = this.height;
    const t = this.time;

    const lines = w < 650 ? 20 : 32;

    ctx.save();

    ctx.globalCompositeOperation = dark ? "lighter" : "source-over";

    for (let line = 0; line < lines; line++) {
      const progress = line / lines;
      const offset = progress - 0.5;

      const opacity = Math.pow(Math.sin(progress * Math.PI), 2) * 0.085;

      const gradient = ctx.createLinearGradient(w * 0.08, 0, w, 0);

      const color = dark ? "224,229,241" : "52,61,79";

      gradient.addColorStop(0, `rgba(${color},0)`);
      gradient.addColorStop(0.25, `rgba(${color},${opacity * 0.3})`);
      gradient.addColorStop(0.6, `rgba(${color},${opacity})`);
      gradient.addColorStop(0.8, `rgba(${color},${opacity * 0.5})`);
      gradient.addColorStop(1, `rgba(${color},0)`);

      ctx.beginPath();

      for (let sample = 0; sample <= 110; sample++) {
        const u = sample / 110;
        const x = u * w;

        const y =
          h * 0.56 +
          Math.sin(u * 7.5 + t * 0.6 + offset * 2) * h * 0.1 +
          Math.cos(u * 13 - t * 0.75) * h * 0.04 +
          offset * h * 0.16 * Math.sin(u * Math.PI * 2 + 0.7);

        if (sample === 0) {
          ctx.moveTo(x, y);
        } else {
          ctx.lineTo(x, y);
        }
      }

      ctx.lineWidth = 0.7;
      ctx.strokeStyle = gradient;
      ctx.stroke();
    }

    ctx.restore();
  }

  drawParticles(dark) {
    const ctx = this.context;
    const w = this.width;
    const h = this.height;

    this.particles.forEach((particle, index) => {
      const drift = Math.sin(this.time * particle.speed + index) * 8;

      const x = particle.x * w + drift;
      const y = particle.y * h + drift * 0.6;

      const alpha =
        particle.opacity * (0.65 + Math.sin(this.time + index) * 0.3);

      ctx.beginPath();

      ctx.arc(x, y, particle.size, 0, Math.PI * 2);

      ctx.fillStyle = dark
        ? `rgba(230,235,247,${alpha})`
        : `rgba(60,66,80,${alpha * 0.65})`;

      ctx.fill();
    });
  }

  drawHighlights(dark) {
    const ctx = this.context;
    const w = this.width;
    const h = this.height;

    const lights = [
      [0.76, 0.31, 0.14, 0.16],
      [0.43, 0.49, 0.11, 0.11],
      [0.67, 0.68, 0.12, 0.12],
    ];

    ctx.save();

    if (dark) {
      ctx.globalCompositeOperation = "lighter";
    }

    lights.forEach(([x, y, size, opacity], index) => {
      const drift = Math.sin(this.time * 0.8 + index) * 0.015;

      const cx = (x + drift) * w;
      const cy = (y + drift * 0.5) * h;

      const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, w * size);

      if (dark) {
        gradient.addColorStop(0, `rgba(235,240,255,${opacity})`);

        gradient.addColorStop(0.35, `rgba(190,200,220,${opacity * 0.55})`);

        gradient.addColorStop(1, "rgba(160,175,205,0)");
      } else {
        gradient.addColorStop(0, `rgba(255,255,255,${opacity})`);

        gradient.addColorStop(0.4, `rgba(120,130,150,${opacity * 0.45})`);

        gradient.addColorStop(1, "rgba(100,110,130,0)");
      }

      ctx.beginPath();

      ctx.arc(cx, cy, w * size, 0, Math.PI * 2);

      ctx.fillStyle = gradient;
      ctx.fill();
    });

    ctx.restore();
  }
}

/* =========================================================
   APPLICATION INITIALIZATION
   ========================================================= */

function initializeControls() {
  // Refresh weather
  $("refreshButton").addEventListener("click", () => {
    loadWeather();
  });

  // Temperature units
  $("celsius").addEventListener("click", () => {
    setUnit("C");
  });

  $("fahrenheit").addEventListener("click", () => {
    setUnit("F");
  });

  // Hourly forecast navigation
  $("hourlyPrev").addEventListener("click", () => {
    scrollHours(-1);
  });

  $("hourlyNext").addEventListener("click", () => {
    scrollHours(1);
  });

  $("hourlyForecast").addEventListener("scroll", updateHourlyControls, {
    passive: true,
  });

  // Initial button state
  updateUnitButtons();
  updateHourlyControls();
}

/* =========================================================
   START ATMOS
   ========================================================= */

function initializeAtmos() {
  initializeTheme();
  initializeSearch();
  initializeNavigation();
  initializeReveals();
  initializeControls();

  // Start the atmospheric canvas animation.
  const canvas = $("atmosphereCanvas");

  if (canvas) {
    new Atmosphere(canvas);
  }

  // Load the saved location's weather.
  loadWeather();

  // Keep the local clock synchronized.
  setInterval(updateClock, 30000);
}

/* =========================================================
   DOM READY
   ========================================================= */

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initializeAtmos, {
    once: true,
  });
} else {
  initializeAtmos();
}
