const EIA_URL =
  "https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx?f=W&n=PET&s=EER_EPJK_PF4_RGC_DPG";
const FEDEX_TABLE_URL =
  "https://www.fedex.com/content/dam/fedex/international/rates/fedex-fuel-table-may-2026-apac.pdf";
const FEDEX_TABLE_EFFECTIVE = "Effective May 18, 2026";
const DEFAULT_BUFFER_RATE = 0.03;
const FUEL_CACHE_URL = "https://fedex-fuel-surcharge-checker.internal/fuel-current-cache-v3";
const FUEL_CACHE_TTL_SECONDS = 60 * 60 * 6;
const MONTHS = {
  Jan: 1,
  Feb: 2,
  Mar: 3,
  Apr: 4,
  May: 5,
  Jun: 6,
  Jul: 7,
  Aug: 8,
  Sep: 9,
  Oct: 10,
  Nov: 11,
  Dec: 12,
};

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

function logFuelUpdate(level, data) {
  const log = level === "error" ? console.error : console.log;
  log(JSON.stringify({
    level,
    service: "fedex-fuel-surcharge-checker",
    ...data,
  }));
}

function cacheableJsonResponse(data) {
  return jsonResponse(data, 200, {
    "cache-control": `public, max-age=${FUEL_CACHE_TTL_SECONDS}`,
  });
}

function fedexFuelTable() {
  const rows = [
    { min_usd: 1.69, max_usd: 1.89, surcharge_percent: 32.0 },
    { min_usd: 1.89, max_usd: 2.09, surcharge_percent: 32.25 },
  ];
  let price = 2.09;
  let surcharge = 32.5;
  while (price < 4.97) {
    rows.push({
      min_usd: Number(price.toFixed(2)),
      max_usd: Number((price + 0.03).toFixed(2)),
      surcharge_percent: Number(surcharge.toFixed(2)),
    });
    price = Number((price + 0.03).toFixed(2));
    surcharge = Number((surcharge + 0.25).toFixed(2));
  }
  return rows;
}

function parseEiaWeeklyPrices(html) {
  const prices = [];
  const rowPattern =
    /<td class='B6'>&nbsp;&nbsp;(\d{4})-([A-Za-z]{3})<\/td>([\s\S]*?)<\/tr>/g;
  const pairPattern =
    /<td class='B5'>(\d{2})\/(\d{2})&nbsp;<\/td>\s*<td class='B3'>(\d+(?:\.\d+)?)&nbsp;/g;
  for (const rowMatch of html.matchAll(rowPattern)) {
    const year = Number(rowMatch[1]);
    const month = MONTHS[rowMatch[2]];
    if (!month) continue;
    for (const pairMatch of rowMatch[3].matchAll(pairPattern)) {
      const mm = Number(pairMatch[1]);
      const dd = Number(pairMatch[2]);
      if (mm !== month) continue;
      prices.push({
        week_end_date: `${year}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`,
        usgc_price_usd_per_gallon: Number(pairMatch[3]),
      });
    }
  }
  prices.sort((a, b) => a.week_end_date.localeCompare(b.week_end_date));
  return prices;
}

function lookupSurcharge(price, table) {
  return (
    table.find((row) => row.min_usd <= price && price < row.max_usd) || null
  );
}

