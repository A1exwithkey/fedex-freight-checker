# Handoff for Codex — `fedex-freight-checker` (2027-01-01)

## 2027-01-01 v4.0.1 自动化重构与全闭环交接（Antigravity → Codex）

在 v4.0 上线基础上，已完成自动化链路重构、健康检查补盲、DHL 免期平滑降级与文档全面收口：
- **去 Cloudflare Worker 依赖 & 双承运商解耦**：确认 Worker 自 2026-12-19 起持续 EIA 403、近三周全由 GitHub Actions 直连 EIA 完成；`06`/`09`/`08` 已统一改为直连 EIA XLS 首选（HTML 回退），`fuel-watchdog.yml` 中 FedEx 与 DHL 独立同步与提交，互不阻断。
- **FedEx 阶梯表外置**：新增 `vercel_app/data/fedex_fuel_table.json`（98 档显式表 + 连续性校验）。
- **健康检查三方全覆盖**：`08_health_check.py` 新增 MyDHL+ 官网三方比对、周日下周 DHL 预存检查、DHL 免期前 7 天预警（`EXPIRING_SOON`）。
- **Mac 需求附加费自动发布闭环已启用**：`scripts/auto_publish_demand.py` 与 `scripts/test_auto_publish_demand.py` 已正式入库；本机 `com.fedex.demand-pdf` LaunchAgent 已切换为**每周一/周四 16:37** 自动执行 `auto_publish_demand.py --publish`（含英文公告列表回退，日志见 `~/Library/Logs/FedExDemand/publish.log`）。
- **DHL 免期平滑降级**：`2027-02-05` 后页面仍给出按需求费 0 计算的参考价，同时在顶部黄条、明细胶囊（`待核（未计）`）与复制文本中明确标注未含需求费。
- **文档统一**：`docs/data_version_manifest.md`、`system_architecture.md`、`operations_manual.md`、`fuel_surcharge_automation_plan.md`、`reliability.md`、`README.md`、`CHANGELOG.md` 已全部同步至 v4.0.1 架构。

### 2027-01-01 v4.0 正式发布交接（Antigravity → Codex）

本次已接力完成 v4.0 单版精修 UI、FedEx 2027 新协议价、12-28 需求附加费、DHL 协议价与重货特价、以及 DHL 每周燃油自动缓存链路，并已同步至生产 Next.js 应用（`vercel_app/`）且推送 `origin/main` 触发 Vercel 自动部署。

### 1. 本次已完成并推送上线的内容
- **生产 UI 升级至 `v4.0`（`vercel_app/app/page.tsx`、`globals.css`、`layout.tsx`、`lib/app-release.ts`）**：
  - 保留用户认可的原稿 4.0 单版精修布局：顶栏精简为 `运费核价助手 v4.0`，右上角 `数据参考` 与 `更新说明` 沿用线上 `<details>` 向下展开陈列并优化排版；左右双栏桌面端上下等高对齐。
  - 默认目的地为 `美国其他地区`、默认重量 `1 kg`、默认汇率 `6.5`、额外冗余 `10%`（全渠道共用）。
  - 同屏 4 栏对比与 4 列费用明细：`FedEx 国际优先 (IP)`、`FedEx 国际经济 (IE)`、`DHL 环球快递`、`DHL 重货特价`（命中时右上角显示 `建议单独核实`，未命中时第 4 列明细留空）。
  - 统一公式：`最终 USD = (基础运费 + 旺季 / 需求附加费) × (1 + 燃油费率) × (1 + 额外冗余) ÷ 汇率`；两家燃油均按各自官价 + 3% 自动读取当周缓存。
  - 移除多余提示（无 DHL 20.5kg 倒挂条、无超 68kg 黄条、无美国西部邮编黄条），仅保留真实数据过期提醒、手动目的地联想与页脚免责；保留 Supabase 使用统计与 Vercel Analytics。
