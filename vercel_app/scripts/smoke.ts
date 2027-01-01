import fedexData from "../data/fedex_ip_ie_data.json";
import assert from "node:assert/strict";
import rateConfig from "../data/rate_config.json";
import demandSchedule from "../data/demand_schedule.json";
import dhlTariffData from "../data/dhl_rates.json";
import dhlFuelData from "../data/dhl_fuel_schedule.json";
import { DEFAULT_EXCHANGE_RATE, DEFAULT_MARKUP, calculateQuote, lookupCountry } from "../lib/calculator";
import { calculateDhlEstimate, currentDhlFuel, quoteDhl, resolveDhlName, type DhlFuelSchedule, type DhlTariff } from "../lib/dhl-quote";
import { activeFuelConfig, todayIso } from "../lib/fuel-config";
import { seasonalEffectiveDate } from "../lib/seasonal-surcharge";
import type { FedExData, RateConfig, ServiceType } from "../lib/types";

const data = fedexData as FedExData;
const config = rateConfig as RateConfig;
const dhlTariff = dhlTariffData as DhlTariff;
const dhlFuel = dhlFuelData as DhlFuelSchedule;

const stagedFuel = {
  start_date: "2026-12-21",
  end_date: "2026-12-27",
  label: "2026-12-21 至 2026-12-27",
  fedex_fuel_rate: 0.4,
  fuel_buffer_rate: 0.03,
  default_fuel_rate: 0.43
};
const fuelTimingConfig: RateConfig = {
  ...config,
  fuel_effective_label: "2026-12-14 至 2026-12-20",
  fedex_fuel_rate: 0.4175,
  fuel_buffer_rate: 0.03,
  default_fuel_rate: 0.4475,
  fuel_schedule: [stagedFuel]
};
const beforeMonday = todayIso(new Date("2026-12-20T15:59:59Z"));
const atMonday = todayIso(new Date("2026-12-20T16:00:00Z"));
assert.equal(beforeMonday, "2026-12-20");
assert.equal(atMonday, "2026-12-21");
assert.equal(activeFuelConfig(fuelTimingConfig, beforeMonday)?.default_fuel_rate, 0.4475);
assert.equal(activeFuelConfig(fuelTimingConfig, atMonday)?.default_fuel_rate, stagedFuel.default_fuel_rate);
assert.equal(activeFuelConfig(fuelTimingConfig, atMonday)?.fuel_effective_label, stagedFuel.label);
assert.equal(activeFuelConfig({ ...fuelTimingConfig, fuel_schedule: [] }, atMonday)?.endDate, "2026-12-20");
const futureOnly = { ...fuelTimingConfig, fuel_effective_label: stagedFuel.label };
assert.equal(activeFuelConfig(futureOnly, beforeMonday), null);
assert.equal(activeFuelConfig({ ...futureOnly, fuel_schedule: [] }, beforeMonday), null);
assert.equal(activeFuelConfig(futureOnly, atMonday)?.fuel_effective_label, stagedFuel.label);
console.log("Staged fuel switches at Monday midnight in Beijing without a new deployment.");

const fixtureFuelRate = 0.52;

for (const countryInput of ["Mexico", "Brazil"]) {
  for (const serviceType of ["IP", "IE"] as const) {
    const surcharge = (asOfDate: string) => calculateQuote(data, {
      asOfDate, serviceType, countryInput, weightKg: 10, fuelRate: fixtureFuelRate,
      markup: DEFAULT_MARKUP, exchangeRate: DEFAULT_EXCHANGE_RATE
    }).demandSurchargeCny;
    assert.equal(surcharge("2026-11-22"), serviceType === "IP" ? 139 : 84);
    assert.equal(surcharge("2026-11-23"), serviceType === "IP" ? 174 : 118);
    assert.equal(surcharge("2026-12-28"), serviceType === "IP" ? 174 : 118);
  }
}

