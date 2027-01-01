"use client";

import { track } from "@vercel/analytics";
import { useEffect, useMemo, useRef, useState } from "react";
import demandSchedule from "../data/demand_schedule.json";
import dhlFuelData from "../data/dhl_fuel_schedule.json";
import dhlTariffData from "../data/dhl_rates.json";
import fedexData from "../data/fedex_ip_ie_data.json";
import rateConfig from "../data/rate_config.json";
import { APP_RELEASE_DATE, APP_VERSION } from "../lib/app-release";
import {
  DEFAULT_COUNTRY_LABEL,
  DEFAULT_EXCHANGE_RATE,
  DEFAULT_MARKUP,
  calculateQuote,
  dropdownOptions,
  lookupCountry,
} from "../lib/calculator";
import {
  calculateDhlEstimate,
  currentDhlFuel,
  quoteDhl,
  resolveDhlName,
  type CarrierEstimate,
  type DhlFuelSchedule,
  type DhlTariff,
} from "../lib/dhl-quote";
import { activeFuelConfig, todayIso } from "../lib/fuel-config";
import { seasonalEffectiveDate } from "../lib/seasonal-surcharge";
import type { FedExData, RateConfig } from "../lib/types";

const data = fedexData as FedExData;
const config = rateConfig as RateConfig;
const dhlTariff = dhlTariffData as DhlTariff;
const dhlFuelSchedule = dhlFuelData as DhlFuelSchedule;

function formatPercent(value: number): string {
  return `${(value * 100).toFixed(2)}%`;
}

// Deployment checks inspect SSR attributes before client-side date selection.
const fuelVersions = config.fuel_schedule
  ?.map((row) => [row.start_date, row.end_date, formatPercent(row.fedex_fuel_rate), formatPercent(row.default_fuel_rate)].join(":"))
  .join("|") ?? "";
const demandVersions = demandSchedule.map((row) => [row.start, row.end ?? "", row.sha256].join(":")).join("|");
const dhlFuelVersions = dhlFuelSchedule.weeks
  .map((row) => [row.start, row.end, formatPercent(row.rate), formatPercent(row.rate + dhlFuelSchedule.fuel_buffer_rate)].join(":"))
  .join("|");

type StatsSnapshot = {
  status: "OK" | "Not Configured" | "Need Review";
  visitors: number | null;
  visits: number | null;
  quotes: number | null;
};

type ServiceKey = "Ip" | "Ie" | "Dhl" | "Special";

const SERVICE_LABELS: Record<ServiceKey, string> = {
  Ip: "FedEx 国际优先",
  Ie: "FedEx 国际经济",
  Dhl: "DHL 环球快递",
  Special: "DHL 重货特价",
};

const QUICK_WEIGHTS = [0.5, 1, 5, 10] as const;

const CHANGELOG_ITEMS: Array<{ version: string; date: string; summary: string }> = [
  { version: APP_VERSION, date: APP_RELEASE_DATE, summary: "新增 DHL 环球快递与重货特价同屏对比，接入 FedEx 2027 新协议价。" },
  { version: "v3.4", date: "2026-12-07", summary: "UI 微调；默认汇率设为 6.5；燃油费每周多次检查。" },
  { version: "v3.3", date: "2026-08-20", summary: "更新页面 UI 与数据参考展示。" },
  { version: "v3.2", date: "2026-06-22", summary: "补齐项目结构、数据清单和健康检查。" },
  { version: "v3.1", date: "2026-06-15", summary: "接入 GitHub / Vercel 自动部署与燃油发布链路。" },
  { version: "v3.0", date: "2026-06-07", summary: "上线 IP / IE 同屏核价与云端统计。" },
  { version: "v2.0", date: "2026-05-24", summary: "优化核价页面并加入燃油自动检查。" },
  { version: "v1.1", date: "2026-05-20", summary: "加入旺季附加费和可配置燃油费率。" },
  { version: "v1.0", date: "2026-05-17", summary: "首个网页试算版本上线。" },
];

const moneyFmt = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function fmtMoney(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return moneyFmt.format(value);
}

function optionLabel(value: string): string {
  return value.replace(" - ", " · ");
}

