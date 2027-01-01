import type { AliasRow } from "./types";

export type DhlTariff = {
  asOf: string;
  demandFreeUntil: string;
  zones: Record<string, number>;
  parcelRows: { weight: number; prices: number[] }[];
  perKgBands: { min: number; max: number; perKg: number[] }[];
  promotions: { countries: string[]; perKg: number; bands: (number | null)[][] }[];
};

export type DhlFuelWeek = { start: string; end: string; rate: number };

export type DhlFuelSchedule = {
  source: string;
  scope: string;
  fuel_buffer_rate: number;
  weeks: DhlFuelWeek[];
};

export type DhlQuote = {
  zone: number | null;
  weight: number | null;
  base: number | null;
  special: { perKg: number; weight: number; base: number } | null;
};

export type CarrierEstimate = {
  usd: number | null;
  base: number | null;
  fuel: number | null;
  demand: number | null;
  buffer: number | null;
  total: number | null;
  baseNote: string;
};

const DHL_ALIASES: Record<string, string> = {
  "美国其他地区": "美国",
  "美国西部": "美国",
  usa: "美国",
  us: "美国",
  "united states": "美国",
  uk: "英国",
  "united kingdom": "英国",
  "united kingdom (great britain)": "英国",
  "香港": "中国香港特别行政区",
  "中国香港": "中国香港特别行政区",
  "澳门": "中国澳门特别行政区",
  "中国澳门": "中国澳门特别行政区",
  "台湾": "中国台湾地区",
  "中国台湾": "中国台湾地区",
  "阿联酋": "阿拉伯联合酋长国",
  "捷克": "捷克共和国",
  "澳洲": "澳大利亚",
};

export function resolveDhlName(
  zones: Record<string, number>,
  value: string,
  match: AliasRow | null
): string {
  for (const label of [value, match?.canonical_country_region, match?.alias]) {
    if (!label) continue;
    const words = label.match(/\p{Script=Han}+(?:[·・]\p{Script=Han}+)*/gu) ?? [];
    for (const candidate of [label, ...words]) {
      const key = candidate.trim();
      const name = DHL_ALIASES[key.toLowerCase()] ?? key;
      if (Object.hasOwn(zones, name)) return name;
    }
    if (match?.demand_region_code === "US_PR" && /\b\d{5}-\d{5}\b/.test(label)) {
      return "美国";
    }
  }
  return "";
}

export function quoteDhl(tariff: DhlTariff, destination: string, chargeableKg: number): DhlQuote {
  const zone = Object.hasOwn(tariff.zones, destination) ? tariff.zones[destination] : null;
  if (zone === null || !Number.isFinite(chargeableKg) || chargeableKg <= 0 || chargeableKg > 3000) {
    return { zone, weight: null, base: null, special: null };
  }

  const weight = chargeableKg <= 30 ? Math.ceil(chargeableKg * 2) / 2 : Math.ceil(chargeableKg);
  const band = tariff.perKgBands.find(({ min, max }) => weight >= min && weight <= max);
  const unitRate = band?.perKg[zone - 1];
  const base = weight <= 30
    ? tariff.parcelRows.find((row) => row.weight === weight)?.prices[zone - 1]
    : unitRate === undefined
      ? undefined
      : Number((unitRate * weight).toFixed(2));

  const promotion = tariff.promotions.find(({ countries, bands }) => {
    const minKg = bands[0]?.[0];
    return countries.includes(destination) && typeof minKg === "number" && chargeableKg >= minKg;
  });
  const specialWeight = Math.ceil(chargeableKg);
  const special = promotion
    ? {
        perKg: promotion.perKg,
        weight: specialWeight,
        base: Number((specialWeight * promotion.perKg).toFixed(2)),
      }
    : null;
  return { zone, weight, base: base ?? null, special };
}

export function currentDhlFuel(weeks: DhlFuelWeek[], asOfDate: string): DhlFuelWeek | undefined {
  return weeks.find((week) => week.start <= asOfDate && asOfDate <= week.end);
}

export function calculateDhlEstimate(
  base: number | null,
  demand: number | null,
  fuelRate: number,
  markup: number,
  exchangeRate: number,
  baseNote: string
): CarrierEstimate {
  const subtotal = base === null || demand === null ? null : base + demand;
  const fuel = subtotal !== null && Number.isFinite(fuelRate) && fuelRate >= 0 ? subtotal * fuelRate : null;
  const beforeMarkup = subtotal !== null && fuel !== null ? subtotal + fuel : null;
  const buffer = beforeMarkup !== null && Number.isFinite(markup) && markup >= 1
    ? beforeMarkup * (markup - 1)
    : null;
  const total = beforeMarkup !== null && buffer !== null ? beforeMarkup + buffer : null;
  const usd = total !== null && Number.isFinite(exchangeRate) && exchangeRate > 0
    ? total / exchangeRate
    : null;
  return { usd, base, fuel, demand, buffer, total, baseNote };
}
