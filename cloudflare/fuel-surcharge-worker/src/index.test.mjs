import assert from "node:assert/strict";
import { test } from "node:test";
import worker, { parseEiaWorkbook } from "./index.mjs";

const base = "https://worker.test";
const EIA_XLS_URL =
  "https://www.eia.gov/dnav/pet/hist_xls/EER_EPJK_PF4_RGC_DPGw.xls";
const EIA_TITLE =
  "Weekly U.S. Gulf Coast Kerosene-Type Jet Fuel Spot Price FOB (Dollars per Gallon)";
const eia = (day, price) =>
  `<tr><td class='B6'>&nbsp;&nbsp;2026-Nov</td><td class='B5'>11/${day}&nbsp;</td><td class='B3'>${price}&nbsp;</td></tr>`;
const env = { MANUAL_CHECK_TOKEN: "test" };

function buildBiff8Record(id, payload) {
  const out = new Uint8Array(4 + payload.byteLength);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, id, true);
  dv.setUint16(2, payload.byteLength, true);
  out.set(payload, 4);
  return out;
}

function concatBytes(parts) {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const part of parts) {
    out.set(part, off);
    off += part.byteLength;
  }
  return out;
}

function buildTestXls({
  sourceKey = "EER_EPJK_PF4_RGC_DPG",
  title = EIA_TITLE,
  rows = [[46346, 4.028]],
} = {}) {
  const strings = ["Back to Contents", "Data 1", "Sourcekey", sourceKey, "Date", title];
  const sstParts = [];
  const sstHdr = new Uint8Array(8);
  const sstDv = new DataView(sstHdr.buffer);
  sstDv.setUint32(0, strings.length, true);
  sstDv.setUint32(4, strings.length, true);
  sstParts.push(sstHdr);
  for (const text of strings) {
    const buf = new Uint8Array(3 + text.length);
    const dv = new DataView(buf.buffer);
    dv.setUint16(0, text.length, true);
    buf[2] = 0; // Latin-1
    for (let i = 0; i < text.length; i += 1) buf[3 + i] = text.charCodeAt(i);
    sstParts.push(buf);
  }

  const bof = buildBiff8Record(0x0809, new Uint8Array(16));
  const eof = buildBiff8Record(0x000a, new Uint8Array(0));
  const sstRec = buildBiff8Record(0x00fc, concatBytes(sstParts));
  const sheetName = "Data 1";
  const bsPayload = new Uint8Array(8 + sheetName.length);
  bsPayload[6] = sheetName.length;
  bsPayload[7] = 0;
  for (let i = 0; i < sheetName.length; i += 1) bsPayload[8 + i] = sheetName.charCodeAt(i);
  const bsRec = buildBiff8Record(0x0085, bsPayload);
  const globalsLen = bof.byteLength + bsRec.byteLength + sstRec.byteLength + eof.byteLength;
  new DataView(bsRec.buffer).setUint32(4, globalsLen, true);

  const labelSst = (r, c, idx) => {
    const p = new Uint8Array(10);
    const dv = new DataView(p.buffer);
    dv.setUint16(0, r, true);
    dv.setUint16(2, c, true);
    dv.setUint32(6, idx, true);
    return buildBiff8Record(0x00fd, p);
  };
  const numCell = (r, c, val) => {
    const p = new Uint8Array(14);
    const dv = new DataView(p.buffer);
    dv.setUint16(0, r, true);
    dv.setUint16(2, c, true);
    dv.setFloat64(6, val, true);
    return buildBiff8Record(0x0203, p);
  };

  const sheetRecords = [
    bof,
    labelSst(0, 0, 0),
    labelSst(0, 1, 1),
    labelSst(1, 0, 2),
    labelSst(1, 1, 3),
    labelSst(2, 0, 4),
    labelSst(2, 1, 5),
    ...rows.flatMap(([serial, price], i) => [numCell(3 + i, 0, serial), numCell(3 + i, 1, price)]),
    eof,
  ];
  const rawWorkbook = concatBytes([bof, bsRec, sstRec, eof, ...sheetRecords]);
  // Pad workbook stream to >= 4096 bytes so it uses regular OLE2 FAT sectors
  const workbookSize = Math.max(4096, rawWorkbook.byteLength);
  const wbSectors = Math.ceil(workbookSize / 512);
  // Layout: header (0), FAT (sec 0), Directory (sec 1), Workbook (sec 2..2+wbSectors-1)
  const totalSectors = 2 + wbSectors;
  const file = new Uint8Array((1 + totalSectors) * 512);
  const hv = new DataView(file.buffer);
  hv.setUint32(0, 0xe011cfd0, true);
  hv.setUint32(4, 0xe11ab1a1, true);
  hv.setUint16(24, 0x003e, true);
  hv.setUint16(26, 0x0003, true);
  hv.setUint16(28, 0xfffe, true);
  hv.setUint16(30, 9, true);
  hv.setUint16(32, 6, true);
  hv.setUint32(44, 1, true); // 1 FAT sector
  hv.setUint32(48, 1, true); // first dir sector = 1
  hv.setUint32(56, 4096, true);
  hv.setUint32(60, 0xfffffffe, true);
  hv.setUint32(68, 0xfffffffe, true);
  for (let i = 0; i < 109; i += 1) hv.setUint32(76 + i * 4, i === 0 ? 0 : 0xffffffff, true);

  // FAT sector (sec 0 -> byte 512)
  const fatView = new DataView(file.buffer, 512, 512);
  for (let i = 0; i < 128; i += 1) fatView.setUint32(i * 4, 0xffffffff, true);
  fatView.setUint32(0, 0xfffffffd, true); // FAT sector marker
  fatView.setUint32(4, 0xfffffffe, true); // Directory end-of-chain
  for (let i = 0; i < wbSectors; i += 1) {
    fatView.setUint32((2 + i) * 4, i + 1 < wbSectors ? 2 + i + 1 : 0xfffffffe, true);
  }

  // Directory sector (sec 1 -> byte 1024): entry 0 = Root Entry, entry 1 = Workbook
  const writeDirEntry = (index, name, type, startSec, size) => {
    const off = 1024 + index * 128;
    const dv = new DataView(file.buffer, off, 128);
    for (let i = 0; i < name.length; i += 1) dv.setUint16(i * 2, name.charCodeAt(i), true);
    dv.setUint16(64, (name.length + 1) * 2, true);
    file[off + 66] = type;
    dv.setUint32(116, startSec, true);
    dv.setUint32(120, size, true);
  };
  writeDirEntry(0, "Root Entry", 5, 0xfffffffe, 0);
  writeDirEntry(1, "Workbook", 2, 2, workbookSize);

  file.set(rawWorkbook, 1536);
  return file.buffer;
}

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