- **运行时数据更新（`vercel_app/data/`，已脱敏，不含内部 PDF 文件名）**：
  - `fedex_ip_ie_data.json`：更新为 `2027-01-04` FedEx 协议价（27 分区，支持 IP/IE 独立分区，IE 缺区转 `Need Review`）。
  - `demand_schedule.json`：通过 `scripts/demand_watchdog.py --write` 同步至官方 `2026-12-28` 生效版。
  - `rate_config.json`：合并 `origin/main` 已预存的 `2026-12-14` 至 `2027-01-10` 燃油计划，更新 `ip_rate_effective_date` 为 `2027-01-04`。
  - `dhl_rates.json`：接入 DHL 2027-01-01 中国出口协议价（9 分区、233 目的地）与美欧重货特价（≥20.1 kg，美国 50 元/kg、欧洲 38 元/kg），合同需求费免期预计至 `2027-02-05`。
  - `dhl_fuel_schedule.json`：DHL 中国每周燃油缓存（保留最近 4 周，`fuel_buffer_rate: 0.03`）。
- **自动化与健康检查**：
  - `scripts/dhl_fuel_watch.py` 新增 `--sync` 幂等同步与 4 周滚动缓存，已并入 `.github/workflows/fuel-watchdog.yml`（与 FedEx 燃油共用周四–周日 16:17 提前预存 + 周一–周五补查节奏，有变化自动提交触发 Vercel 部署）。
  - `scripts/08_health_check.py` 适配 `运费核价助手` 标题并新增 `data-dhl-fuel-versions` 线上燃油版本核验。
  - `vercel_app/scripts/smoke.ts` 与 `scripts/test_dhl_fuel_watch.py` 已补齐 FedEx 2027、DHL 普通/特价与周燃油切换回归测试。

### 2. 本机保留、未提交公开仓库的资产
- `private_rates/`（已 `.gitignore`）：7 份原始 PDF、105 页逐页索引与衍生比价报告。
- 本地加工与可选脚本（保留在工作区未提交公开仓，避免含本机路径或内部文件名）：`scripts/index_rate_sources.py`、`scripts/fedex_2027.py`、`scripts/parcel_extras.py`、`scripts/rate_review.py`、`scripts/check_rate_matrix.py`、`scripts/auto_publish_demand.py` 及其测试、`docs/demand_auto_publish.md`、`docs/dhl_fuel_and_private_repo.md`、`docs/rate_review_2027.md`、`AGENTS.md`。
- 本机 Mac `LaunchAgent`（`com.fedex.demand-pdf`）未改动，仍只做每月 1/15 日存档。

### 3. 后续维护要点
- **`2027-02-05` 前后**：复核 DHL 需求附加费合同免费期是否续期或转为收费，按需更新 `vercel_app/data/dhl_rates.json` 的 `demandFreeUntil` 或接入需求费单价。
- **GitHub 仓库可见性**：当前仍为公开仓（用户暂不私有化）；后续若切私有仓，参考本机 `docs/dhl_fuel_and_private_repo.md` 先切健康检查授权读取与 Vercel CLI 发布。

---

## 历史记录：2026-12-23 Root Cause Summary (Dec 19–22 Failures)

- Production Vercel app (`https://microsensor-fedex.vercel.app/`) remained healthy and served the `2026-12-21 至 2026-12-27` fuel schedule (`39.00%` FedEx + `3.00%` buffer = `42.00%` tool rate), previously staged in `origin/main` commit `2ca0cd3`.
- Starting 2026-12-19, `www.eia.gov/dnav/pet/hist/LeafHandler.ashx?f=W&n=PET&s=EER_EPJK_PF4_RGC_DPG` began returning `HTTP 403` to cloud/datacenter egress IPs (both GitHub Actions runners and the Cloudflare Worker `fedex-fuel-surcharge-checker`).
- Because `fuel-watchdog.yml` ran `PREPARE_NEXT` twice daily (`17 8,23 * * *`) against that HTML endpoint, and the Cloudflare Worker had no XLS fallback, both `fuel-watchdog.yml` and daily `rate-audit.yml` (`scripts/08_health_check.py`) reported failures even though production rates were current.

## 2. Changes Completed (Merged with Codex's Dec 22 Reliability Patch)

