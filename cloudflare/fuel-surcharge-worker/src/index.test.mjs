import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "./index.mjs";

const base = "https://worker.test";
const eia = (day, price) =>
  `<tr><td class='B6'>&nbsp;&nbsp;2026-Nov</td><td class='B5'>11/${day}&nbsp;</td><td class='B3'>${price}&nbsp;</td></tr>`;
const env = { GITHUB_TOKEN: "test", MANUAL_CHECK_TOKEN: "test" };

async function scheduled() {
  let pending;
  await worker.scheduled({ cron: "0 0 * * 1" }, env, {
    waitUntil(promise) { pending = promise; }
  });
  await pending;
}

test("scheduled current week publishes once and skips an unchanged config", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-01T04:00:00Z") });
  let config = { default_exchange_rate: 6.5, fuel_effective_label: "2026-11-23 至 2026-11-29" };
  let writes = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const host = new URL(url).hostname;
    if (host === "www.eia.gov") return new Response(eia("20", 4.028));
    assert.equal(host, "api.github.com");
    if (options.method === "PUT") {
      writes += 1;
      const body = JSON.parse(options.body);
      assert.equal(body.sha, "previous");
      config = JSON.parse(Buffer.from(body.content, "base64").toString("utf8"));
      return Response.json({ commit: { sha: "fixture" } });
    }
    return Response.json({ content: Buffer.from(JSON.stringify(config)).toString("base64"), sha: "previous" });
  });
  await scheduled();
  config.fuel_effective_label = "2026-11-23 至 2026-11-29";
  config.default_fuel_rate = 0.50;
  await scheduled();
  assert.equal(writes, 1);
  assert.equal(config.fuel_schedule.at(-1).start_date, "2026-11-30");
  assert.equal(config.fuel_schedule.at(-1).end_date, "2026-12-06");
  assert.equal(config.default_exchange_rate, 6.5);
});

test("stale and failed source reads never publish or use a notification host", async (t) => {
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
  await scheduled();
  failure = true;
  await scheduled();
});

test("management routes fail closed and retired routes return 404", async (t) => {
  const network = t.mock.method(globalThis, "fetch", () => {
    assert.fail("No outbound request expected");
  });
  for (const path of ["/telegram", "/set-telegram-webhook", "/telegram-webhook-info"]) {
    assert.equal((await worker.fetch(new Request(base + path), env)).status, 404);
  }
  const publish = base + "/publish-fuel-config";
  assert.equal((await worker.fetch(new Request(publish), env)).status, 405);
  assert.equal((await worker.fetch(new Request(publish, { method: "POST" }), {})).status, 401);
  assert.equal((await worker.fetch(new Request(publish, { method: "POST" }), env)).status, 401);
  assert.equal(network.mock.callCount(), 0);
});
