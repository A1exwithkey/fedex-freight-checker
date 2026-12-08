"use client";

import { track } from "@vercel/analytics";
import { useEffect, useMemo, useRef, useState } from "react";
import fedexData from "../data/fedex_ip_ie_data.json";
import rateConfig from "../data/rate_config.json";
import { APP_RELEASE_DATE, APP_VERSION } from "../lib/app-release";
import {
  DEFAULT_COUNTRY_LABEL,
  DEFAULT_EXCHANGE_RATE,
  DEFAULT_MARKUP,
  calculateQuote,
  dropdownOptions
} from "../lib/calculator";
import type { FedExData, QuoteResult, RateConfig, ServiceType } from "../lib/types";
import { seasonalEffectiveDate } from "../lib/seasonal-surcharge";

const data = fedexData as FedExData;
const config = rateConfig as RateConfig;

type StatsSnapshot = {
  status: "OK" | "Not Configured" | "Need Review";
  visitors: number | null;
  visits: number | null;
  quotes: number | null;
};

function money(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return "Need Review";
  }
  return value.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

function percent(value: number): string {
  return `${(value * 100).toFixed(2)}%`;
}

function optionLabel(value: string): string {
  return value.replace(" - ", " · ");
}

function todayIso(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

function activeFuelConfig(rateConfig: RateConfig, today: string) {
  const scheduled = rateConfig.fuel_schedule
    ?.filter((item) => item.start_date <= today)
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
    : {
        fuel_effective_label: rateConfig.fuel_effective_label,
        endDate: rateConfig.fuel_effective_label.match(/\d{4}-\d{2}-\d{2}$/)?.[0],
        fedex_fuel_rate: rateConfig.fedex_fuel_rate,
        fuel_buffer_rate: rateConfig.fuel_buffer_rate,
        default_fuel_rate: rateConfig.default_fuel_rate
      };
}

export default function Home() {
  const options = useMemo(() => dropdownOptions(data), []);
  const [asOfDate, setAsOfDate] = useState(config.web_version);
  const activeFuel = useMemo(() => activeFuelConfig(config, asOfDate), [asOfDate]);
  const previousDefaultFuel = useRef(activeFuel.default_fuel_rate);
  const [selectedCountry, setSelectedCountry] = useState(DEFAULT_COUNTRY_LABEL);
  const [manualCountry, setManualCountry] = useState("");
  const [weightInput, setWeightInput] = useState("10.00");
  const [fuelRateInput, setFuelRateInput] = useState((activeFuel.default_fuel_rate * 100).toFixed(2));
  const [redundancyInput, setRedundancyInput] = useState<string>(() =>
    String(Number(((DEFAULT_MARKUP - 1) * 100).toFixed(2)))
  );
  const [exchangeInput, setExchangeInput] = useState(String(config.default_exchange_rate ?? DEFAULT_EXCHANGE_RATE));
  const [quoteRevision, setQuoteRevision] = useState(0);
  const quoteRevisionRef = useRef(0);
  const [stats, setStats] = useState<StatsSnapshot>({
    status: "Not Configured",
    visitors: null,
    visits: null,
    quotes: null
  });

  useEffect(() => {
    setAsOfDate(todayIso());
    const timer = window.setInterval(() => setAsOfDate(todayIso()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const previous = (previousDefaultFuel.current * 100).toFixed(2);
    const next = (activeFuel.default_fuel_rate * 100).toFixed(2);
    setFuelRateInput((current) => current === previous ? next : current);
    previousDefaultFuel.current = activeFuel.default_fuel_rate;
  }, [activeFuel.default_fuel_rate]);

  async function sendStatsEvent(type: "visit" | "quote", status?: "OK" | "Need Review") {
    try {
      let visitorId = window.localStorage.getItem("fedex_checker_visitor_id");
      if (!visitorId) {
        visitorId = window.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
        window.localStorage.setItem("fedex_checker_visitor_id", visitorId);
      }

      const response = await fetch("/api/stats", {
        method: "POST",
        headers: {
          "content-type": "application/json"
        },
        body: JSON.stringify({ type, visitorId, status })
      });

      if (response.ok) {
        setStats((await response.json()) as StatsSnapshot);
      }
    } catch {
      setStats((current) => (current.status === "OK" ? current : { ...current, status: "Need Review" }));
    }
  }

  useEffect(() => {
    sendStatsEvent("visit");
  }, []);

  const countryInput = manualCountry.trim() || selectedCountry;
  const weightKg = Number(weightInput);
  const fuelRate = fuelRateInput.trim() ? Number(fuelRateInput) / 100 : NaN;
  const redundancy = redundancyInput.trim() ? Number(redundancyInput) : NaN;
  const redundancyValid = Number.isFinite(redundancy) && redundancy >= 0;
  const markup = redundancyValid ? 1 + redundancy / 100 : NaN;
  const fuelValid = Number.isFinite(fuelRate) && fuelRate >= 0;
  const exchangeRate = Number(exchangeInput);
  const exchangeValid = Number.isFinite(exchangeRate) && exchangeRate > 0;
  const fuelExpired = !activeFuel.endDate || activeFuel.endDate < asOfDate;
  const usingDefaultFuel = fuelRate === Number(activeFuel.default_fuel_rate.toFixed(4));
  const activeSeasonalDate = seasonalEffectiveDate(asOfDate);
  const results = (["IP", "IE"] as ServiceType[]).map((serviceType) =>
    calculateQuote(data, {
      asOfDate,
      serviceType,
      countryInput,
      weightKg,
      fuelRate,
      markup,
      exchangeRate
    })
  );
  const primaryResult = results[0];
  const allOk = results.every((result) => result.status === "OK");
  const dataOk = allOk && !fuelExpired;
  const countryMatched = primaryResult.matchedCountry !== "Need Review" &&
    primaryResult.ipZone !== "Need Review";

  function markQuoteChanged() {
    quoteRevisionRef.current += 1;
    setQuoteRevision(quoteRevisionRef.current);
  }

  useEffect(() => {
    if (quoteRevision === 0) {
      return;
    }

    const timeout = window.setTimeout(() => {
      track("quote_calculated", {
        status: allOk ? "OK" : "Need Review"
      });
      sendStatsEvent("quote", allOk ? "OK" : "Need Review");
    }, 800);

    return () => window.clearTimeout(timeout);
  }, [quoteRevision, allOk]);

  return (
    <main className="page-shell">
      <header className="topbar">
        <h1>
          FedEx 运费核价助手 <span className="version-badge">{APP_VERSION}</span>
        </h1>
        <div className="header-actions">
          <details className="data-reference">
            <summary>数据参考</summary>
            <div className="popover data-reference-popover">
              <div className={dataOk ? "reference-status ok" : "reference-status review"}>
                <span className="status-dot" aria-hidden="true" />
                {dataOk ? "数据正常" : "部分数据需要复核"}
              </div>
              <div className="reference-list">
                <AuditRow label="网页版本" value={`${APP_VERSION} · ${APP_RELEASE_DATE}`} />
                <AuditRow label="IP / IE 协议价" value={config.ip_rate_effective_date} />
                <AuditRow label="旺季附加费" value={activeSeasonalDate} />
                <AuditRow label="燃油附加费周期" value={activeFuel.fuel_effective_label} />
                <AuditRow
                  label="燃油费构成"
                  value={`${percent(activeFuel.fedex_fuel_rate)} + 冗余 ${(activeFuel.fuel_buffer_rate * 100).toFixed(0)}% = ${percent(activeFuel.default_fuel_rate)}`}
                />
                <AuditRow label="汇率 USD/CNY" value={exchangeValid ? `1 USD = ${exchangeInput} CNY` : "待输入有效汇率"} />
              </div>
              <p className="reference-note">20.5 kg 及以下按 0.5 kg 向上取整查固定费率；超过 20.5 kg 向上取整至整公斤，再按每公斤费率计费。</p>
            </div>
          </details>
          <details>
            <summary>更新说明</summary>
            <div className="popover update-history">
              <p><strong>{APP_VERSION} · {APP_RELEASE_DATE}</strong><span>UI 微调；默认汇率设为 6.5；燃油费每周多次检查；修复部分小数重量未向上取整、导致无法匹配计费档的问题。</span></p>
              <p><strong>v3.3 · 2026-08-20</strong><span>更新页面 UI 与数据参考展示。</span></p>
              <p><strong>v3.2 · 2026-06-22</strong><span>补齐项目结构、数据清单和健康检查。</span></p>
              <p><strong>v3.1 · 2026-06-15</strong><span>接入 GitHub / Vercel 自动部署与燃油发布链路。</span></p>
              <p><strong>v3.0 · 2026-06-07</strong><span>上线 IP / IE 同屏核价与云端统计。</span></p>
              <p><strong>v2.0 · 2026-05-24</strong><span>优化核价页面并加入燃油自动检查。</span></p>
              <p><strong>v1.1 · 2026-05-20</strong><span>加入旺季附加费和可配置燃油费率。</span></p>
              <p><strong>v1.0 · 2026-05-17</strong><span>首个网页试算版本上线。</span></p>
            </div>
          </details>
        </div>
      </header>

      <section className="quote-workbench">
        <aside className="quote-input-panel" aria-label="核价输入">
          <section className="input-section destination-section">
            <h2>目的地</h2>
            <label className="field-block">
              <span className="field-label">下拉选择</span>
              <select
                value={selectedCountry}
                onChange={(event) => {
                  setSelectedCountry(event.target.value);
                  setManualCountry("");
                  markQuoteChanged();
                }}
              >
                {options.map((option) => (
                  <option key={option} value={option}>
                    {optionLabel(option)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-block manual-destination">
              <span className="field-label">手动输入目的地（可选）</span>
              <input
                value={manualCountry}
                onChange={(event) => {
                  setManualCountry(event.target.value);
                  markQuoteChanged();
                }}
                placeholder="请输入国家或地区名称"
              />
            </label>
            <div className={countryMatched ? "match-status ok" : "match-status review"}>
              <div className="match-primary">
                <span className="status-dot" aria-hidden="true" />
                {countryMatched ? (
                  <>
                    已匹配：<strong>{primaryResult.matchedCountry}</strong> · Zone {primaryResult.ipZone}
                  </>
                ) : (
                  <>需要复核：国家或地区尚未准确匹配</>
                )}
              </div>
              <div className="match-secondary">
                {countryMatched ? `旺季规则：${primaryResult.demandRegion}` : "请从下拉列表选择，或输入已收录的国家或地区名称"}
              </div>
            </div>
          </section>

          <section className="input-section weight-section">
            <h2>实际重量</h2>
            <label className="weight-input-wrap">
              <input
                aria-label="实际重量 kg"
                inputMode="decimal"
                value={weightInput}
                onBlur={() => {
                  if (Number.isFinite(weightKg) && weightKg > 0) setWeightInput(weightKg.toFixed(2));
                }}
                onChange={(event) => {
                  setWeightInput(event.target.value);
                  markQuoteChanged();
                }}
              />
              <span>kg</span>
            </label>
            <div className="weight-presets" aria-label="快捷重量">
              {[0.5, 1, 5, 10].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={Number(weightInput) === preset ? "active" : ""}
                  aria-pressed={Number(weightInput) === preset}
                  onClick={() => {
                    setWeightInput(preset.toFixed(2));
                    markQuoteChanged();
                  }}
                >
                  {preset}
                </button>
              ))}
            </div>
          </section>

          <section className="input-section parameter-section">
            <h2>计价参数</h2>
            <div className="parameter-list">
              <label className="parameter-field">
                <span>汇率 USD/CNY</span>
                <span className="compact-input">
                  <input
                    aria-label="汇率 USD/CNY"
                    type="number"
                    inputMode="decimal"
                    step={0.1}
                    value={exchangeInput}
                    aria-invalid={!exchangeValid}
                    aria-describedby={exchangeValid ? undefined : "exchange-error"}
                    onChange={(event) => {
                      setExchangeInput(event.target.value);
                      markQuoteChanged();
                    }}
                  />
                </span>
              </label>
              {!exchangeValid && <p id="exchange-error" className="quote-warning" role="alert">请输入大于 0 的有效汇率。</p>}
              <label className="parameter-field">
                <span>燃油附加费率</span>
                <span className="compact-input with-suffix">
                  <input
                    aria-label="燃油附加费率百分比"
                    type="number"
                    min={0}
                    step={0.25}
                    value={fuelRateInput}
                    aria-invalid={!fuelValid}
                    onBlur={() => {
                      if (Number.isFinite(fuelRate) && fuelRate >= 0) setFuelRateInput((fuelRate * 100).toFixed(2));
                    }}
                    onChange={(event) => {
                      setFuelRateInput(event.target.value);
                      markQuoteChanged();
                    }}
                  />
                  <span>%</span>
                </span>
              </label>
              <label className="parameter-field">
                <span>额外冗余</span>
                <span className="compact-input with-suffix">
                  <input
                    aria-label="额外冗余百分比"
                    type="number"
                    min={0}
                    step={1}
                    value={redundancyInput}
                    aria-invalid={!redundancyValid}
                    onBlur={() => {
                      if (redundancyValid) {
                        setRedundancyInput(String(Number(redundancy.toFixed(2))));
                      }
                    }}
                    onChange={(event) => {
                      setRedundancyInput(event.target.value);
                      markQuoteChanged();
                    }}
                  />
                  <span>%</span>
                </span>
              </label>
            </div>

          </section>
        </aside>

        <section className="comparison-panel">
          <div className="comparison-heading">
            <h2>运费估算</h2>
            <div>
              {primaryResult.matchedCountry} · {Number.isFinite(weightKg) ? weightKg.toFixed(2) : "0.00"} kg · Zone {primaryResult.ipZone}
            </div>
          </div>
          {fuelExpired && (
            <p className="quote-warning" role="status">
              {usingDefaultFuel ? "燃油费周期已过期，当前报价沿用上次费率。" : "燃油费周期已过期，当前报价使用手动输入费率。"}请在正式报价前核实。
            </p>
          )}
          {weightKg > 68 && (
            <p className="quote-warning" role="status">超过 68 kg，需单独复核。</p>
          )}

          <div className="comparison-grid">
            {results.map((result) => (
              <QuoteCard key={result.serviceType} result={result} />
            ))}
          </div>

          <div className="comparison-details">
            <FeeBreakdown results={results} fuelRate={fuelRate} markup={markup} />
            <section className="calculation-method">
              <h3>计算方式</h3>
              <p>最终 USD = (基础运费 CNY + 旺季附加费 CNY) × (1 + 燃油附加费率) × (1 + 额外冗余) ÷ 汇率</p>
              <p className="calculation-note">IP / IE 分区、查表重量及旺季规则由系统自动匹配。</p>
              <dl className="calculation-data">
                <div>
                  <dt>旺季附加费</dt>
                  <dd>{activeSeasonalDate}</dd>
                </div>
                <div>
                  <dt>燃油周期</dt>
                  <dd>{activeFuel.fuel_effective_label}</dd>
                </div>
                <div>
                  <dt>燃油构成</dt>
                  <dd>{percent(activeFuel.fedex_fuel_rate)} + {(activeFuel.fuel_buffer_rate * 100).toFixed(0)}% = {percent(activeFuel.default_fuel_rate)}</dd>
                </div>
              </dl>
            </section>
          </div>
        </section>
      </section>

      <footer className="page-footer">
        <p className="disclaimer">
          本工具仅用于内部运费快速预估，计算结果不作为最终结算依据；超过 68kg、偏远地区、特殊处理、税费及其他特殊案例需单独复核，实际费用以 FedEx
          账单和公司正式报价流程为准。
        </p>
        <div className="usage-stats">
          {stats.status === "OK" ? (
            <>访问人数 {stats.visitors} · 打开次数 {stats.visits} · 试算次数 {stats.quotes}</>
          ) : (
            <>统计未启用</>
          )}
        </div>
      </footer>
    </main>
  );
}

function QuoteCard({ result }: { result: QuoteResult }) {
  return (
    <article className={`quote-summary ${result.serviceType.toLowerCase()}`}>
      <div className="service-identity">
        <span>{result.serviceType}</span>
        <strong>{result.serviceType === "IP" ? "国际优先" : "国际经济"}</strong>
      </div>
      <div className="quote-usd">
        {result.finalUsd === null ? "待复核" : (
          <>
            <span>{money(result.finalUsd)}</span>{" "}
            <span className="quote-usd-unit">USD</span>
          </>
        )}
      </div>
      <div className="quote-cny">≈ CNY {money(result.finalCny)}</div>
      {result.status === "Need Review" && result.finalCny === null && (
        <p className="quote-warning">{result.baseFreightNote}</p>
      )}
    </article>
  );
}

function FeeBreakdown({ results, fuelRate, markup }: { results: QuoteResult[]; fuelRate: number; markup: number }) {
  const [ip, ie] = results;
  const markupValid = Number.isFinite(markup) && markup >= 1;
  const ipRedundancy =
    !markupValid || ip.baseCny === null || ip.demandSurchargeCny === null || ip.fuelCny === null
      ? null
      : (ip.baseCny + ip.demandSurchargeCny + ip.fuelCny) * (markup - 1);
  const ieRedundancy =
    !markupValid || ie.baseCny === null || ie.demandSurchargeCny === null || ie.fuelCny === null
      ? null
      : (ie.baseCny + ie.demandSurchargeCny + ie.fuelCny) * (markup - 1);
  const redundancyLabel = markupValid ? `额外冗余 ${Number(((markup - 1) * 100).toFixed(2))}%` : "额外冗余 —";
  const fuelLabel = Number.isFinite(fuelRate) && fuelRate >= 0 ? `燃油附加费 ${percent(fuelRate)}` : "燃油附加费 —";
  const rows = [
    { label: "基础运费", ipValue: ip.baseCny, ieValue: ie.baseCny, ipNote: ip.baseFreightNote, ieNote: ie.baseFreightNote },
    { label: fuelLabel, ipValue: ip.fuelCny, ieValue: ie.fuelCny },
    { label: "旺季附加费", ipValue: ip.demandSurchargeCny, ieValue: ie.demandSurchargeCny },
    { label: redundancyLabel, ipValue: ipRedundancy, ieValue: ieRedundancy },
    { label: "预计总计", ipValue: ip.finalCny, ieValue: ie.finalCny }
  ] as const;

  return (
    <section className="fee-breakdown">
      <div className="fee-table-head">
        <span>费用明细</span>
        <span className="ip-text">IP · CNY</span>
        <span className="ie-text">IE · CNY</span>
      </div>
      {rows.map((row, index) => (
        <div className={index === rows.length - 1 ? "fee-row total" : "fee-row"} key={row.label}>
          <span>{row.label}</span>
          <span className="ip-value">
            {money(row.ipValue)}
            {"ipNote" in row && <small>{row.ipNote}</small>}
          </span>
          <span className="ie-value">
            {money(row.ieValue)}
            {"ieNote" in row && <small>{row.ieNote}</small>}
          </span>
        </div>
      ))}
    </section>
  );
}

function AuditRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="audit-row">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
