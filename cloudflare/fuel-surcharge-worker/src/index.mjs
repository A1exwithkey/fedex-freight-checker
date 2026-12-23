const EIA_URL =
  "https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx?f=W&n=PET&s=EER_EPJK_PF4_RGC_DPG";
const EIA_XLS_URL =
  "https://www.eia.gov/dnav/pet/hist_xls/EER_EPJK_PF4_RGC_DPGw.xls";
const EIA_SOURCE_KEY = "EER_EPJK_PF4_RGC_DPG";
const EIA_XLS_TITLE =
  "Weekly U.S. Gulf Coast Kerosene-Type Jet Fuel Spot Price FOB (Dollars per Gallon)";
const MAX_XLS_BYTES = 1024 * 1024;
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

const END_OF_CHAIN = 0xfffffffe;
const FREE_SECTOR = 0xffffffff;
const EXCEL_1900_EPOCH_MS = Date.UTC(1899, 11, 30);

function decodeRk(rk) {
  let value;
  if ((rk & 2) !== 0) {
    value = rk >> 2;
  } else {
    const buf = new ArrayBuffer(8);
    const dv = new DataView(buf);
    dv.setUint32(0, 0, true);
    dv.setUint32(4, rk & 0xfffffffc, true);
    value = dv.getFloat64(0, true);
  }
  return (rk & 1) !== 0 ? value / 100 : value;
}

function excelSerialToIsoDate(serial, datemode) {
  if (!Number.isFinite(serial)) return null;
  const adjusted = datemode === 1 ? serial + 1462 : serial;
  if (adjusted < 61) return null;
  const dt = new Date(EXCEL_1900_EPOCH_MS + Math.round(adjusted) * 86400000);
  if (Number.isNaN(dt.getTime())) return null;
  return {
    iso: dt.toISOString().slice(0, 10),
    utcDay: dt.getUTCDay(),
  };
}

