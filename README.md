# fedex-freight-checker / 运费核价助手

当前网页界面版本：UI v4.0。费率日期以页面「数据参考」和配置文件为准。

这是一个内部 FedEx + DHL 国际出口运费快速预估工具。当前生产主线是 Vercel / Next.js 网页版；Excel 和 Streamlit 版本保留为历史验证资产，不再作为线上入口。

## 当前状态

- 版本：UI v4.0（2027-01-01）。FedEx 与 DHL 燃油适用周分别见 `vercel_app/data/rate_config.json` 与 `vercel_app/data/dhl_fuel_schedule.json`，生产版本以 Vercel 部署记录为准。
- 协议价与需求附加费：FedEx 协议价已更新至 `2027-01-04`，旺季附加费已更新至 `2026-12-28`（`vercel_app/data/demand_schedule.json`）；DHL 协议价为 `2027-01-01`（`vercel_app/data/dhl_rates.json`，合同需求费免费期预计至 `2027-02-05`）。报价按北京时间自动选择生效周，已打开页面每分钟及切回前台时复查本地日期。
- 是否在用：在用，本机 `PROJECT_INVENTORY.md` 真值表标记为当前线上主线；本地旧仓库 `fedex-freight-checker` 已归档。
- 入口：主网址 <https://microsensor-fedex.vercel.app/>、备用网址 <https://vercelapp-brown-mu.vercel.app/>。统计可用性取决于部署的 Supabase 环境配置。
- 上下游：上游为 `data_raw/` FedEx 协议价 / 旺季附加费 / 燃油表 PDF 与 EIA USGC 周价格（经 Cloudflare Worker 读取）；运行时数据为 `vercel_app/data/*.json`；下游为 Vercel 部署（GitHub push 自动触发）和 Supabase 使用统计。
- 仓库说明：本地目录名为 `fedex-freight-checker-cloud`，GitHub 远程仓库名为 `fedex-freight-checker`（PUBLIC），两者是同一项目；不要与已归档的本地旧仓库混淆。

线上地址：

- 主网址：<https://microsensor-fedex.vercel.app/>
- 备用网址：<https://vercelapp-brown-mu.vercel.app/>

## 业务范围

包含：

- 中国 FedEx 国际出口（IP / IE 包裹，0.5–20.5kg 固定档，>20.5kg 整公斤按公斤计费）
- 中国 DHL 环球快递出口包裹（0.5–30kg 固定档，>30kg 整公斤按公斤计费）与美欧重货特价参考（≥20.1kg，建议单独核实）
- FedEx 旺季附加费（按查表重量与最低收费）与 DHL 合同需求附加费（免费期内计 0，过期提示复核）
- 两家各自燃油附加费（官方周费率 + 3%）与全渠道共用额外冗余（默认 10%）
- CNY/USD 汇率（默认 6.5，支持手动调整）

不包含：

- IPE
- 进口
- 第三方支付
- 重货
- 快递封、快递袋
- 税费、偏远地区附加费、特殊处理费等其它附加费

## 当前网页

网页目录：

```text
vercel_app/
```

生产主线：

```text
vercel_app/
cloudflare/fuel-surcharge-worker/
vercel_app/data/
```

历史资产：

```text
app/streamlit_app.py
data_processed/
outputs/
scripts/01_* - 07_*
```

本地启动：

```bash
cd vercel_app
npm install
npm run dev
```

本地验证：

```bash
cd vercel_app
npm run smoke
npm run build
```

部署方式：

- Vercel 项目：`microsensor-fedex`
- GitHub 有新 commit 后，Vercel 自动部署 Production
- Vercel Domains 已绑定 `microsensor-fedex.vercel.app`

## 输入输出

输入：

- `destination`：目的地，下拉或手输
- `weight_kg`：实际重量 kg，保留两位小数
- `fuel_surcharge_rate`：燃油附加费率，默认读取配置
- `redundancy_rate`：额外冗余比例，默认 10%，内部等价于乘数 1.1
- `exchange_rate_cny_usd`：每 1 USD 对应的 CNY，默认 6.5，可在报价页面手动调整

输出：

- IP 报价
- IE 报价
- 匹配国家/地区
- IP / IE 分区
- 旺季大区
- 查表重量
- 基础运费 CNY
- 旺季附加费 CNY
- 燃油附加费 CNY
- 额外冗余 CNY
- 最终 CNY
- 最终 USD
- 状态：`OK` 或 `Need Review`

计算公式：

```text
Final USD = (Base Freight CNY + Seasonal Surcharge CNY) × (1 + Fuel Rate) × (1 + Redundancy Rate) / Exchange Rate
```

## 美国逻辑

- `U.S. Western Region` / `美国西部` = Zone 1
- `美国其他地区` = Zone 2
- 用户输入 `USA` / `United States` / `美国` 默认映射为美国其他地区 Zone 2
- 只有明确输入美国西部，或后续增加邮编判断，才映射 Zone 1

## 数据和版本

