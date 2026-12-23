import type { RateConfig } from "./types";

export function todayIso(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(now);
}

export function activeFuelConfig(rateConfig: RateConfig, today: string) {
  const rootPeriod = rateConfig.fuel_effective_label.match(/^(\d{4}-\d{2}-\d{2}) 至 (\d{4}-\d{2}-\d{2})$/);
  const rootStart = rootPeriod?.[1];
  const rootActive = rootStart && rootStart <= today;
  const scheduled = rateConfig.fuel_schedule
    ?.filter((item) => item.start_date <= today && (!rootActive || item.start_date >= rootStart))
    .sort((a, b) => a.start_date.localeCompare(b.start_date))
    .at(-1);

  return scheduled
    ? {
        fuel_effective_label: scheduled.label,
        endDate: scheduled.end_date,
        fedex_fuel_rate: scheduled.fedex_fuel_rate,
        fuel_buffer_rate: scheduled.fuel_buffer_rate,
        default_fuel_rate: scheduled.default_fuel_rate
      }
    : rootActive ? {
        fuel_effective_label: rateConfig.fuel_effective_label,
        endDate: rootPeriod[2],
        fedex_fuel_rate: rateConfig.fedex_fuel_rate,
        fuel_buffer_rate: rateConfig.fuel_buffer_rate,
        default_fuel_rate: rateConfig.default_fuel_rate
      } : null;
}