function fallbackCopy(text: string): boolean {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.className = "sr-only-copy";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

export default function Home() {
  const fedexOptions = useMemo(() => dropdownOptions(data), []);
  const extraDhlOptions = useMemo(() => {
    const listed = new Set(
      fedexOptions.map((label) => resolveDhlName(dhlTariff.zones, label, lookupCountry(label, data.country_alias)))
    );
    return Object.keys(dhlTariff.zones)
      .filter((name) => !listed.has(name))
      .sort((a, b) => a.localeCompare(b, "zh-CN"));
  }, [fedexOptions]);

  const [asOfDate, setAsOfDate] = useState(config.web_version);
  const [selectedCountry, setSelectedCountry] = useState(DEFAULT_COUNTRY_LABEL);
  const [manualCountry, setManualCountry] = useState("");
  const [weightInput, setWeightInput] = useState("1");
  const [exchangeInput, setExchangeInput] = useState(String(config.default_exchange_rate ?? DEFAULT_EXCHANGE_RATE));
  const [fedexFuelOverride, setFedexFuelOverride] = useState<string | null>(null);
  const [dhlFuelOverride, setDhlFuelOverride] = useState<string | null>(null);
  const [redundancyInput, setRedundancyInput] = useState(
    String(Number(((DEFAULT_MARKUP - 1) * 100).toFixed(2)))
  );
  const [toastMsg, setToastMsg] = useState("");
  const [toastVisible, setToastVisible] = useState(false);
  const [quoteRevision, setQuoteRevision] = useState(0);
  const quoteRevisionRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);
  const dataRefDetailsRef = useRef<HTMLDetailsElement>(null);
  const changelogDetailsRef = useRef<HTMLDetailsElement>(null);
  const [stats, setStats] = useState<StatsSnapshot>({
    status: "Not Configured",
    visitors: null,
    visits: null,
    quotes: null,
  });

  useEffect(() => {
    const checkDate = () => setAsOfDate(todayIso());
    checkDate();
    const timer = window.setInterval(checkDate, 60_000);
    document.addEventListener("visibilitychange", checkDate);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", checkDate);
    };
  }, []);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (dataRefDetailsRef.current?.open && !dataRefDetailsRef.current.contains(target)) {
        dataRefDetailsRef.current.open = false;
      }
      if (changelogDetailsRef.current?.open && !changelogDetailsRef.current.contains(target)) {
        changelogDetailsRef.current.open = false;
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (dataRefDetailsRef.current) dataRefDetailsRef.current.open = false;
        if (changelogDetailsRef.current) changelogDetailsRef.current.open = false;
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  async function sendStatsEvent(type: "visit" | "quote", status?: "OK" | "Need Review") {
    try {
      let visitorId = window.localStorage.getItem("fedex_checker_visitor_id");
      if (!visitorId) {
        visitorId = window.crypto?.randomUUID?.() ?? `v_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
        window.localStorage.setItem("fedex_checker_visitor_id", visitorId);
      }
      const response = await fetch("/api/stats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type, visitorId, status }),
      });
      const payload = (await response.json()) as StatsSnapshot;
      setStats(payload);
    } catch {
      setStats({ status: "Need Review", visitors: null, visits: null, quotes: null });
    }
  }

  useEffect(() => {
    void sendStatsEvent("visit");
  }, []);

  const activeFedexFuel = useMemo(() => activeFuelConfig(config, asOfDate), [asOfDate]);
  const activeDhlFuel = useMemo(() => currentDhlFuel(dhlFuelSchedule.weeks, asOfDate), [asOfDate]);

  const defaultFedexFuelStr = activeFedexFuel ? (activeFedexFuel.default_fuel_rate * 100).toFixed(2) : "";
  const defaultDhlFuelStr = activeDhlFuel
    ? ((activeDhlFuel.rate + dhlFuelSchedule.fuel_buffer_rate) * 100).toFixed(2)
    : "";

  const fedexFuelInput = fedexFuelOverride ?? defaultFedexFuelStr;
  const dhlFuelInput = dhlFuelOverride ?? defaultDhlFuelStr;

  const rawDestination = manualCountry.trim() || selectedCountry;
  const destination = rawDestination.startsWith("dhl:") ? rawDestination.slice(4) : rawDestination;
  const weightKg = Number(weightInput);
  const exchangeRate = Number(exchangeInput);
  const fedexFuelRate = fedexFuelInput.trim() === "" ? NaN : Number(fedexFuelInput) / 100;
  const dhlFuelRate = dhlFuelInput.trim() === "" ? NaN : Number(dhlFuelInput) / 100;
  const redundancyRate = redundancyInput.trim() === "" ? NaN : Number(redundancyInput) / 100;
  const markup = Number.isFinite(redundancyRate) && redundancyRate >= 0 ? 1 + redundancyRate : NaN;

  const fedexMatch = useMemo(() => lookupCountry(destination, data.country_alias), [destination]);
  const dhlName = useMemo(
    () => resolveDhlName(dhlTariff.zones, destination, fedexMatch),
    [destination, fedexMatch]
  );

  const dhlFreeDemand = asOfDate >= dhlTariff.asOf && asOfDate <= dhlTariff.demandFreeUntil;
  const dhlDemandStatus = dhlFreeDemand ? "合同期内免费" : "合同减免待核";
  const activeSeasonalDate = seasonalEffectiveDate(asOfDate);

  const ipResult = useMemo(
    () =>
      calculateQuote(data, {
        asOfDate,
        serviceType: "IP",
        countryInput: destination,
        weightKg,
        fuelRate: fedexFuelRate,
        markup,
        exchangeRate,
      }),
    [asOfDate, destination, weightKg, fedexFuelRate, markup, exchangeRate]
  );

  const ieResult = useMemo(
    () =>
      calculateQuote(data, {
        asOfDate,
        serviceType: "IE",
        countryInput: destination,
        weightKg,
        fuelRate: fedexFuelRate,
        markup,
        exchangeRate,
      }),
    [asOfDate, destination, weightKg, fedexFuelRate, markup, exchangeRate]
  );

  const dhlQuote = useMemo(() => quoteDhl(dhlTariff, dhlName, weightKg), [dhlName, weightKg]);

  const estimates = useMemo<Record<ServiceKey, CarrierEstimate>>(() => {
    const toFedex = (res: typeof ipResult): CarrierEstimate => {
      const buffer =
        res.finalCny !== null && res.baseCny !== null && res.demandSurchargeCny !== null && res.fuelCny !== null
          ? res.finalCny - (res.baseCny + res.demandSurchargeCny + res.fuelCny)
          : null;
      return {
        usd: res.finalUsd,
        base: res.baseCny,
        fuel: res.fuelCny,
        demand: res.demandSurchargeCny,
        buffer,
        total: res.finalCny,
        baseNote: res.baseCny === null ? "" : res.baseFreightNote,
      };
    };

    const dhlBaseNote =
      dhlQuote.weight === null
        ? ""
        : dhlQuote.weight > 30 && dhlQuote.base !== null
          ? `${fmtMoney(dhlQuote.base / dhlQuote.weight)} CNY/kg × ${dhlQuote.weight} kg`
          : `查表重量 ${dhlQuote.weight} kg`;

    return {
      Ip: toFedex(ipResult),
      Ie: toFedex(ieResult),
      Dhl: calculateDhlEstimate(
        dhlQuote.base,
        dhlQuote.base !== null ? 0 : null,
        dhlFuelRate,
        markup,
        exchangeRate,
        dhlBaseNote
      ),
      Special: calculateDhlEstimate(
        dhlQuote.special?.base ?? null,
        dhlQuote.special ? 0 : null,
        dhlFuelRate,
        markup,
        exchangeRate,
        dhlQuote.special ? `${dhlQuote.special.perKg} CNY/kg × ${dhlQuote.special.weight} kg` : ""
      ),
    };
  }, [ipResult, ieResult, dhlQuote, dhlFreeDemand, dhlFuelRate, markup, exchangeRate]);

  const ordinaryPrices = [estimates.Ip.usd ?? Infinity, estimates.Ie.usd ?? Infinity, estimates.Dhl.usd ?? Infinity];
  const minOrdinary = Math.min(...ordinaryPrices);
  const bestIp = Number.isFinite(minOrdinary) && ordinaryPrices[0] === minOrdinary;
  const bestIe = Number.isFinite(minOrdinary) && ordinaryPrices[1] === minOrdinary;
  const bestDhl = Number.isFinite(minOrdinary) && ordinaryPrices[2] === minOrdinary;
  const specialEligible = Boolean(dhlQuote.special);

  const matchedDisplayName = fedexMatch?.canonical_country_region ?? dhlName;
  const ipZone = fedexMatch?.ip_zone;
  const ieZone = fedexMatch ? (fedexMatch.ie_zone ?? null) : null;
  const fedexZoneFull =
    ipZone && ipZone !== "Need Review"
      ? ipZone === ieZone || ieZone === undefined
        ? `FedEx Zone ${ipZone}`
        : `FedEx IP ${ipZone} · IE ${ieZone ?? "待核"}`
      : "FedEx 分区待匹配";
  const fedexZoneShort =
    ipZone && ipZone !== "Need Review"
      ? ipZone === ieZone || ieZone === undefined
        ? `FedEx Z${ipZone}`
        : `FedEx IP ${ipZone}/IE ${ieZone ?? "待核"}`
      : "FedEx 待匹配";
  const dhlZoneFull = dhlQuote.zone ? `DHL Zone ${dhlQuote.zone}` : "DHL 分区待匹配";
  const dhlZoneShort = dhlQuote.zone ? `DHL Z${dhlQuote.zone}` : "DHL 待匹配";
  const seasonalLabel = fedexMatch?.demand_review_status === "OK" ? fedexMatch.demand_region_cn : "待复核";

  const fedexFuelExpired = Boolean(activeFedexFuel && activeFedexFuel.endDate < asOfDate);
  const dhlFuelMissing = !activeDhlFuel && dhlFuelOverride === null;
  const warnings = [
    fedexFuelExpired ? "FedEx 燃油周期已过期，请复核。" : "",
    dhlFuelMissing ? "DHL 当期燃油费率待核。" : "",
    !dhlFreeDemand ? "DHL 需求附加费减免已过预计免费期，当前参考价暂未计入需求附加费，请单独核实。" : "",
  ].filter(Boolean);

  const dataHealthy = warnings.length === 0;
  const allOk = estimates.Ip.usd !== null || estimates.Ie.usd !== null || estimates.Dhl.usd !== null;

  function markQuoteChanged() {
    quoteRevisionRef.current += 1;
    setQuoteRevision(quoteRevisionRef.current);
  }

  useEffect(() => {
    if (quoteRevision === 0) return;
    const timeout = window.setTimeout(() => {
      track("quote_calculated", { status: allOk ? "OK" : "Need Review" });
      void sendStatsEvent("quote", allOk ? "OK" : "Need Review");
    }, 800);
    return () => window.clearTimeout(timeout);
  }, [quoteRevision, allOk]);

  function showToast(message: string) {
    setToastMsg(message);
    setToastVisible(true);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastVisible(false), 1800);
  }

  async function copyServiceQuote(service: ServiceKey) {
    const est = estimates[service];
    if (est.usd === null) return;
    const notes: string[] = [];
    if (service === "Special") notes.push("特价建议单独核实");
    if ((service === "Dhl" || service === "Special") && !dhlFreeDemand) notes.push("未含DHL需求费，需核实");
    const suffix = notes.length > 0 ? `（${notes.join("；")}）` : "";
    const text = `${SERVICE_LABELS[service]} · ${matchedDisplayName || destination} · ${weightInput} kg · USD ${fmtMoney(est.usd)}${suffix}`;
    let copied = false;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch {
        copied = fallbackCopy(text);
      }
    } else {
      copied = fallbackCopy(text);
    }
    showToast(copied ? "✓ 已复制 · 粘贴即可使用" : "无法复制，请手动选取报价");
  }

  const exchangeValid = Number.isFinite(exchangeRate) && exchangeRate > 0;
  const fedexFuelLabel = Number.isFinite(fedexFuelRate) ? formatPercent(fedexFuelRate) : "待核";
  const dhlFuelLabel = Number.isFinite(dhlFuelRate) ? formatPercent(dhlFuelRate) : "待核";

  return (
    <main
      className="v4-page"
      data-fuel-versions={fuelVersions}
      data-demand-versions={demandVersions}
      data-dhl-fuel-versions={dhlFuelVersions}
    >
      <div className="v4-shell">
        {/* Top Header */}
        <header className="v4-card v4-header">
          <div className="v4-brand">
            <h1>运费核价助手</h1>
            <span className="v4-version-badge">{APP_VERSION}</span>
          </div>

          <div className="v4-header-actions">
            {/* Data Reference Dropdown */}
            <details
              ref={dataRefDetailsRef}
              className="v4-dropdown"
              onToggle={(event) => {
                if (event.currentTarget.open && changelogDetailsRef.current) {
                  changelogDetailsRef.current.open = false;
                }
              }}
            >
              <summary>数据参考</summary>
              <div className="v4-popover v4-ref-popover">
                <div className={dataHealthy ? "v4-ref-status ok" : "v4-ref-status review"}>
                  <span className="v4-status-dot" aria-hidden="true" />
                  <span>{dataHealthy ? "数据正常" : "部分数据需要复核"}</span>
                  <span className="v4-ref-ver tabular-nums">
                    {APP_VERSION} · {APP_RELEASE_DATE}
                  </span>
                </div>

                <div className="v4-ref-group">
                  <div className="v4-ref-group-title">FedEx</div>
                  <div className="v4-ref-row">
                    <span>协议价</span>
                    <strong className="tabular-nums">{config.ip_rate_effective_date}</strong>
                  </div>
                  <div className="v4-ref-row">
                    <span>旺季附加费</span>
                    <strong className="tabular-nums">{activeSeasonalDate}</strong>
                  </div>
                  <div className="v4-ref-row">
                    <span>燃油周期</span>
                    <strong className="tabular-nums">{activeFedexFuel?.fuel_effective_label ?? "待核实"}</strong>
                  </div>
                  <div className="v4-ref-row">
                    <span>燃油构成</span>
                    <strong className="tabular-nums">
                      {activeFedexFuel
                        ? `${formatPercent(activeFedexFuel.fedex_fuel_rate)} + ${(activeFedexFuel.fuel_buffer_rate * 100).toFixed(0)}% = ${formatPercent(activeFedexFuel.default_fuel_rate)}`
                        : "待核实"}
                    </strong>
                  </div>
                </div>

                <div className="v4-ref-group">
                  <div className="v4-ref-group-title">DHL</div>
                  <div className="v4-ref-row">
                    <span>协议价</span>
                    <strong className="tabular-nums">{dhlTariff.asOf}</strong>
                  </div>
                  <div className="v4-ref-row">
                    <span>需求附加费</span>
                    <strong className="tabular-nums">
                      {dhlFreeDemand ? `合同期内免费（预计至 ${dhlTariff.demandFreeUntil}）` : "合同减免待核"}
                    </strong>
                  </div>
                  <div className="v4-ref-row">
                    <span>燃油周期</span>
                    <strong className="tabular-nums">
                      {activeDhlFuel ? `${activeDhlFuel.start} 至 ${activeDhlFuel.end}` : "待核实"}
                    </strong>
                  </div>
                  <div className="v4-ref-row">
                    <span>燃油构成</span>
                    <strong className="tabular-nums">
                      {activeDhlFuel
                        ? `${formatPercent(activeDhlFuel.rate)} + ${(dhlFuelSchedule.fuel_buffer_rate * 100).toFixed(0)}% = ${formatPercent(activeDhlFuel.rate + dhlFuelSchedule.fuel_buffer_rate)}`
                        : "待核实"}
                    </strong>
                  </div>
                </div>

                <div className="v4-ref-group">
                  <div className="v4-ref-group-title">公共参数</div>
                  <div className="v4-ref-row">
                    <span>汇率 USD/CNY</span>
                    <strong className="tabular-nums">{exchangeValid ? `1 USD = ${exchangeInput} CNY` : "待输入有效汇率"}</strong>
                  </div>
                  <div className="v4-ref-row">
                    <span>额外冗余</span>
                    <strong className="tabular-nums">{Number.isFinite(redundancyRate) ? `${redundancyInput}%` : "待核"}</strong>
                  </div>
                </div>

                <p className="v4-ref-note">
                  FedEx ≤ 20.5 kg 按 0.5 kg 进位，超 20.5 kg 按整公斤；DHL ≤ 30 kg 按 0.5 kg 进位，超 30 kg 按整公斤。
                </p>
              </div>
            </details>

            {/* Changelog Dropdown */}
            <details
              ref={changelogDetailsRef}
              className="v4-dropdown"
              onToggle={(event) => {
                if (event.currentTarget.open && dataRefDetailsRef.current) {
                  dataRefDetailsRef.current.open = false;
                }
              }}
            >
              <summary>更新说明</summary>
              <div className="v4-popover v4-changelog-popover">
                {CHANGELOG_ITEMS.map((item) => (
                  <div key={item.version} className="v4-changelog-row">
                    <div className="v4-changelog-meta tabular-nums">
                      <strong>{item.version}</strong>
                      <span>{item.date}</span>
                    </div>
                    <p>{item.summary}</p>
                  </div>
                ))}
              </div>
            </details>
          </div>
        </header>

        {/* Main Equal-Height Two-Column Workbench */}
        <div className="v4-workbench">
          {/* Left Input Panel */}
          <aside className="v4-card v4-left-panel" aria-label="核价输入">
            <section className="v4-section">
              <h2>目的地</h2>

              <label htmlFor="countrySelect" className="v4-label">下拉选择</label>
              <div className="v4-select-wrap">
                <select
                  id="countrySelect"
                  className="v4-input v4-select"
                  value={selectedCountry}
                  onChange={(event) => {
                    setSelectedCountry(event.target.value);
                    setManualCountry("");
                    markQuoteChanged();
                  }}
                >
                  {fedexOptions.map((opt) => (
                    <option key={opt} value={opt}>
                      {optionLabel(opt)}
                    </option>
                  ))}
                  <optgroup label="其他 DHL 目的地">
                    {extraDhlOptions.map((name) => (
                      <option key={name} value={`dhl:${name}`}>
                        {name}
                      </option>
                    ))}
                  </optgroup>
                </select>
                <svg className="v4-chevron" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                  <path
                    fillRule="evenodd"
                    d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
                    clipRule="evenodd"
                  />
                </svg>
              </div>

              <label htmlFor="countrySearch" className="v4-label">手动输入目的地（可选）</label>
              <input
                id="countrySearch"
                list="destinationSuggestions"
                type="text"
                value={manualCountry}
                onChange={(event) => {
                  setManualCountry(event.target.value);
                  markQuoteChanged();
                }}
                placeholder="请输入国家或地区名称"
                className="v4-input v4-search-input"
              />
              <datalist id="destinationSuggestions">
                {fedexOptions.map((opt) => (
                  <option key={opt} value={opt}>
                    {optionLabel(opt)}
                  </option>
                ))}
                {extraDhlOptions.map((name) => (
                  <option key={`dhl-${name}`} value={name} />
                ))}
              </datalist>

              <div className="v4-match-box">
                <div className="v4-match-head">
                  <span className="v4-dot-emerald" aria-hidden="true" />
                  <span className="v4-match-label">已匹配：</span>
                  <span className="v4-match-name">{matchedDisplayName || "目的地待匹配"}</span>
                </div>
                <div className="v4-match-zones">
                  <span>{fedexZoneFull}</span>
                  <span className="v4-pipe">|</span>
                  <span>{dhlZoneFull}</span>
                </div>
                <div className="v4-match-rule">
                  FedEx 旺季规则：{seasonalLabel} · DHL 需求费：{dhlDemandStatus}
                </div>
              </div>
            </section>

            <hr className="v4-divider" />

            <section className="v4-section">
              <h2>实际重量</h2>
              <div className="v4-weight-box v4-input">
                <input
                  id="weightInput"
                  aria-label="实际重量（公斤）"
                  type="number"
                  min="0.01"
                  step="any"
                  value={weightInput}
                  onChange={(event) => {
                    setWeightInput(event.target.value);
                    markQuoteChanged();
                  }}
                  className="v4-weight-input tabular-nums"
                />
                <span className="v4-unit">kg</span>
              </div>
              <div className="v4-quick-weights">
                {QUICK_WEIGHTS.map((preset) => {
                  const active = Number.isFinite(weightKg) && Math.abs(weightKg - preset) < 0.0001;
                  return (
                    <button
                      key={preset}
                      type="button"
                      aria-pressed={active}
                      className={active ? "v4-weight-pill active tabular-nums" : "v4-weight-pill tabular-nums"}
                      onClick={() => {
                        setWeightInput(String(preset));
                        markQuoteChanged();
                      }}
                    >
                      {preset}
                    </button>
                  );
                })}
              </div>
            </section>

            <hr className="v4-divider" />

            <section className="v4-section">
              <h2>计价参数</h2>
              <div className="v4-param-list">
                <div className="v4-param-row">
                  <label htmlFor="fxRate">汇率 USD/CNY</label>
                  <div className="v4-param-field v4-input">
                    <input
                      id="fxRate"
                      aria-label="汇率 USD/CNY"
                      type="number"
                      step="0.1"
                      min="0.1"
                      value={exchangeInput}
                      onChange={(event) => {
                        setExchangeInput(event.target.value);
                        markQuoteChanged();
                      }}
                      className="v4-param-input tabular-nums"
                    />
                  </div>
                </div>

                <div className="v4-param-row">
                  <label htmlFor="fedexFuel">FedEx 燃油费率</label>
                  <div className="v4-param-field v4-input">
                    <input
                      id="fedexFuel"
                      type="number"
                      step="0.25"
                      min="0"
                      value={fedexFuelInput}
                      onChange={(event) => {
                        setFedexFuelOverride(event.target.value);
                        markQuoteChanged();
                      }}
                      className="v4-param-input tabular-nums"
                    />
                    <span className="v4-param-unit">%</span>
                  </div>
                </div>

                <div className="v4-param-row">
                  <label htmlFor="dhlFuel">DHL 燃油费率</label>
                  <div className="v4-param-field v4-input">
                    <input
                      id="dhlFuel"
                      type="number"
                      step="0.25"
                      min="0"
                      value={dhlFuelInput}
                      onChange={(event) => {
                        setDhlFuelOverride(event.target.value);
                        markQuoteChanged();
                      }}
                      className="v4-param-input tabular-nums"
                    />
                    <span className="v4-param-unit">%</span>
                  </div>
                </div>

                <div className="v4-param-row">
                  <label htmlFor="extraBuffer">额外冗余</label>
                  <div className="v4-param-field v4-input">
                    <input
                      id="extraBuffer"
                      type="number"
                      step="1"
                      min="0"
                      value={redundancyInput}
                      onChange={(event) => {
                        setRedundancyInput(event.target.value);
                        markQuoteChanged();
                      }}
                      className="v4-param-input tabular-nums"
                    />
                    <span className="v4-param-unit">%</span>
                  </div>
                </div>
              </div>
            </section>
          </aside>

          {/* Right Quote Panel */}
          <section className="v4-card v4-right-panel" aria-label="运费估算结果">
            <div className="v4-panel-head">
              <div className="v4-panel-title">
                <h2>运费估算</h2>
                <span className="v4-hint">点击卡片可复制报价</span>
              </div>
              <div className="v4-summary tabular-nums">
                {matchedDisplayName || "待匹配"} · {Number.isFinite(weightKg) && weightKg > 0 ? weightKg.toFixed(2) : "—"} kg · {fedexZoneShort} / {dhlZoneShort}
              </div>
            </div>

            {warnings.length > 0 && (
              <p className="v4-warning" role="status">
                {warnings.join(" ")}
              </p>
            )}

            {/* 4-Column Quote Cards */}
            <div className="v4-cards-shell">
              <div className="v4-cards-grid">
                {/* IP */}
                <div
                  role="button"
                  tabIndex={estimates.Ip.usd === null ? -1 : 0}
                  aria-disabled={estimates.Ip.usd === null}
                  className="v4-quote-col"
                  title="点击复制 FedEx IP 报价"
                  onClick={() => void copyServiceQuote("Ip")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      void copyServiceQuote("Ip");
                    }
                  }}
                >
                  <div className="v4-col-top">
                    <span className="v4-stripe v4-ip-stripe" />
                    {bestIp && <span className="v4-best-pill">当前最低</span>}
                  </div>
                  <div className="v4-col-service">
                    <span className="v4-tag v4-ip-tag">IP</span>
                    <span>FedEx 国际优先</span>
                  </div>
                  <div className="v4-price tabular-nums">
                    <span className="v4-price-num">{fmtMoney(estimates.Ip.usd)}</span>
                    <span className="v4-price-cur">USD</span>
                  </div>
                  <div className="v4-col-foot">
                    <span className="v4-cny tabular-nums">
                      {estimates.Ip.total === null ? "—" : `≈ CNY ${fmtMoney(estimates.Ip.total)}`}
                    </span>
                    <span className="v4-copy-hint v4-ip-color">复制</span>
                  </div>
                </div>

                {/* IE */}
                <div
                  role="button"
                  tabIndex={estimates.Ie.usd === null ? -1 : 0}
                  aria-disabled={estimates.Ie.usd === null}
                  className="v4-quote-col"
                  title="点击复制 FedEx IE 报价"
                  onClick={() => void copyServiceQuote("Ie")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      void copyServiceQuote("Ie");
                    }
                  }}
                >
                  <div className="v4-col-top">
                    <span className="v4-stripe v4-ie-stripe" />
                    {bestIe && <span className="v4-best-pill">当前最低</span>}
                  </div>
                  <div className="v4-col-service">
                    <span className="v4-tag v4-ie-tag">IE</span>
                    <span>FedEx 国际经济</span>
                  </div>
                  <div className="v4-price tabular-nums">
                    <span className="v4-price-num">{fmtMoney(estimates.Ie.usd)}</span>
                    <span className="v4-price-cur">USD</span>
                  </div>
                  <div className="v4-col-foot">
                    <span className="v4-cny tabular-nums">
                      {estimates.Ie.total === null ? "—" : `≈ CNY ${fmtMoney(estimates.Ie.total)}`}
                    </span>
                    <span className="v4-copy-hint v4-ie-color">复制</span>
                  </div>
                </div>

                {/* DHL */}
                <div
                  role="button"
                  tabIndex={estimates.Dhl.usd === null ? -1 : 0}
                  aria-disabled={estimates.Dhl.usd === null}
                  className="v4-quote-col"
                  title="点击复制 DHL 环球快递报价"
                  onClick={() => void copyServiceQuote("Dhl")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      void copyServiceQuote("Dhl");
                    }
                  }}
                >
                  <div className="v4-col-top">
                    <span className="v4-stripe v4-dhl-stripe" />
                    {bestDhl && <span className="v4-best-pill v4-best-dhl">当前最低</span>}
                  </div>
                  <div className="v4-col-service">
                    <span className="v4-tag v4-dhl-tag">DHL</span>
                    <span>环球快递</span>
                  </div>
                  <div className="v4-price tabular-nums">
                    <span className="v4-price-num">{fmtMoney(estimates.Dhl.usd)}</span>
                    <span className="v4-price-cur">USD</span>
                  </div>
                  <div className="v4-col-foot">
                    <span className="v4-cny tabular-nums">
                      {estimates.Dhl.total === null ? "—" : `≈ CNY ${fmtMoney(estimates.Dhl.total)}`}
                    </span>
                    <span className="v4-copy-hint v4-dhl-color">复制</span>
                  </div>
                </div>

                {/* DHL Special */}
                <div
                  role="button"
                  tabIndex={estimates.Special.usd === null ? -1 : 0}
                  aria-disabled={estimates.Special.usd === null}
                  data-eligible={String(specialEligible)}
                  className="v4-quote-col v4-special-col"
                  title="点击复制 DHL 重货特价参考"
                  onClick={() => void copyServiceQuote("Special")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      void copyServiceQuote("Special");
                    }
                  }}
                >
                  <div className="v4-col-top">
                    <span className="v4-stripe v4-special-stripe" />
                    <span className="v4-special-pill" data-eligible={String(specialEligible)}>
                      {specialEligible ? "建议单独核实" : "未触发"}
                    </span>
                  </div>
                  <div className="v4-col-service">
                    <span className="v4-tag v4-special-tag">DHL</span>
                    <span>重货特价</span>
                  </div>
                  <div className="v4-price tabular-nums">
                    <span className="v4-price-num">{fmtMoney(estimates.Special.usd)}</span>
                    <span className="v4-price-cur">USD</span>
                  </div>
                  <div className="v4-col-foot">
                    <span className="v4-cny tabular-nums">
                      {specialEligible
                        ? estimates.Special.total === null
                          ? "—"
                          : `≈ CNY ${fmtMoney(estimates.Special.total)}`
                        : dhlQuote.zone && dhlQuote.weight !== null
                          ? "不符合特价条件"
                          : "—"}
                    </span>
                    <span className="v4-copy-hint v4-special-color">复制</span>
                  </div>
                </div>
              </div>
            </div>

            {/* 4-Column Breakdown Table */}
            <div className="v4-table-section">
              <div className="v4-table-head">
                <h3>费用明细</h3>
                <span>单位：人民币 (CNY)</span>
              </div>

              <div className="v4-table-scroll" tabIndex={0} aria-label="费用明细">
                <table className="v4-table tabular-nums">
                  <thead>
                    <tr>
                      <th className="text-left">费用项目</th>
                      <th className="text-right v4-ip-color">IP · CNY</th>
                      <th className="text-right v4-ie-color">IE · CNY</th>
                      <th className="text-right v4-dhl-color">DHL · CNY</th>
                      <th className="text-right v4-special-color">DHL 特价 · CNY</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td className="v4-td-label">基础运费</td>
                      <td className="text-right">
                        <div className="v4-td-val">{fmtMoney(estimates.Ip.base)}</div>
                        <div className="v4-td-sub">{estimates.Ip.baseNote}</div>
                      </td>
                      <td className="text-right">
                        <div className="v4-td-val">{fmtMoney(estimates.Ie.base)}</div>
                        <div className="v4-td-sub">{estimates.Ie.baseNote}</div>
                      </td>
                      <td className="text-right">
                        <div className="v4-td-val">{fmtMoney(estimates.Dhl.base)}</div>
                        <div className="v4-td-sub">{estimates.Dhl.baseNote}</div>
                      </td>
                      <td className="text-right">
                        <div className="v4-td-val">{specialEligible ? fmtMoney(estimates.Special.base) : ""}</div>
                        <div className="v4-td-sub">{specialEligible ? estimates.Special.baseNote : ""}</div>
                      </td>
                    </tr>

                    <tr>
                      <td className="v4-td-label">
                        燃油附加费
                        <span className="v4-inline-note">
                          FedEx {fedexFuelLabel} · DHL {dhlFuelLabel}
                        </span>
                      </td>
                      <td className="text-right v4-td-val">{fmtMoney(estimates.Ip.fuel)}</td>
                      <td className="text-right v4-td-val">{fmtMoney(estimates.Ie.fuel)}</td>
                      <td className="text-right v4-td-val">{fmtMoney(estimates.Dhl.fuel)}</td>
                      <td className="text-right v4-td-val">{specialEligible ? fmtMoney(estimates.Special.fuel) : ""}</td>
                    </tr>

                    <tr>
                      <td className="v4-td-label">旺季 / 需求附加费</td>
                      <td className="text-right v4-td-val">{fmtMoney(estimates.Ip.demand)}</td>
                      <td className="text-right v4-td-val">{fmtMoney(estimates.Ie.demand)}</td>
                      <td className="text-right">
                        <span className="v4-td-val">
                          {estimates.Dhl.demand === 0 ? "0.00" : fmtMoney(estimates.Dhl.demand)}
                        </span>
                        {dhlQuote.base !== null && (
                          <span className="v4-peak-pill" data-state={dhlFreeDemand ? "free" : "review"}>
                            {dhlFreeDemand ? "免费" : "待核（未计）"}
                          </span>
                        )}
                      </td>
                      <td className="text-right">
                        {specialEligible && (
                          <>
                            <span className="v4-td-val">
                              {estimates.Special.demand === 0 ? "0.00" : fmtMoney(estimates.Special.demand)}
                            </span>
                            <span className="v4-peak-pill" data-state={dhlFreeDemand ? "free" : "review"}>
                              {dhlFreeDemand ? "免费" : "待核（未计）"}
                            </span>
                          </>
                        )}
                      </td>
                    </tr>

                    <tr>
                      <td className="v4-td-label">
                        额外冗余
                        <span className="v4-inline-note">
                          {Number.isFinite(redundancyRate) ? `${redundancyInput}%` : "待核"}
                        </span>
                      </td>
                      <td className="text-right v4-td-val">{fmtMoney(estimates.Ip.buffer)}</td>
                      <td className="text-right v4-td-val">{fmtMoney(estimates.Ie.buffer)}</td>
                      <td className="text-right v4-td-val">{fmtMoney(estimates.Dhl.buffer)}</td>
                      <td className="text-right v4-td-val">{specialEligible ? fmtMoney(estimates.Special.buffer) : ""}</td>
                    </tr>

                    <tr className="v4-total-row">
                      <td className="v4-total-label">预计总计</td>
                      <td className="text-right v4-total-val v4-ip-color">{fmtMoney(estimates.Ip.total)}</td>
                      <td className="text-right v4-total-val v4-ie-color">{fmtMoney(estimates.Ie.total)}</td>
                      <td className="text-right v4-total-val v4-dhl-color">{fmtMoney(estimates.Dhl.total)}</td>
                      <td className="text-right v4-total-val v4-special-color">
                        {specialEligible ? fmtMoney(estimates.Special.total) : ""}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            {/* Bottom 2-Column Formula & Reference Strip */}
            <div className="v4-meta-strip">
              <div className="v4-meta-formula">
                <h3>计算方式</h3>
                <p>最终 USD =（基础运费 + 旺季 / 需求附加费）×（1 + 燃油费率）×（1 + 额外冗余）÷ 汇率。</p>
                <p>燃油费率按承运商各自公布的当期费率加 3 个百分点，全渠道共用额外冗余与汇率。</p>
                <p className="v4-meta-sub">
                  FedEx ≤ 20.5kg 按 0.5kg 进位，超 20.5kg 按整公斤；DHL ≤ 30kg 按 0.5kg 进位，超 30kg 按整公斤。
                </p>
              </div>

              <div className="v4-meta-periods">
                <h3>费率参考周期</h3>
                <dl className="tabular-nums">
                  <div>
                    <dt>FedEx 协议价</dt>
                    <dd>{config.ip_rate_effective_date}</dd>
                  </div>
                  <div>
                    <dt>FedEx 燃油周期</dt>
                    <dd>{activeFedexFuel?.fuel_effective_label ?? "待核"}</dd>
                  </div>
                  <div>
                    <dt>FedEx 旺季参考</dt>
                    <dd>{activeSeasonalDate}</dd>
                  </div>
                  <div>
                    <dt>DHL 燃油周期</dt>
                    <dd>{activeDhlFuel ? `${activeDhlFuel.start} 至 ${activeDhlFuel.end}` : "待核"}</dd>
                  </div>
                  <div>
                    <dt>DHL 需求参考</dt>
                    <dd>{dhlFreeDemand ? `${dhlDemandStatus}，预计至 ${dhlTariff.demandFreeUntil}` : dhlDemandStatus}</dd>
                  </div>
                </dl>
              </div>
            </div>
          </section>
        </div>

        {/* Footer */}
        <footer className="v4-footer">
          <p>
            本工具仅用于内部运费快速预估，不作为最终结算依据；FedEx 超 68kg、DHL 单件超 25kg 或最长边超 100cm、偏远地区、电池件及税费需单独复核。
          </p>
          <div className="v4-usage-stats tabular-nums">
            {stats.status === "OK"
              ? `访问人数 ${stats.visitors} · 打开次数 ${stats.visits} · 试算次数 ${stats.quotes}`
              : "统计未启用"}
          </div>
        </footer>
      </div>

      {/* Copy Toast */}
      <div role="status" className={toastVisible ? "v4-toast show" : "v4-toast"}>
        {toastMsg || "✓ 已复制 · 粘贴即可使用"}
      </div>
    </main>
  );
}