function addDays(date, days) {
  const next = new Date(date.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function isoDate(date) {
  return date.toISOString().slice(0, 10);
}

function todayInBeijing() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function fedexApplyWeek(eiaWeekEndDate) {
  const endDate = new Date(`${eiaWeekEndDate}T00:00:00Z`);
  const day = endDate.getUTCDay();
  let daysUntilMonday = (8 - day) % 7;
  if (daysUntilMonday === 0) daysUntilMonday = 7;
  const start = addDays(endDate, daysUntilMonday + 7);
  const end = addDays(start, 6);
  return {
    start_date: isoDate(start),
    end_date: isoDate(end),
    label: `${isoDate(start)} 至 ${isoDate(end)}`,
  };
}

async function fetchEiaHtml() {
  const response = await fetch(EIA_URL, {
    headers: {
      "user-agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/125.0 Safari/537.36",
      "accept-language": "en-US,en;q=0.9",
    },
    cf: { cacheTtl: 0, cacheEverything: false },
    signal: AbortSignal.timeout(15000),
  });
  const html = await response.text();
  if (!response.ok) {
    throw new Error(`EIA fetch failed with HTTP ${response.status}`);
  }
  return { html, status: response.status, content_type: response.headers.get("content-type") || "" };
}

function buildPayload(eia, bufferRate) {
  const prices = parseEiaWeeklyPrices(eia.html);
  const today = todayInBeijing();
  const eligiblePrices = prices.filter(
    (price) => fedexApplyWeek(price.week_end_date).start_date <= today
  );
  const latest = eligiblePrices.length ? eligiblePrices[eligiblePrices.length - 1] : null;
  const newest = prices.length ? prices[prices.length - 1] : null;
  const table = fedexFuelTable();
  const matched = latest
    ? lookupSurcharge(latest.usgc_price_usd_per_gallon, table)
    : null;
  const applyWeek = latest ? fedexApplyWeek(latest.week_end_date) : null;
  const stale = applyWeek && applyWeek.end_date < today;
  const status = latest && matched && !stale ? "OK" : "NEED_REVIEW";
  return {
    checked_at_utc: new Date().toISOString(),
    method: "eia-weekly-usgc-plus-fedex-fuel-table",
    status,
    sources: {
      eia_weekly_usgc_jet_fuel: EIA_URL,
      fedex_fuel_table: FEDEX_TABLE_URL,
      fedex_fuel_table_effective: FEDEX_TABLE_EFFECTIVE,
    },
    eia_fetch: {
      status: eia.status,
      content_type: eia.content_type,
    },
    latest_eia_price: latest,
    newest_eia_price: newest,
    fedex_apply_week: applyWeek,
    matched_fedex_table_row: matched,
    fedex_fuel_rate_percent: matched ? matched.surcharge_percent : null,
    fuel_buffer_percent: bufferRate * 100,
    tool_fuel_rate_percent: matched
      ? matched.surcharge_percent + bufferRate * 100
      : null,
    recent_eia_prices: prices.slice(-6),
    note:
      status === "OK"
        ? "FedEx applies a two-week lag. The current effective EIA week price is matched to the FedEx trigger table."
        : stale
          ? "The latest eligible EIA observation does not cover the current Beijing week."
          : "Could not match latest EIA price to the FedEx fuel table.",
  };
}

function authorized(request, env) {
  return Boolean(env.MANUAL_CHECK_TOKEN &&
    request.headers.get("authorization") === `Bearer ${env.MANUAL_CHECK_TOKEN}`);
}

async function runCheck(env) {
  const bufferRate = Number(env.FUEL_BUFFER_RATE || DEFAULT_BUFFER_RATE);
  let payload;
  try {
    payload = buildPayload(await fetchEiaHtml(), bufferRate);
  } catch (error) {
    payload = {
      checked_at_utc: new Date().toISOString(),
      method: "eia-weekly-usgc-plus-fedex-fuel-table",
      status: "NEED_REVIEW",
      sources: {
        eia_weekly_usgc_jet_fuel: EIA_URL,
        fedex_fuel_table: FEDEX_TABLE_URL,
        fedex_fuel_table_effective: FEDEX_TABLE_EFFECTIVE,
      },
      fetch_error: String(error?.message || error),
      note: "EIA fetch or parsing failed.",
    };
  }
  return payload;
}

function validateFuelPayload(payload) {
  if (payload.status !== "OK") return payload.note || "Fuel check status is not OK.";
  if (!payload.fedex_apply_week?.label) return "FedEx apply week is missing.";
  if (!Number.isFinite(payload.fedex_fuel_rate_percent)) return "FedEx fuel rate is missing.";
  if (!Number.isFinite(payload.fuel_buffer_percent) || payload.fuel_buffer_percent < 0) {
    return "Fuel buffer is invalid.";
  }
  if (!Number.isFinite(payload.tool_fuel_rate_percent)) return "Tool fuel rate is missing.";
  if (payload.fedex_fuel_rate_percent <= 0 || payload.fedex_fuel_rate_percent > 100) {
    return "FedEx fuel rate is outside expected range.";
  }
  if (payload.tool_fuel_rate_percent <= 0 || payload.tool_fuel_rate_percent > 100) {
    return "Tool fuel rate is outside expected range.";
  }
  if (Math.abs(payload.fedex_fuel_rate_percent + payload.fuel_buffer_percent - payload.tool_fuel_rate_percent) > 0.0001) {
    return "Fuel rates are inconsistent.";
  }
  return "";
}

function publicFuelPayload(payload) {
  return {
    checked_at_utc: payload.checked_at_utc,
    cache_status: payload.cache_status || "",
    status: payload.status,
    method: payload.method,
    sources: payload.sources,
    latest_eia_price: payload.latest_eia_price || null,
    fedex_apply_week: payload.fedex_apply_week || null,
    matched_fedex_table_row: payload.matched_fedex_table_row || null,
    fedex_fuel_rate_percent: payload.fedex_fuel_rate_percent ?? null,
    fuel_buffer_percent: payload.fuel_buffer_percent ?? null,
    tool_fuel_rate_percent: payload.tool_fuel_rate_percent ?? null,
    note: payload.note || "",
  };
}

async function readCachedFuelPayload() {
  if (!globalThis.caches?.default) return null;
  const response = await caches.default.match(new Request(FUEL_CACHE_URL));
  if (!response) return null;
  const payload = await response.json();
  return validateFuelPayload(payload) ||
    payload.fedex_apply_week.end_date < todayInBeijing()
    ? null : { ...payload, cache_status: "HIT" };
}

async function writeCachedFuelPayload(payload) {
  if (!globalThis.caches?.default || validateFuelPayload(payload)) return null;
  const publicPayload = {
    ...publicFuelPayload(payload),
    cache_status: "REFRESHED",
  };
  try {
    await caches.default.put(new Request(FUEL_CACHE_URL), cacheableJsonResponse(publicPayload));
  } catch {
    logFuelUpdate("error", { msg: "fuel_cache_write_failed" });
    return null;
  }
  return publicPayload;
}

async function currentFuelPayload(env) {
  const cached = await readCachedFuelPayload();
  if (cached) return cached;
  const payload = await runCheck(env);
  return (await writeCachedFuelPayload(payload)) || {
    ...publicFuelPayload(payload),
    cache_status: "MISS_RECOMPUTED",
  };
}

async function refreshFuelPayload(request, env) {
  if (request.method !== "POST") return methodNotAllowed();
  if (!authorized(request, env)) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }
  const payload = await runCheck(env);
  return jsonResponse((await writeCachedFuelPayload(payload)) || publicFuelPayload(payload));
}

function methodNotAllowed() {
  return jsonResponse({ error: "Use POST." }, 405, { allow: "POST" });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/check") {
      if (!authorized(request, env)) {
        return jsonResponse({ error: "Unauthorized" }, 401);
      }
      return jsonResponse(await runCheck(env));
    }
    if (url.pathname === "/fuel-current") {
      return jsonResponse(await currentFuelPayload(env));
    }
    if (url.pathname === "/refresh-fuel-current") {
      return refreshFuelPayload(request, env);
    }
    if (url.pathname !== "/") return jsonResponse({ error: "Not found." }, 404);

    return jsonResponse({
      service: "fedex-fuel-surcharge-checker",
      method: "EIA weekly USGC price + FedEx official fuel table",
      manual_test: "GET /check (Bearer authentication)",
      fuel_current: "/fuel-current",
      refresh_fuel_current: "POST /refresh-fuel-current (Bearer authentication)",
    });
  },
};