for (const row of demandSchedule) {
  assert.equal(seasonalEffectiveDate(row.start), row.start);
  assert.equal(Object.keys(row.rates).length, 14);
  assert.ok(row.minimum > 0);
  for (const serviceType of ["IP", "IE"] as const) {
    const covered = new Set<string>();
    for (const alias of data.country_alias.filter(a => a.demand_review_status === "OK" && a.match_note === "Dropdown display label")) {
      const quote = calculateQuote(data, { asOfDate: row.start, serviceType, countryInput: alias.alias,
        weightKg: 10, fuelRate: fixtureFuelRate, markup: DEFAULT_MARKUP, exchangeRate: 6.5 });
      if (quote.matchedCountry === "Need Review" || quote.ipZone === "Need Review") continue;
      const code = alias.demand_region_code as keyof typeof row.rates;
      const rate = row.rates[code][serviceType === "IP" ? "ip" : "ie"];
      assert.equal(quote.demandRate, rate, alias.alias);
      assert.equal(quote.demandMinimum, row.minimum);
      if (quote.status === "OK") {
        assert.equal(quote.demandSurchargeCny, rate ? Math.max(10 * rate, row.minimum) : 0);
        covered.add(code);
      }
    }
    assert.equal(covered.size, 14);
  }
}

const cases: Array<{
  asOfDate?: string;
  serviceType: ServiceType;
  countryInput: string;
  weightKg: number;
  expectedZone: string;
  expectedBaseCny?: number;
  expectedDemandCny: number;
  expectedFinalUsd?: number;
}> = [
  { asOfDate: "2026-10-18", serviceType: "IP", countryInput: "India", weightKg: 10, expectedZone: "O", expectedDemandCny: 8 },
  { asOfDate: "2026-10-19", serviceType: "IP", countryInput: "India", weightKg: 10, expectedZone: "O", expectedDemandCny: 11 },
  { asOfDate: "2026-12-28", serviceType: "IP", countryInput: "USA", weightKg: 10, expectedZone: "2", expectedBaseCny: 871.1, expectedDemandCny: 139, expectedFinalUsd: 259.83 },
  { asOfDate: "2026-12-28", serviceType: "IE", countryInput: "USA", weightKg: 10, expectedZone: "2", expectedBaseCny: 863.61, expectedDemandCny: 84, expectedFinalUsd: 243.75 },
  { asOfDate: "2026-12-28", serviceType: "IE", countryInput: "United Kingdom", weightKg: 10, expectedZone: "K", expectedBaseCny: 537.39, expectedDemandCny: 125 },
  { asOfDate: "2026-12-28", serviceType: "IE", countryInput: "South Korea", weightKg: 25, expectedZone: "Z", expectedBaseCny: 610.5, expectedDemandCny: 32.5 },
  { serviceType: "IP", countryInput: "Australia", weightKg: 10, expectedZone: "U", expectedDemandCny: 35 },
  { serviceType: "IE", countryInput: "Fiji", weightKg: 10, expectedZone: "G", expectedDemandCny: 35 },
  { asOfDate: "2026-09-20", serviceType: "IE", countryInput: "Fiji", weightKg: 10, expectedZone: "G", expectedDemandCny: 13 },
  { asOfDate: "2026-09-20", serviceType: "IE", countryInput: "United Kingdom", weightKg: 10, expectedZone: "K", expectedDemandCny: 80 },
  { asOfDate: "2026-09-20", serviceType: "IP", countryInput: "India", weightKg: 0.5, expectedZone: "O", expectedDemandCny: 0 },
  { serviceType: "IP", countryInput: "India", weightKg: 0.5, expectedZone: "O", expectedDemandCny: 1.8 },
  { serviceType: "IP", countryInput: "Japan", weightKg: 10, expectedZone: "P", expectedDemandCny: 21 },
  { serviceType: "IP", countryInput: "Malaysia", weightKg: 10, expectedZone: "Q", expectedDemandCny: 13 },
  { serviceType: "IP", countryInput: "Vietnam", weightKg: 10, expectedZone: "B", expectedDemandCny: 0 }
];

