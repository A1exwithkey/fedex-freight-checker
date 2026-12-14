import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "./index.mjs";

const base = "https://worker.test";
const eia = (day, price) =>
  `<tr><td class='B6'>&nbsp;&nbsp;2026-Nov</td><td class='B5'>11/${day}&nbsp;</td><td class='B3'>${price}&nbsp;</td></tr>`;
const env = { MANUAL_CHECK_TOKEN: "test" };

test("public check and authenticated cache refresh never call GitHub", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-01T04:00:00Z") });
  const originalCaches = globalThis.caches;
  let cached;
  globalThis.caches = {
    default: {
      async match() { return cached?.clone(); },
      async put(_key, response) { cached = response; }
    }
  };
  t.after(() => { globalThis.caches = originalCaches; });
  const network = t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(new URL(url).hostname, "www.eia.gov");
    return new Response(eia("20", 4.028));
  });
  const current = new Request(base + "/fuel-current");
  const payload = await (await worker.fetch(current, {})).json();
  assert.equal(payload.status, "OK");
  assert.equal(payload.fedex_apply_week.start_date, "2026-11-30");
  assert.equal(payload.fedex_apply_week.end_date, "2026-12-06");
  assert.equal((await (await worker.fetch(current, {})).json()).cache_status, "HIT");
  const refresh = new Request(base + "/refresh-fuel-current", {
    method: "POST", headers: { authorization: "Bearer test" }
  });
  assert.equal((await (await worker.fetch(refresh, env)).json()).cache_status, "REFRESHED");
  assert.equal(network.mock.callCount(), 2);
  assert.equal(worker.scheduled, undefined);
});

test("stale and failed source reads never update the cache", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-01T04:00:00Z") });
  let failure = false;
  const originalCaches = globalThis.caches;
  globalThis.caches = {
    default: {
      async match() {
        return Response.json({
          status: "OK", fedex_fuel_rate_percent: 48.5, fuel_buffer_percent: 3, tool_fuel_rate_percent: 51.5,
          fedex_apply_week: { label: "2026-11-23 至 2026-11-29", end_date: "2026-11-29" }
        });
      },
      async put() { assert.fail("Expired or failed results must never be cached"); }
    }
  };
  t.after(() => { globalThis.caches = originalCaches; });
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(new URL(url).hostname, "www.eia.gov");
    return failure ? new Response("", { status: 503 }) : new Response(eia("13", 4.028));
  });
  const response = await worker.fetch(new Request(base + "/fuel-current"), env);
  const payload = await response.json();
  assert.equal(payload.status, "NEED_REVIEW");
  assert.equal(payload.fedex_apply_week.end_date, "2026-11-29");
  failure = true;
  const failed = await (await worker.fetch(new Request(base + "/fuel-current"), env)).json();
  assert.equal(failed.status, "NEED_REVIEW");
});

test("management routes fail closed and retired routes return 404", async (t) => {
  const network = t.mock.method(globalThis, "fetch", () => {
    assert.fail("No outbound request expected");
  });
  for (const path of ["/telegram", "/set-telegram-webhook", "/telegram-webhook-info"]) {
    assert.equal((await worker.fetch(new Request(base + path), env)).status, 404);
  }
  const publish = base + "/publish-fuel-config";
  assert.equal((await worker.fetch(new Request(publish), env)).status, 404);
  assert.equal((await worker.fetch(new Request(publish, {
    method: "POST", headers: { authorization: "Bearer test" }
  }), env)).status, 404);
  assert.equal((await worker.fetch(new Request(base + "/refresh-fuel-current", { method: "POST" }), env)).status, 401);
  assert.equal(network.mock.callCount(), 0);
});