- 网页版本：UI v4.0（2027-01-01）。费率配置版本日期见 `rate_config.json` 的 `web_version`。
- FedEx IP / IE 协议价：2027-01-04；DHL 环球快递协议价：2027-01-01。
- 旺季 / 需求附加费：FedEx 按日期从公告版本表取 IP/IE 单价及最低收费；DHL 合同免费期预计至 2027-02-05，到期后页面提示复核。
- 燃油冗余：FedEx 与 DHL 各自官方周燃油费 + 3%；全渠道共用额外冗余 10%。
- 燃油周期和费率分别见 `vercel_app/data/rate_config.json` 与 `vercel_app/data/dhl_fuel_schedule.json`（均由 GitHub Actions `fuel-watchdog.yml` 提前预存近 4 周）。过期时页面提示复核。
- 汇率：默认 1 USD = 6.5 CNY。手动输入即时改变 USD 报价，CNY 明细保持原计算结果。刷新恢复默认值。ECB 接口用于独立参考与运维诊断。

网页运行数据：

- `vercel_app/data/fedex_ip_ie_data.json`
- `vercel_app/data/demand_schedule.json`
- `vercel_app/data/fedex_fuel_table.json`
- `vercel_app/data/rate_config.json`
- `vercel_app/data/dhl_rates.json`
- `vercel_app/data/dhl_fuel_schedule.json`

历史加工数据：

- `data_processed/`
- `outputs/`

数据版本清单：

- `docs/data_version_manifest.md`

## 统计

网页底部显示：

- 访问人数
- 打开次数
- 试算次数

统计链路：

- 前端调用 `vercel_app/app/api/stats/route.ts`
- Vercel Serverless Function 写入 Supabase
- Supabase 表结构见 `vercel_app/supabase_usage_stats.sql`

说明：

- Vercel Analytics 用来看页面访问趋势。
- Supabase 统计用于网页底部的业务计数。
- 这两套统计口径不同，不要混用。

## 旺季附加费自动存档与发布

- Mac 本地任务 `com.fedex.demand-pdf` 每周一、周四北京时间 16:37（每 30 分钟补查漏跑）执行 `scripts/auto_publish_demand.py --publish`：先从 FedEx 中国公告下载中文版原件存档到 `~/FedEx-Demand-PDFs`，再拉取同生效日官方英文 PDF（支持公告列表自动回退）解析校验并在临时沙盒跑完 `smoke.ts` 后，自动通过 GitHub API 更新 `vercel_app/data/demand_schedule.json`、等待 Vercel 部署并核验线上 `data-demand-versions`；日志位于 `~/Library/Logs/FedExDemand/publish.log`。
- 如需退回“仅下载存档、不发布”，可执行 `.venv/bin/python -B scripts/install_demand_download_agent.py --archive-only`。

在 macOS 上安装或重装自动发布任务：

```bash
python3 -m venv .venv
.venv/bin/python -m pip install pypdf==6.21.4
.venv/bin/python -B scripts/install_demand_download_agent.py
```

## 燃油费自动更新（FedEx + DHL 解耦同步）

GitHub Actions（`.github/workflows/fuel-watchdog.yml`）直接负责双承运商周燃油自动同步（Cloudflare Worker 已退出同步主链路）：

1. **FedEx**：直连 EIA 官方周度 XLS（失败回退 HTML），套用显式阶梯表 `vercel_app/data/fedex_fuel_table.json`（+3% 燃油冗余），更新 `vercel_app/data/rate_config.json` 的 `fuel_schedule`（近 4 周）。
2. **DHL**：独立步骤调用 `scripts/dhl_fuel_watch.py --sync` 直连 MyDHL+ 中国官网，更新 `vercel_app/data/dhl_fuel_schedule.json`（近 4 周，网页侧 +3% 燃油冗余）。
3. **解耦提交**：两家互不阻断，任一方有变更即自动提交 `main` 并触发 Vercel 部署；网页打开时不实时抓外网，按北京时间自动切周。
4. **调度节奏**：每周四至周日北京时间 16:17 提前预存下周；周一错峰与周二至周五 08:23 做当周补查。

## 项目维护与健康检查

- 系统架构：`docs/system_architecture.md`
- 核价可靠性清单：[reliability.md](docs/reliability.md)
- 数据版本清单：`docs/data_version_manifest.md`
- 运维手册：`docs/operations_manual.md`
- 燃油自动化方案：`docs/fuel_surcharge_automation_plan.md`

每日线上健康检查（每天北京时间 09:30 自动执行）：

```bash
.venv/bin/python -B scripts/08_health_check.py
```

覆盖 FedEx 燃油三方核对（EIA vs GitHub vs 线上）、DHL 燃油三方核对（MyDHL+ vs GitHub vs 线上）、周日下周预存检查、旺季版本核对、DHL 需求费免期到期前 7 天预警与默认汇率检查。

## 当前注意事项

- DHL 合同需求费免费期预计至 `2027-02-05`；到期后页面自动平滑降级（顶部与复制文本醒目提示「未含 DHL 需求费，需核实」，仍按需求费 0 输出参考价），且健康检查会在到期前 7 天提前预警。
- 超过 68kg、单件超 25kg / 最长边超 100cm、偏远地区、电池件及税费仍需人工复核。