1. **Reconciled `origin/main` (`2ca0cd3`)** via clean fast-forward merge so `vercel_app/data/rate_config.json` keeps the `2026-12-21 至 2026-12-27` staged schedule alongside all Dec 22 reliability edits.
2. **Unified Official EIA Weekly XLS Fallback Across Python + Cloudflare Worker**:
   - Python (`scripts/06_check_fedex_fuel_official_sources.py`, `scripts/08_health_check.py`, `scripts/09_sync_fuel_config_from_worker.py`, `scripts/test_fuel_watchdog.py`): preserved Codex's Dec 22 strict XLS fallback (`EER_EPJK_PF4_RGC_DPGw.xls`, `xlrd==2.0.2`), schedule validation, and split deployed/upcoming/Worker health checks.
   - Cloudflare Worker (`cloudflare/fuel-surcharge-worker/src/index.mjs`, `src/index.test.mjs`, `wrangler.toml`):
     - Added zero-dependency OLE2 + BIFF8 `.xls` parser (`parseEiaWorkbook`) with the exact same validation contract as Python (`Data 1` sheet, `Sourcekey == EER_EPJK_PF4_RGC_DPG`, weekly USGC title check, Friday-only ascending dates, positive finite prices).
     - Automatic fallback from `LeafHandler.ashx` to `EER_EPJK_PF4_RGC_DPGw.xls` on HTTP/parse failure; fails closed (`NEED_REVIEW`, never cached) when both fail or workbook validation fails.
     - Enabled `[observability]` and `[observability.traces]` in `wrangler.toml`.
3. **Reduced Redundant Watchdog Cron Polling**:
   - Updated `.github/workflows/fuel-watchdog.yml` `PREPARE_NEXT` cron from twice-daily (`17 8,23 * * *`) to Thu–Sun 16:17 Beijing time (`17 8 * * 0,4,5,6`), matching EIA's Wednesday US Eastern weekly publication window.
4. **Build Hygiene & Documentation**:
   - Added `*.tsbuildinfo` to `.gitignore`.
   - Updated `README.md`, `CHANGELOG.md`, `docs/operations_manual.md`, `docs/reliability.md`, and preserved `.github/workflows/quote-regression.yml` and `vercel_app/` reliability updates.

## 3. Local & Online Verification

- Python unit tests (`scripts/`): **19/19 passed**.
- Cloudflare Worker tests (`cloudflare/fuel-surcharge-worker/src/index.test.mjs`): **5/5 passed** (including HTTP 403 -> BIFF8 XLS fallback + cache HIT and fail-closed schema rejection).
- Live EIA XLS parity test (Worker JS OLE2/BIFF8 parser vs Python `xlrd` on live `EER_EPJK_PF4_RGC_DPGw.xls`): **exact match across 1,854 rows**, newest observation `2026-12-11` (`$2.886/gal` -> `2026-12-21 至 2026-12-27`, FedEx `39%`, tool `42%`).
- Next.js app (`vercel_app`): `npm run typecheck`, `npm run smoke`, and `npm run build` all **passed**.

## 4. Cloudflare Worker Live Observation & Health-Check Alignment

- Cloudflare Worker (`fedex-fuel-surcharge-checker`) was deployed (`Version ID: 52dc0b85-383a-4f04-bb76-2e3f8b64c9aa`) with the BIFF8 XLS fallback and observability enabled.
- Live `wrangler tail` confirmed that `www.eia.gov` returns `HTTP 403` to Cloudflare Workers egress on **both** `LeafHandler.ashx` and `EER_EPJK_PF4_RGC_DPGw.xls`, whereas GitHub Actions Ubuntu runners (`quote-regression.yml` `probe_eia=true`, Run `51227438331`) receive `HTTP 200` on `EER_EPJK_PF4_RGC_DPGw.xls`.
- Aligned `scripts/08_health_check.py` and `.github/workflows/rate-audit.yml` (installing `xlrd==2.0.2`) with `scripts/09_sync_fuel_config_from_worker.py`: when `/fuel-current` returns `NEED_REVIEW`, `08_health_check.py` falls back to `06_check_fedex_fuel_official_sources.py` (official EIA XLS) to independently recompute and verify live deployed rates, while still surfacing `worker_status` and `fuel_reference_source` in the JSON output and failing closed if both sources fail.
