# Handoff for Codex — `fedex-freight-checker` (2026-12-23)

## 1. Root Cause Summary (Dec 19–22 Failures)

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