test("EIA HTML 403 falls back to official weekly XLS workbook and caches OK result", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-01T04:00:00Z") });
  const originalCaches = globalThis.caches;
  let cached;
  globalThis.caches = {
    default: {
      async match() { return cached?.clone(); },
      async put(_key, response) { cached = response; },
    },
  };
  t.after(() => { globalThis.caches = originalCaches; });
  const xlsBytes = buildTestXls({ rows: [[46346, 4.028]] });
  const network = t.mock.method(globalThis, "fetch", async (url) => {
    const target = String(url);
    if (target.includes("LeafHandler.ashx")) {
      return new Response("Forbidden", { status: 403 });
    }
    assert.equal(target, EIA_XLS_URL);
    return new Response(xlsBytes, {
      status: 200,
      headers: { "content-type": "application/vnd.ms-excel" },
    });
  });

  const payload = await (await worker.fetch(new Request(base + "/fuel-current"), env)).json();
  assert.equal(payload.status, "OK");
  assert.equal(payload.sources.eia_weekly_usgc_jet_fuel, EIA_XLS_URL);
  assert.equal(payload.fedex_apply_week.start_date, "2026-11-30");
  assert.equal(payload.fedex_apply_week.end_date, "2026-12-06");
  assert.equal(payload.fedex_fuel_rate_percent, 48.5);
  assert.equal(payload.tool_fuel_rate_percent, 51.5);
  assert.equal(payload.cache_status, "REFRESHED");

  const hit = await (await worker.fetch(new Request(base + "/fuel-current"), env)).json();
  assert.equal(hit.cache_status, "HIT");
  assert.equal(network.mock.callCount(), 2);
});

test("EIA XLS parser rejects wrong series, title, non-Friday date, and invalid prices", async (t) => {
  assert.deepEqual(parseEiaWorkbook(buildTestXls({ rows: [[46346, 4.028]] })), [
    { week_end_date: "2026-11-20", usgc_price_usd_per_gallon: 4.028 },
  ]);
  assert.throws(
    () => parseEiaWorkbook(buildTestXls({ sourceKey: "OTHER_SERIES" })),
    /series, frequency or units/
  );
  assert.throws(
    () => parseEiaWorkbook(buildTestXls({ title: EIA_TITLE.replace("Weekly", "Monthly") })),
    /series, frequency or units/
  );
  assert.throws(
    () => parseEiaWorkbook(buildTestXls({ rows: [[46347, 4.028]] })),
    /date, order or price/
  );
  assert.throws(
    () => parseEiaWorkbook(buildTestXls({ rows: [[46346, 0]] })),
    /date, order or price/
  );

  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-01T04:00:00Z") });
  const originalCaches = globalThis.caches;
  globalThis.caches = {
    default: {
      async match() { return null; },
      async put() { assert.fail("Invalid XLS must never be cached"); },
    },
  };
  t.after(() => { globalThis.caches = originalCaches; });
  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url).includes("LeafHandler.ashx")) return new Response("Forbidden", { status: 403 });
    return new Response(buildTestXls({ sourceKey: "WRONG" }), { status: 200 });
  });
  const failed = await (await worker.fetch(new Request(base + "/fuel-current"), env)).json();
  assert.equal(failed.status, "NEED_REVIEW");
});
