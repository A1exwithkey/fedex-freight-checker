const EIA_URL =
  "https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx?f=W&n=PET&s=EER_EPJK_PF4_RGC_DPG";
const FEDEX_TABLE_URL =
  "https://www.fedex.com/content/dam/fedex/international/rates/fedex-fuel-table-may-2026-apac.pdf";
const FEDEX_TABLE_EFFECTIVE = "Effective May 18, 2026";
const DEFAULT_BUFFER_RATE = 0.03;
const FUEL_CACHE_URL = "https://fedex-fuel-surcharge-checker.internal/fuel-current-cache-v3";
const FUEL_CACHE_TTL_SECONDS = 60 * 60 * 6;
const DEFAULT_GITHUB_OWNER = "A1exwithkey";
const DEFAULT_GITHUB_REPO = "fedex-freight-checker";
const DEFAULT_GITHUB_BRANCH = "main";
const RATE_CONFIG_PATH = "vercel_app/data/rate_config.json";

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

function base64EncodeUtf8(text) {
  let binary = "";
  const bytes = new TextEncoder().encode(text);
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  return btoa(binary);
}

function base64DecodeUtf8(text) {
  const binary = atob(String(text || "").replace(/\s/g, ""));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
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

async function githubRequest(env, path, options = {}) {
  const owner = env.GITHUB_OWNER || DEFAULT_GITHUB_OWNER;
  const repo = env.GITHUB_REPO || DEFAULT_GITHUB_REPO;
  const url = `https://api.github.com/repos/${owner}/${repo}${path}`;
  const response = await fetch(url, {
    signal: AbortSignal.timeout(15000),
    ...options,
    headers: {
      "accept": "application/vnd.github+json",
      "authorization": `Bearer ${env.GITHUB_TOKEN}`,
      "content-type": "application/json",
      "user-agent": "fedex-fuel-surcharge-worker",
      "x-github-api-version": "2022-11-28",
      ...(options.headers || {}),
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`GitHub API HTTP ${response.status}`);
  }
  return body;
}

function buildRateConfigFromPayload(currentConfig, payload) {
  const nextFuelItem = {
    start_date: payload.fedex_apply_week.start_date,
    end_date: payload.fedex_apply_week.end_date,
    label: payload.fedex_apply_week.label,
    fedex_fuel_rate: Number((payload.fedex_fuel_rate_percent / 100).toFixed(6)),
    fuel_buffer_rate: Number((payload.fuel_buffer_percent / 100).toFixed(6)),
    default_fuel_rate: Number((payload.tool_fuel_rate_percent / 100).toFixed(6)),
  };
  const existingSchedule = Array.isArray(currentConfig.fuel_schedule)
    ? currentConfig.fuel_schedule
    : [];
  const fuelSchedule = [
    ...existingSchedule.filter((item) => item.start_date !== nextFuelItem.start_date),
    nextFuelItem,
  ]
    .sort((a, b) => String(a.start_date).localeCompare(String(b.start_date)))
    .slice(-4);

  return {
    ...currentConfig,
    web_version: todayInBeijing(),
    fuel_effective_label: nextFuelItem.label,
    fedex_fuel_rate: nextFuelItem.fedex_fuel_rate,
    fuel_buffer_rate: nextFuelItem.fuel_buffer_rate,
    default_fuel_rate: nextFuelItem.default_fuel_rate,
    fuel_schedule: fuelSchedule,
    fuel_update_method: "Auto updated by Cloudflare Worker from EIA weekly USGC price and FedEx fuel table.",
    updated_at: todayInBeijing(),
  };
}

function fuelConfigChanged(currentConfig, nextConfig) {
  // An already staged week is authoritative even if legacy root fields lag.
  const published = currentConfig.fuel_schedule?.find(item => item.label === nextConfig.fuel_effective_label);
  const next = nextConfig.fuel_schedule.find(item => item.label === nextConfig.fuel_effective_label);
  if (published && next && Object.keys(next).every(key => next[key] === published[key])) return false;
  const currentSchedule = JSON.stringify(currentConfig.fuel_schedule || []);
  const nextSchedule = JSON.stringify(nextConfig.fuel_schedule || []);
  return (
    currentConfig.fuel_effective_label !== nextConfig.fuel_effective_label ||
    Number(currentConfig.fedex_fuel_rate) !== Number(nextConfig.fedex_fuel_rate) ||
    Number(currentConfig.default_fuel_rate) !== Number(nextConfig.default_fuel_rate) ||
    currentSchedule !== nextSchedule
  );
}

function validatePublishableFuelPayload(payload) {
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

async function publishFuelConfigIfChanged(env, payload) {
  const validationError = validatePublishableFuelPayload(payload);
  if (validationError) {
    return { status: "SKIPPED", reason: validationError };
  }
  if (!env.GITHUB_TOKEN) {
    return { status: "SKIPPED", reason: "GITHUB_TOKEN is not configured." };
  }

  const branch = env.GITHUB_BRANCH || DEFAULT_GITHUB_BRANCH;
  try {
    const currentFile = await githubRequest(
      env,
      `/contents/${RATE_CONFIG_PATH}?ref=${encodeURIComponent(branch)}`
    );
    const currentConfig = JSON.parse(base64DecodeUtf8(currentFile.content));
    const currentStart = String(currentConfig.fuel_effective_label || "").slice(0, 10);
    if (currentStart > payload.fedex_apply_week.start_date) {
      return { status: "SKIPPED", reason: "Refusing to replace a newer fuel week." };
    }
    const nextConfig = buildRateConfigFromPayload(currentConfig, payload);
    if (!fuelConfigChanged(currentConfig, nextConfig)) {
      return { status: "UNCHANGED", reason: "rate_config.json already has current fuel values." };
    }

    const nextText = `${JSON.stringify(nextConfig, null, 2)}\n`;
    const updatedFile = await githubRequest(env, `/contents/${RATE_CONFIG_PATH}`, {
      method: "PUT",
      body: JSON.stringify({
        message: `Update FedEx fuel surcharge ${nextConfig.fuel_effective_label}`,
        content: base64EncodeUtf8(nextText),
        sha: currentFile.sha,
        branch,
      }),
    });
    return {
      status: "UPDATED",
      path: RATE_CONFIG_PATH,
      branch,
      commit_sha: updatedFile.commit?.sha || "",
      html_url: updatedFile.commit?.html_url || "",
    };
  } catch (error) {
    return { status: "ERROR", reason: String(error?.message || error) };
  }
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
  return validatePublishableFuelPayload(payload) ||
    payload.fedex_apply_week.end_date < todayInBeijing()
    ? null : { ...payload, cache_status: "HIT" };
}

async function writeCachedFuelPayload(payload) {
  if (!globalThis.caches?.default || validatePublishableFuelPayload(payload)) return null;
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

async function publishFuelPayload(request, env) {
  if (request.method !== "POST") return methodNotAllowed();
  if (!authorized(request, env)) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }
  const payload = await runCheck(env);
  payload.github_update = await publishFuelConfigIfChanged(env, payload);
  await writeCachedFuelPayload(payload);
  logFuelUpdate(payload.github_update?.status === "ERROR" ? "error" : "info", {
    msg: "manual_publish_finished",
    fuel_status: payload.status,
    fuel_week: payload.fedex_apply_week?.label || null,
    fedex_fuel_rate_percent: payload.fedex_fuel_rate_percent ?? null,
    tool_fuel_rate_percent: payload.tool_fuel_rate_percent ?? null,
    github_update_status: payload.github_update?.status || null,
    github_update_reason: payload.github_update?.reason || null,
    commit_sha: payload.github_update?.commit_sha || null,
  });
  return jsonResponse(payload, payload.github_update.status === "ERROR" ? 502
    : payload.github_update.status === "SKIPPED" ? 409 : 200);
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
    if (url.pathname === "/publish-fuel-config") {
      return publishFuelPayload(request, env);
    }
    if (url.pathname !== "/") return jsonResponse({ error: "Not found." }, 404);

    return jsonResponse({
      service: "fedex-fuel-surcharge-checker",
      method: "EIA weekly USGC price + FedEx official fuel table",
      manual_test: "GET /check (Bearer authentication)",
      fuel_current: "/fuel-current",
      refresh_fuel_current: "POST /refresh-fuel-current (Bearer authentication)",
      publish_fuel_config: "POST /publish-fuel-config (Bearer authentication)",
      schedule: "Monday 08:00, 10:00 and 12:00 Asia/Shanghai",
    });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      (async () => {
        try {
          const payload = await runCheck(env);
          payload.github_update = await publishFuelConfigIfChanged(env, payload);
          await writeCachedFuelPayload(payload);
          logFuelUpdate(["ERROR", "SKIPPED"].includes(payload.github_update.status) ? "error" : "info", {
            msg: "scheduled_publish_finished",
            cron: event?.cron || null,
            fuel_status: payload.status,
            fuel_week: payload.fedex_apply_week?.label || null,
            fedex_fuel_rate_percent: payload.fedex_fuel_rate_percent ?? null,
            tool_fuel_rate_percent: payload.tool_fuel_rate_percent ?? null,
            github_update_status: payload.github_update?.status || null,
            github_update_reason: payload.github_update?.reason || null,
            fuel_error: payload.fetch_error || null,
            commit_sha: payload.github_update?.commit_sha || null,
          });
        } catch (error) {
          const message = String(error?.message || error);
          logFuelUpdate("error", {
            msg: "scheduled_publish_failed",
            cron: event?.cron || null,
            error: message,
          });
          throw error;
        }
      })()
    );
  },
};
