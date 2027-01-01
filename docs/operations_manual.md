# Operations Manual / 运维手册

## 当前主线

- 网页：Vercel / Next.js（`vercel_app/`，UI v4.0），绑定 `https://microsensor-fedex.vercel.app/`，监听 GitHub `main` 自动部署。
- 燃油自动同步：GitHub Actions `.github/workflows/fuel-watchdog.yml` 独立同步 FedEx（直连 EIA 周度 XLS + `fedex_fuel_table.json`）与 DHL（直连 MyDHL+ 中国官网），互不阻断。Cloudflare Worker 已退出同步主链路。
- 需求附加费自动发布：Mac 本机 LaunchAgent `com.fedex.demand-pdf` 每周一、周四 16:37 执行 `scripts/auto_publish_demand.py --publish`（存档中文 PDF → 校验英文 PDF 并跑 `smoke.ts` → 自动提交 GitHub `demand_schedule.json` → 验真线上版本）。
- 每日健康检查：GitHub Actions `.github/workflows/rate-audit.yml` 每天北京时间 09:30 执行 `scripts/08_health_check.py`。

## 常用运维命令

### 1. 线上全链路健康检查

```bash
.venv/bin/python -B scripts/08_health_check.py
```

输出为 JSON，重点看：
- `status` / `deployed_rates_status` / `upcoming_rates_status`
- `official_vs_github_fedex_fuel` 与 `official_vs_github_dhl_fuel`（双承运商官网三方比对）
- `dhl_demand_free_status`（`OK` / `EXPIRING_SOON` 提前 7 天预警 / `EXPIRED`）

### 2. 手动复核或同步燃油

```bash
# 查看 EIA 实时推导结果
.venv/bin/python -B scripts/06_check_fedex_fuel_official_sources.py

# 本地同步 FedEx 当周 / 预存下周
.venv/bin/python -B scripts/09_sync_fuel_config_from_worker.py
.venv/bin/python -B scripts/09_sync_fuel_config_from_worker.py --prepare-next-week

# 本地同步 DHL 周燃油缓存
.venv/bin/python -B scripts/dhl_fuel_watch.py --sync
```

### 3. Mac 需求附加费定时任务管理

```bash
# 安装 / 重载自动发布模式（周一、周四 16:37 + 每 30 分钟补查）
.venv/bin/python -B scripts/install_demand_download_agent.py

# 如需临时退回“仅下载不发布”
.venv/bin/python -B scripts/install_demand_download_agent.py --archive-only

# 查看日志与状态
launchctl print gui/$(id -u)/com.fedex.demand-pdf
tail -n 30 ~/Library/Logs/FedExDemand/publish.log ~/Library/Logs/FedExDemand/publish.err
```

### 4. 更新协议价或 DHL 免期

- **FedEx 协议价**：更新 `vercel_app/data/fedex_ip_ie_data.json` 与 `rate_config.json` 的 `ip_rate_effective_date`。
- **FedEx APAC 燃油阶梯表换表**：更新 `vercel_app/data/fedex_fuel_table.json` 与 `rate_config.json` 的 `fuel_table_url`。
- **DHL 协议价 / 免期到期（2027-02-05 前后）**：更新 `vercel_app/data/dhl_rates.json` 的 `demandFreeUntil` 或费率表。
- 每次变更前必跑：

```bash
.venv/bin/python -B -m unittest discover -s scripts
npm --prefix vercel_app run typecheck
npm --prefix vercel_app run smoke
npm --prefix vercel_app run build
```

## 安全纪律

- 严禁提交 `.env`、`private_rates/`、API Key、Token 或内部原件 PDF 到公开仓库。
- 写入 `vercel_app/data/` 的运行时 JSON 须剥离内部公司名与原件文件名。