function extractWorkbookStream(bytes) {
  if (bytes.byteLength < 512) throw new Error("Invalid EIA XLS workbook");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0xe011cfd0 || view.getUint32(4, true) !== 0xe11ab1a1) {
    throw new Error("Invalid EIA XLS workbook");
  }
  const sectorShift = view.getUint16(30, true);
  const miniSectorShift = view.getUint16(32, true);
  if (sectorShift !== 9 && sectorShift !== 12) {
    throw new Error("Unsupported OLE2 sector size");
  }
  const sectorSize = 1 << sectorShift;
  const miniSectorSize = 1 << miniSectorShift;
  const numFatSectors = view.getUint32(44, true);
  const firstDirSector = view.getUint32(48, true);
  const miniStreamCutoff = view.getUint32(56, true);
  const firstMiniFatSector = view.getUint32(60, true);
  const numMiniFatSectors = view.getUint32(64, true);
  const firstDifatSector = view.getUint32(68, true);
  const numDifatSectors = view.getUint32(72, true);

  const sectorOffset = (sec) => (sec + 1) * sectorSize;
  const readSectorSlice = (sec) => {
    const start = sectorOffset(sec);
    const end = start + sectorSize;
    if (start < 0 || end > bytes.byteLength) {
      throw new Error("OLE2 sector out of range");
    }
    return bytes.subarray(start, end);
  };

  const difat = [];
  for (let i = 0; i < 109 && difat.length < numFatSectors; i += 1) {
    const sec = view.getUint32(76 + i * 4, true);
    if (sec !== FREE_SECTOR && sec !== END_OF_CHAIN) difat.push(sec);
  }
  let difatSec = firstDifatSector;
  let difatSteps = 0;
  const entriesPerDifat = sectorSize / 4 - 1;
  while (
    difat.length < numFatSectors &&
    difatSec < 0xfffffff8 &&
    difatSteps < numDifatSectors
  ) {
    const slice = readSectorSlice(difatSec);
    const dv = new DataView(slice.buffer, slice.byteOffset, slice.byteLength);
    for (let i = 0; i < entriesPerDifat && difat.length < numFatSectors; i += 1) {
      const sec = dv.getUint32(i * 4, true);
      if (sec !== FREE_SECTOR && sec !== END_OF_CHAIN) difat.push(sec);
    }
    difatSec = dv.getUint32(entriesPerDifat * 4, true);
    difatSteps += 1;
  }

  const fat = new Uint32Array(difat.length * (sectorSize / 4));
  let fatPos = 0;
  for (const sec of difat) {
    const slice = readSectorSlice(sec);
    const dv = new DataView(slice.buffer, slice.byteOffset, slice.byteLength);
    for (let i = 0; i < sectorSize / 4; i += 1) {
      fat[fatPos++] = dv.getUint32(i * 4, true);
    }
  }

  const readChain = (startSec, sizeLimit = Infinity) => {
    const chunks = [];
    const seen = new Set();
    let sec = startSec;
    let total = 0;
    while (sec < 0xfffffff8 && total < sizeLimit) {
      if (seen.has(sec) || sec >= fat.length) {
        throw new Error("Corrupt OLE2 FAT chain");
      }
      seen.add(sec);
      const slice = readSectorSlice(sec);
      chunks.push(slice);
      total += slice.byteLength;
      sec = fat[sec];
    }
    const outLen = Number.isFinite(sizeLimit) ? Math.min(sizeLimit, total) : total;
    const out = new Uint8Array(outLen);
    let offset = 0;
    for (const chunk of chunks) {
      const copyLen = Math.min(chunk.byteLength, outLen - offset);
      if (copyLen <= 0) break;
      out.set(chunk.subarray(0, copyLen), offset);
      offset += copyLen;
    }
    return out;
  };

  const dirBytes = readChain(firstDirSector);
  const dirView = new DataView(dirBytes.buffer, dirBytes.byteOffset, dirBytes.byteLength);
  let rootEntry = null;
  let workbookEntry = null;
  for (let off = 0; off + 128 <= dirBytes.byteLength; off += 128) {
    const objType = dirBytes[off + 66];
    const nameLen = dirView.getUint16(off + 64, true);
    if (objType === 0 || nameLen < 2 || nameLen > 64) continue;
    let name = "";
    for (let i = 0; i < nameLen - 2; i += 2) {
      name += String.fromCharCode(dirView.getUint16(off + i, true));
    }
    const entry = {
      name,
      objType,
      startSec: dirView.getUint32(off + 116, true),
      size: dirView.getUint32(off + 120, true),
    };
    if (objType === 5 && !rootEntry) rootEntry = entry;
    if (objType === 2 && (name === "Workbook" || name === "Book")) {
      workbookEntry = entry;
    }
  }
  if (!workbookEntry || workbookEntry.size === 0) {
    throw new Error("Workbook stream missing from EIA XLS");
  }
  if (workbookEntry.size >= miniStreamCutoff) {
    return readChain(workbookEntry.startSec, workbookEntry.size);
  }
  if (!rootEntry || numMiniFatSectors === 0) {
    throw new Error("OLE2 mini-stream unavailable");
  }
  const miniStream = readChain(rootEntry.startSec, rootEntry.size);
  const miniFatBytes = readChain(firstMiniFatSector, numMiniFatSectors * sectorSize);
  const miniFatView = new DataView(
    miniFatBytes.buffer,
    miniFatBytes.byteOffset,
    miniFatBytes.byteLength
  );
  const miniFatCount = Math.floor(miniFatBytes.byteLength / 4);
  const out = new Uint8Array(workbookEntry.size);
  let outOff = 0;
  let sec = workbookEntry.startSec;
  const seen = new Set();
  while (sec < 0xfffffff8 && outOff < workbookEntry.size) {
    if (seen.has(sec) || sec >= miniFatCount) {
      throw new Error("Corrupt OLE2 MiniFAT chain");
    }
    seen.add(sec);
    const start = sec * miniSectorSize;
    const copyLen = Math.min(miniSectorSize, workbookEntry.size - outOff);
    out.set(miniStream.subarray(start, start + copyLen), outOff);
    outOff += copyLen;
    sec = miniFatView.getUint32(sec * 4, true);
  }
  return out;
}

function parseSstRecords(chunks) {
  let chunkIdx = 0;
  let pos = 0;
  const advance = () => {
    while (chunkIdx < chunks.length && pos >= chunks[chunkIdx].byteLength) {
      chunkIdx += 1;
      pos = 0;
    }
    if (chunkIdx >= chunks.length) throw new Error("Unexpected end of BIFF8 SST");
  };
  const readU8 = () => {
    advance();
    return chunks[chunkIdx][pos++];
  };
  const readU16 = () => {
    const lo = readU8();
    const hi = readU8();
    return lo | (hi << 8);
  };
  const readU32 = () => {
    const b0 = readU8();
    const b1 = readU8();
    const b2 = readU8();
    const b3 = readU8();
    return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
  };
  const skipBytes = (count) => {
    let remaining = count;
    while (remaining > 0) {
      advance();
      const take = Math.min(remaining, chunks[chunkIdx].byteLength - pos);
      pos += take;
      remaining -= take;
    }
  };

  readU32(); // total string occurrences
  const uniqueCount = readU32();
  const strings = [];
  for (let i = 0; i < uniqueCount; i += 1) {
    const charCount = readU16();
    const flags = readU8();
    let isUtf16 = Boolean(flags & 0x01);
    const richRuns = flags & 0x08 ? readU16() : 0;
    const extBytes = flags & 0x04 ? readU32() : 0;
    let charsLeft = charCount;
    let text = "";
    while (charsLeft > 0) {
      if (pos >= chunks[chunkIdx].byteLength) {
        advance();
        isUtf16 = Boolean(chunks[chunkIdx][pos++] & 0x01);
      }
      const charSize = isUtf16 ? 2 : 1;
      const availChars = Math.floor((chunks[chunkIdx].byteLength - pos) / charSize);
      const take = Math.min(charsLeft, availChars);
      if (take <= 0) throw new Error("Invalid BIFF8 SST string boundary");
      for (let j = 0; j < take; j += 1) {
        if (isUtf16) {
          const code = chunks[chunkIdx][pos] | (chunks[chunkIdx][pos + 1] << 8);
          pos += 2;
          text += String.fromCharCode(code);
        } else {
          text += String.fromCharCode(chunks[chunkIdx][pos++]);
        }
      }
      charsLeft -= take;
    }
    if (richRuns > 0) skipBytes(richRuns * 4);
    if (extBytes > 0) skipBytes(extBytes);
    strings.push(text);
  }
  return strings;
}

