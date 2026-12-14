import type { AliasRow, ServiceType } from "./types";
import schedule from "../data/demand_schedule.json";

// Historical 2026-09-02 mainland-export rates from commit 13245e6, before the 2026-09-21 PDF takes effect.
const previousRates: Record<string, { region: string; ip: number; ie: number }> = {
  ASIA: { region: "亚洲区", ip: 1.3, ie: 1.3 },
  AUNZ: { region: "澳大利亚、新西兰", ip: 2.1, ie: 2.1 },
  CANADA: { region: "加拿大", ip: 5.4, ie: 4 },
  EUROPE: { region: "欧洲区", ip: 8, ie: 8 },
  GUAM_JAPAN: { region: "关岛、日本", ip: 2.1, ie: 2.1 },
  INDIA: { region: "印度", ip: 0, ie: 0 },
  ISRAEL: { region: "以色列", ip: 8, ie: 8 },
  LAC: { region: "拉丁美洲区", ip: 5.4, ie: 4 },
  MALAYSIA: { region: "马来西亚", ip: 1.3, ie: 1.3 },
  MEISA_1: { region: "中东/印度次大陆/非洲区 第 1 组", ip: 11.2, ie: 11.2 },
  MEISA_2: { region: "中东/印度次大陆/非洲区 第 2 组", ip: 17.4, ie: 17.4 },
  MEXICO: { region: "墨西哥", ip: 5.4, ie: 4 },
  US_PR: { region: "美国和波多黎各", ip: 5.4, ie: 4 },
  VIETNAM: { region: "越南", ip: 0, ie: 0 }
};

export function seasonalVersion(asOfDate: string) {
  return schedule.filter(row => row.start <= asOfDate).at(-1);
}

export function seasonalEffectiveDate(asOfDate: string): string {
  return seasonalVersion(asOfDate)?.start ?? "2026-09-02";
}

export function seasonalRateFor(country: AliasRow, service: ServiceType, asOfDate: string) {
  const version = seasonalVersion(asOfDate);
  if (version) {
    const rates: Record<string, { ip: number; ie: number }> = version.rates;
    const entry = rates[country.demand_region_code];
    return {
      region: country.demand_region_cn,
      minimum: version.minimum,
      rate: version.end && version.end < asOfDate ? null : entry?.[service === "IE" ? "ie" : "ip"] ?? null
    };
  }
  const code = country.canonical_country_region === "Fiji 斐济" ? "ASIA" : country.demand_region_code;
  const previous = previousRates[code];
  return previous
    ? { region: previous.region, rate: service === "IE" ? previous.ie : previous.ip, minimum: country.demand_minimum_cny }
    : { region: "Need Review", rate: null, minimum: null };
}