const outputs = cases.map((testCase) => {
  const result = calculateQuote(data, {
    asOfDate: testCase.asOfDate ?? "2026-09-21",
    serviceType: testCase.serviceType,
    countryInput: testCase.countryInput,
    weightKg: testCase.weightKg,
    fuelRate: fixtureFuelRate,
    markup: DEFAULT_MARKUP,
    exchangeRate: DEFAULT_EXCHANGE_RATE
  });

  if (result.status !== "OK") {
    throw new Error(`${testCase.serviceType} ${testCase.countryInput}: expected OK, got ${result.status}`);
  }

  if (result.ipZone !== testCase.expectedZone) {
    throw new Error(`${testCase.serviceType} ${testCase.countryInput}: expected Zone ${testCase.expectedZone}, got ${result.ipZone}`);
  }

  if (testCase.expectedBaseCny !== undefined && (result.baseCny === null || Math.abs(result.baseCny - testCase.expectedBaseCny) > 0.01)) {
    throw new Error(`${testCase.serviceType} ${testCase.countryInput}: expected base ${testCase.expectedBaseCny}, got ${result.baseCny}`);
  }

  if (result.demandSurchargeCny === null || Math.abs(result.demandSurchargeCny - testCase.expectedDemandCny) > 0.01) {
    throw new Error(`${testCase.serviceType} ${testCase.countryInput}: expected demand ${testCase.expectedDemandCny}, got ${result.demandSurchargeCny}`);
  }

  if (result.finalUsd === null || result.finalUsd <= 0) {
    throw new Error(`${testCase.serviceType} ${testCase.countryInput}: expected positive final USD, got ${result.finalUsd}`);
  }

  if (testCase.expectedFinalUsd !== undefined && Math.abs(result.finalUsd - testCase.expectedFinalUsd) > 0.01) {
    throw new Error(`${testCase.serviceType} ${testCase.countryInput}: expected final USD ${testCase.expectedFinalUsd}, got ${result.finalUsd}`);
  }

  return {
    serviceType: testCase.serviceType,
    countryInput: testCase.countryInput,
    matchedCountry: result.matchedCountry,
    ipZone: result.ipZone,
    weightKg: testCase.weightKg,
    baseCny: result.baseCny,
    demandSurchargeCny: result.demandSurchargeCny,
    fuelCny: result.fuelCny,
    finalCny: result.finalCny,
    finalUsd: Number(result.finalUsd.toFixed(2))
  };
});

if (seasonalEffectiveDate("2026-09-20") !== "2026-09-02" || seasonalEffectiveDate("2026-09-21") !== "2026-09-21") {
  throw new Error("Seasonal surcharge effective-date boundary failed");
}
assert.equal(seasonalEffectiveDate("2026-12-28"), "2026-12-28");

// Separate 2027 IP/IE zone guard: Andorra has IP zone F and no IE zone.
const andorraIp = calculateQuote(data, {
  asOfDate: "2026-12-28", serviceType: "IP", countryInput: "Andorra (安道尔)", weightKg: 1,
  fuelRate: fixtureFuelRate, markup: DEFAULT_MARKUP, exchangeRate: 6.5
});
const andorraIe = calculateQuote(data, {
  asOfDate: "2026-12-28", serviceType: "IE", countryInput: "Andorra (安道尔)", weightKg: 1,
  fuelRate: fixtureFuelRate, markup: DEFAULT_MARKUP, exchangeRate: 6.5
});
assert.equal(andorraIp.status, "OK");
assert.equal(andorraIp.ipZone, "F");
assert.equal(andorraIe.status, "Need Review");
assert.equal(andorraIe.ipZone, "Need Review");

console.log(JSON.stringify(outputs, null, 2));