export function parseEiaWorkbook(arrayBuffer) {
  const bytes =
    arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
  const stream = extractWorkbookStream(bytes);
  const view = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);

  let datemode = 0;
  let sst = [];
  let targetBofOffset = null;
  let offset = 0;
  while (offset + 4 <= stream.byteLength) {
    const recId = view.getUint16(offset, true);
    const recLen = view.getUint16(offset + 2, true);
    const bodyStart = offset + 4;
    const nextOffset = bodyStart + recLen;
    if (nextOffset > stream.byteLength) throw new Error("Truncated BIFF8 record");

    if (recId === 0x0022 && recLen >= 2) {
      datemode = view.getUint16(bodyStart, true);
    } else if (recId === 0x0085 && recLen >= 8) {
      const bofOffset = view.getUint32(bodyStart, true);
      const nameLen = stream[bodyStart + 6];
      const nameFlags = stream[bodyStart + 7];
      const isUtf16 = Boolean(nameFlags & 0x01);
      let name = "";
      for (let i = 0; i < nameLen; i += 1) {
        const idx = bodyStart + 8 + i * (isUtf16 ? 2 : 1);
        const code = isUtf16 ? view.getUint16(idx, true) : stream[idx];
        name += String.fromCharCode(code);
      }
      if (name === "Data 1") targetBofOffset = bofOffset;
    } else if (recId === 0x00fc) {
      const chunks = [stream.subarray(bodyStart, nextOffset)];
      let scan = nextOffset;
      while (scan + 4 <= stream.byteLength && view.getUint16(scan, true) === 0x003c) {
        const contLen = view.getUint16(scan + 2, true);
        chunks.push(stream.subarray(scan + 4, scan + 4 + contLen));
        scan += 4 + contLen;
      }
      sst = parseSstRecords(chunks);
      offset = scan;
      continue;
    } else if (recId === 0x000a) {
      break;
    }
    offset = nextOffset;
  }

  if (targetBofOffset === null || targetBofOffset + 4 > stream.byteLength) {
    throw new Error("Invalid EIA XLS workbook");
  }
  if (view.getUint16(targetBofOffset, true) !== 0x0809) {
    throw new Error("Invalid EIA XLS sheet BOF");
  }

  const rows = new Map();
  let maxRow = -1;
  let maxCol = -1;
  const setCell = (r, c, cell) => {
    if (!rows.has(r)) rows.set(r, new Map());
    rows.get(r).set(c, cell);
    if (r > maxRow) maxRow = r;
    if (c > maxCol) maxCol = c;
  };

  offset = targetBofOffset;
  while (offset + 4 <= stream.byteLength) {
    const recId = view.getUint16(offset, true);
    const recLen = view.getUint16(offset + 2, true);
    const bodyStart = offset + 4;
    const nextOffset = bodyStart + recLen;
    if (nextOffset > stream.byteLength) throw new Error("Truncated BIFF8 sheet record");

    if (recId === 0x00fd && recLen >= 10) {
      const r = view.getUint16(bodyStart, true);
      const c = view.getUint16(bodyStart + 2, true);
      const sstIdx = view.getUint32(bodyStart + 6, true);
      setCell(r, c, { type: "str", value: sst[sstIdx] ?? "" });
    } else if (recId === 0x0204 && recLen >= 9) {
      const r = view.getUint16(bodyStart, true);
      const c = view.getUint16(bodyStart + 2, true);
      const charCount = view.getUint16(bodyStart + 6, true);
      const isUtf16 = Boolean(stream[bodyStart + 8] & 0x01);
      let text = "";
      for (let i = 0; i < charCount; i += 1) {
        const idx = bodyStart + 9 + i * (isUtf16 ? 2 : 1);
        text += String.fromCharCode(isUtf16 ? view.getUint16(idx, true) : stream[idx]);
      }
      setCell(r, c, { type: "str", value: text });
    } else if (recId === 0x0203 && recLen >= 14) {
      const r = view.getUint16(bodyStart, true);
      const c = view.getUint16(bodyStart + 2, true);
      setCell(r, c, { type: "num", value: view.getFloat64(bodyStart + 6, true) });
    } else if (recId === 0x027e && recLen >= 10) {
      const r = view.getUint16(bodyStart, true);
      const c = view.getUint16(bodyStart + 2, true);
      setCell(r, c, { type: "num", value: decodeRk(view.getUint32(bodyStart + 6, true)) });
    } else if (recId === 0x00bd && recLen >= 12) {
      const r = view.getUint16(bodyStart, true);
      const firstCol = view.getUint16(bodyStart + 2, true);
      const lastCol = view.getUint16(nextOffset - 2, true);
      for (let col = firstCol, off = bodyStart + 4; col <= lastCol && off + 6 <= nextOffset - 2; col += 1, off += 6) {
        setCell(r, col, { type: "num", value: decodeRk(view.getUint32(off + 2, true)) });
      }
    } else if (recId === 0x000a) {
      break;
    }
    offset = nextOffset;
  }

  const cellVal = (r, c) => rows.get(r)?.get(c);
  const titleNorm = String(cellVal(2, 1)?.value ?? "").trim().replace(/\s+/g, " ");
  if (
    maxCol !== 1 ||
    maxRow < 3 ||
    cellVal(1, 0)?.value !== "Sourcekey" ||
    cellVal(1, 1)?.value !== EIA_SOURCE_KEY ||
    cellVal(2, 0)?.value !== "Date" ||
    titleNorm !== EIA_XLS_TITLE
  ) {
    throw new Error("Unexpected EIA XLS series, frequency or units");
  }

  const prices = [];
  for (let r = 3; r <= maxRow; r += 1) {
    const dateCell = cellVal(r, 0);
    const priceCell = cellVal(r, 1);
    if (!dateCell || !priceCell || dateCell.type !== "num" || priceCell.type !== "num") {
      throw new Error("Unexpected EIA XLS row format");
    }
    const parsedDate = excelSerialToIsoDate(dateCell.value, datemode);
    const price = priceCell.value;
    if (
      !parsedDate ||
      parsedDate.utcDay !== 5 ||
      !Number.isFinite(price) ||
      price <= 0 ||
      (prices.length && parsedDate.iso <= prices[prices.length - 1].week_end_date)
    ) {
      throw new Error("Invalid EIA XLS observation date, order or price");
    }
    prices.push({
      week_end_date: parsedDate.iso,
      usgc_price_usd_per_gallon: price,
    });
  }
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

