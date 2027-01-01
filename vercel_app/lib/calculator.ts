import type {
  AliasRow,
  FedExData,
  FixedRateRow,
  PerKgRateRow,
  QuoteInput,
  QuoteResult,
  ServiceType
} from "./types";
import { seasonalRateFor } from "./seasonal-surcharge";

export const DEFAULT_MARKUP = 1.1;
export const DEFAULT_EXCHANGE_RATE = 6.5;
export const DEFAULT_COUNTRY_LABEL = "United States - Other Areas (美国其他地区)";
export const DEFAULT_SERVICE_TYPE: ServiceType = "IP";

export function normalizeAlias(value: string): string {
  return value.trim().toLowerCase();
}

export function dropdownOptions(data: FedExData): string[] {
  return data.country_alias
    .filter((row) => row.match_note === "Dropdown display label")
    .map((row) => row.alias);
}

export function lookupCountry(countryInput: string, aliases: AliasRow[]): AliasRow | null {
  const key = normalizeAlias(countryInput);
  if (!key) {
    return null;
  }
  const matches = aliases.filter((row) => row.alias_normalized === key);
  const declaredDefault = matches.find((row) => row.match_note.startsWith("Manual default:"));
  if (declaredDefault) return declaredDefault;

  const first = matches[0];
  return first && matches.every((row) =>
    row.ip_zone === first.ip_zone &&
    (row.ie_zone ?? row.ip_zone) === (first.ie_zone ?? first.ip_zone) &&
    row.canonical_country_region === first.canonical_country_region
  ) ? first : null;
}

function numeric(value: number | string | null | undefined): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function calculateBase(
  weightKg: number,
  zone: string,
  fixedRates: FixedRateRow[],
  perKgRates: PerKgRateRow[]
): Pick<QuoteResult, "baseCny" | "rateType" | "lookupWeight" | "perKgRateCny" | "baseFreightNote"> {
  if (!Number.isFinite(weightKg) || weightKg <= 0) {
    return {
      baseCny: null,
      rateType: "Need Review",
      lookupWeight: null,
      perKgRateCny: null,
      baseFreightNote: "请输入大于 0 的实际重量"
    };
  }
  if (!zone || zone === "Need Review") {
    return {
      baseCny: null,
      rateType: "Need Review",
      lookupWeight: null,
      perKgRateCny: null,
      baseFreightNote: "Zone 未匹配"
    };
  }

  if (weightKg <= 20.5) {
    const lookupWeight = Math.ceil(weightKg * 2) / 2;
    const matched = fixedRates.find(
      (row) => Number(row.weight_kg) === lookupWeight && String(row.zone) === zone
    );
    if (!matched) {
      return {
        baseCny: null,
        rateType: "Need Review",
        lookupWeight,
        perKgRateCny: null,
        baseFreightNote: `查表重量 ${lookupWeight.toFixed(2)}kg 未匹配`
      };
    }
    return {
      baseCny: Number(matched.base_rate_cny),
      rateType: "Fixed 0.5-20.5kg",
      lookupWeight,
      perKgRateCny: null,
      baseFreightNote: `查表重量 ${lookupWeight.toFixed(2)}kg`
    };
  }

  const lookupWeight = Math.ceil(weightKg);
  const matched = perKgRates.find(
    (row) =>
      Number(row.min_kg) <= lookupWeight &&
      Number(row.max_kg) >= lookupWeight &&
      String(row.zone) === zone
  );
  if (!matched) {
    return {
      baseCny: null,
      rateType: "Need Review",
      lookupWeight,
      perKgRateCny: null,
      baseFreightNote: `查表重量 ${lookupWeight.toFixed(2)} kg 未落在协议费率档位，请人工复核`
    };
  }
  const perKgRate = Number(matched.rate_cny_per_kg);
  return {
    baseCny: lookupWeight * perKgRate,
    rateType: "Per kg 21kg+",
    lookupWeight,
    perKgRateCny: perKgRate,
    baseFreightNote: `${perKgRate.toFixed(2)} CNY/kg × ${lookupWeight.toFixed(2)}kg`
  };
}