assert.equal(config.default_exchange_rate, 6.5);
assert.equal(DEFAULT_EXCHANGE_RATE, 6.5);
assert.equal(lookupCountry("U.S.", [...data.country_alias].reverse())?.ip_zone, "2");
for (const serviceType of ["IP", "IE"] as const) {
  const quote = (overrides: Partial<Parameters<typeof calculateQuote>[1]> = {}) =>
    calculateQuote(data, {
      asOfDate: "2026-12-28", serviceType, countryInput: "USA", weightKg: 10,
      fuelRate: fixtureFuelRate, markup: DEFAULT_MARKUP, exchangeRate: 6.5, ...overrides
    });
  const baseline = quote();
  assert.ok(baseline.demandSurchargeCny !== null && baseline.demandSurchargeCny > 0);
  const demandPerKg = baseline.demandSurchargeCny / 10;
  const converted = quote({ exchangeRate: 7 });
  for (const key of ["baseCny", "demandSurchargeCny", "fuelCny", "finalCny"] as const) {
    assert.equal(converted[key], baseline[key]);
  }
  assert.equal(converted.finalUsd, converted.finalCny! / 7);
  for (const exchangeRate of [0, -1, NaN, Infinity]) {
    const invalid = quote({ exchangeRate });
    assert.equal(invalid.status, "Need Review");
    assert.equal(invalid.finalUsd, null);
    assert.equal(invalid.finalCny, baseline.finalCny);
  }
  for (const weightKg of [0, -1, NaN]) {
    assert.equal(quote({ weightKg }).status, "Need Review");
  }
  for (const [weightKg, expectedLookup] of [[20.51, 21], [21.2, 22], [44.5, 45], [68.01, 69]] as const) {
    const result = quote({ weightKg });
    assert.equal(result.status, "OK");
    assert.equal(result.lookupWeight, expectedLookup);
    assert.ok(result.perKgRateCny !== null);
    assert.equal(result.baseCny, result.perKgRateCny * expectedLookup);
    assert.equal(result.demandSurchargeCny, demandPerKg * expectedLookup);
  }
  for (const [weightKg, expectedLookup] of [[10.1, 10.5], [20.49, 20.5], [20.5, 20.5]] as const) {
    const result = quote({ weightKg });
    assert.equal(result.status, "OK");
    assert.equal(result.lookupWeight, expectedLookup);
    assert.equal(result.demandSurchargeCny, demandPerKg * expectedLookup);
  }
  for (const weightKg of [21, 44, 45, 68]) {
    const result = quote({ weightKg });
    assert.ok(result.perKgRateCny !== null);
    assert.equal(result.baseCny, result.perKgRateCny * weightKg);
  }
  assert.equal(quote({ countryInput: "美国西部" }).ipZone, "1");
  assert.equal(quote({ countryInput: "unmapped destination" }).status, "Need Review");
  assert.equal(quote({ fuelRate: -0.01 }).status, "Need Review");
  assert.equal(quote({ markup: NaN }).status, "Need Review");
}

// DHL 2027 normal, heavy-cargo special, and weekly fuel schedule checks.
assert.equal(resolveDhlName(dhlTariff.zones, "USA", lookupCountry("USA", data.country_alias)), "美国");
const dhlUs1 = quoteDhl(dhlTariff, "美国", 1);
assert.equal(dhlUs1.zone, 6);
assert.equal(dhlUs1.base, 189.81);
assert.equal(dhlUs1.special, null);

const dhlUs50 = quoteDhl(dhlTariff, "美国", 50);
assert.equal(dhlUs50.base, 2637);
assert.equal(dhlUs50.special?.base, 2500);

const dhlDe301 = quoteDhl(dhlTariff, "德国", 30.1);
assert.equal(dhlDe301.zone, 7);
assert.equal(dhlDe301.base, 1384.46);
assert.equal(dhlDe301.special?.base, 1178);

const dhlJp10 = quoteDhl(dhlTariff, "日本", 10);
assert.equal(dhlJp10.zone, 3);
assert.equal(dhlJp10.special, null);

assert.equal(dhlFuel.fuel_buffer_rate, 0.03);
assert.equal(currentDhlFuel(dhlFuel.weeks, "2027-01-01")?.rate, 0.3925);
assert.equal(currentDhlFuel(dhlFuel.weeks, "2027-01-04")?.rate, 0.3775);
const dhlEst = calculateDhlEstimate(dhlUs50.special!.base, 0, 0.3925 + 0.03, DEFAULT_MARKUP, 6.5, "50 CNY/kg × 50 kg");
assert.ok(dhlEst.usd !== null && Math.abs(dhlEst.usd - 601.83) < 0.01);
// Post-free-period graceful degradation: still calculates reference total excluding unconfirmed demand fee.
const dhlGraceful = calculateDhlEstimate(dhlUs50.base, 0, 0.3775 + 0.03, DEFAULT_MARKUP, 6.5, "52.74 CNY/kg × 50 kg");
assert.ok(dhlGraceful.usd !== null && dhlGraceful.usd > 0);

console.log("IP/IE 2027, DHL normal/special, fuel schedules, aliases and weight boundaries passed.");