async function fetchEiaWorkbook() {
  const response = await fetch(EIA_XLS_URL, {
    headers: {
      "user-agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/125.0 Safari/537.36",
      "accept-language": "en-US,en;q=0.9",
    },
    cf: { cacheTtl: 0, cacheEverything: false },
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) {
    throw new Error(`Official EIA workbook fetch failed with HTTP ${response.status}`);
  }
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > MAX_XLS_BYTES) {
    throw new Error("EIA workbook exceeds download limit");
  }
  return {
    buffer,
    status: response.status,
    content_type: response.headers.get("content-type") || "",
  };
}

async function loadEiaObservations() {
  let htmlError;
  try {
    const eia = await fetchEiaHtml();
    const prices = parseEiaWeeklyPrices(eia.html);
    if (!prices.length) {
      throw new Error("No EIA weekly observations in HTML");
    }
    return {
      prices,
      sourceUrl: EIA_URL,
      status: eia.status,
      content_type: eia.content_type,
    };
  } catch (error) {
    htmlError = error;
  }
  try {
    const xls = await fetchEiaWorkbook();
    const prices = parseEiaWorkbook(xls.buffer);
    return {
      prices,
      sourceUrl: EIA_XLS_URL,
      status: xls.status,
      content_type: xls.content_type,
    };
  } catch (xlsError) {
    throw new Error(
      `EIA HTML failed: ${htmlError?.message || htmlError}; official weekly XLS failed: ${xlsError?.message || xlsError}`
    );
  }
}

function buildPayload(eia, bufferRate) {
  const { prices, sourceUrl } = eia;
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
      eia_weekly_usgc_jet_fuel: sourceUrl,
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
    payload = buildPayload(await loadEiaObservations(), bufferRate);
  } catch (error) {
    logFuelUpdate("error", {
      msg: "eia_fetch_or_parse_failed",
      error: String(error?.message || error),
    });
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