export function calculateQuote(data: FedExData, input: QuoteInput): QuoteResult {
  const serviceRates = data.rates[input.serviceType];
  const serviceLabel = serviceRates?.label ?? input.serviceType;
  const country = lookupCountry(input.countryInput, data.country_alias);
  if (!country || !serviceRates) {
    return {
      status: "Need Review",
      serviceType: input.serviceType,
      serviceLabel,
      matchedCountry: "Need Review",
      ipZone: "Need Review",
      demandRegion: "Need Review",
      demandRate: null,
      demandMinimum: null,
      lookupWeight: null,
      rateType: "Need Review",
      perKgRateCny: null,
      baseFreightNote: country ? "服务费率未配置" : "国家/地区未匹配",
      baseCny: null,
      demandSurchargeCny: null,
      fuelCny: null,
      finalCny: null,
      finalUsd: null
    };
  }

  const asOfDate = input.asOfDate ?? new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit"
  }).format(new Date());
  const seasonal = seasonalRateFor(country, input.serviceType, asOfDate);
  const demandRate = numeric(seasonal.rate);
  const demandMinimum = numeric(seasonal.minimum);
  const ipZone = input.serviceType === "IE" && "ie_zone" in country
    ? String(country.ie_zone ?? "Need Review")
    : String(country.ip_zone);
  const matchedCountry = String(country.canonical_country_region);
  const demandRegion =
    country.demand_review_status === "OK" ? String(seasonal.region) : "Need Review";
  const base = calculateBase(
    input.weightKg,
    ipZone,
    serviceRates.fixed_0_20_5kg,
    serviceRates.perkg_21kg_plus
  );
  const validParameters = Number.isFinite(input.fuelRate) && input.fuelRate >= 0 &&
    Number.isFinite(input.markup) && input.markup >= 1;

  if (
    country.demand_review_status !== "OK" ||
    demandRate === null ||
    demandMinimum === null ||
    base.baseCny === null ||
    !validParameters
  ) {
    return {
      status: "Need Review",
      serviceType: input.serviceType,
      serviceLabel,
      matchedCountry,
      ipZone,
      demandRegion,
      demandRate,
      demandMinimum,
      lookupWeight: base.lookupWeight,
      rateType: base.rateType,
      perKgRateCny: base.perKgRateCny,
      baseFreightNote: base.baseCny === null ? base.baseFreightNote
        : !validParameters ? "燃油附加费率和额外冗余必须为有效的非负数"
        : "旺季附加费需人工复核",
      baseCny: base.baseCny,
      demandSurchargeCny: null,
      fuelCny: null,
      finalCny: null,
      finalUsd: null
    };
  }

  const chargeableWeight = base.lookupWeight ?? input.weightKg;
  const demandSurchargeCny = demandRate > 0 ? Math.max(chargeableWeight * demandRate, demandMinimum) : 0;
  const freightBeforeFuel = base.baseCny + demandSurchargeCny;
  const fuelCny = freightBeforeFuel * input.fuelRate;
  const finalCny = (freightBeforeFuel + fuelCny) * input.markup;
  const usd = input.exchangeRate > 0 && Number.isFinite(input.exchangeRate)
    ? finalCny / input.exchangeRate : NaN;
  const finalUsd = Number.isFinite(usd) ? usd : null;

  return {
    status: finalUsd === null ? "Need Review" : "OK",
    serviceType: input.serviceType,
    serviceLabel,
    matchedCountry,
    ipZone,
    demandRegion,
    demandRate,
    demandMinimum,
    lookupWeight: base.lookupWeight,
    rateType: base.rateType,
    perKgRateCny: base.perKgRateCny,
    baseFreightNote: base.baseFreightNote,
    baseCny: base.baseCny,
    demandSurchargeCny,
    fuelCny: Number.isFinite(fuelCny) ? fuelCny : null,
    finalCny: Number.isFinite(finalCny) ? finalCny : null,
    finalUsd
  };
}
