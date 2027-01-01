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

## 旺季附加费 PDF

- Mac 本地任务每月 1 日和 15 日北京时间 16:37 从 [FedEx 中国公告](https://www.fedex.com/zh-cn/shipping/surcharges/demand-surcharge.html) 下载首页指向的中文版原件到 `~/FedEx-Demand-PDFs`。错过时在登录后或下一轮本地检查补查最近一期；成功后不重复联网。下载失败或同一生效日的原件变更时不覆盖；日志在 `~/Library/Logs/FedExDemand`。这个任务不修改报价配置。
- `scripts/demand_watchdog.py` 从 PDF 第一页读金额和生效区间，从说明页核验最低收费、产品定义与区域范围；按生效日保存文件链接和 SHA-256。公告中没有截止日时由下一版接替。明确过期但无接续版本时暂停报价。访问被拒、模板变化、异常涨跌、同日价格冲突或日期断档时任务失败，不覆盖旧表。未给截止日的旧表在公告不可用时可能滞后，需查看 Actions 失败记录。
- GitHub 已取消旺季定时下载。手动 `publish` 仅在变更且回归通过时发布版本表，不写协议数据。手动 `verify` 只在临时运行环境验证；定时或手动 `health` 只检查线上核价版本。已有旧标签页不下载新部署，跨周自动生效的前提是页面已加载包含下期数据的版本。
- GitHub 托管运行器可能收到 HTTP 200 的拒绝访问页。此时不能认定官方未更新。可在 Actions → FedEx demand and production checks → Run workflow 中填写来自供应商通知的官方英文 PDF 公开链接 `pdf_url`，先 `verify` 再 `publish`。不提交邮件内容、私有链接或令牌；若 PDF 本身不可读，保持旧表并复核。
- 离线测试：Python 3.12 安装 `pypdf==6.21.4`，执行 `python -B -m unittest discover -s scripts`、`npm --prefix vercel_app run smoke`。联网试读：`python scripts/demand_watchdog.py`。补录时用可重复的 `--pdf-url` 指定官方英文 PDF，只有显式加 `--write` 才改本地表。旧脚本 04 供历史 Excel 流程使用，不生成线上版本表。

在 macOS 上从仓库根目录安装或重装 PDF 下载任务：

```bash
python3 -m venv .venv
.venv/bin/python -m pip install pypdf==6.21.4
.venv/bin/python -B scripts/install_demand_download_agent.py
```

只手动下载一次可运行 `.venv/bin/python -B scripts/download_demand_pdf.py --now`。

## 燃油费自动更新

`cloudflare/fuel-surcharge-worker/` 和 GitHub watchdog 配合定时检查燃油费：

1. 读取 EIA 官方 USGC 航空燃油周价格
2. 套用 FedEx APAC 燃油附加费表
3. Worker 提供当前适用周查询，GitHub watchdog 提前准备下一适用周
4. GitHub Actions 在配置有变化时提交；Worker 不再写入
5. Vercel 连接 GitHub 后，监听 GitHub commit 自动部署
6. GitHub Actions 运行日志记录检查及发布状态

当前策略：

- 燃油费提前写入 `fuel_schedule`，保留最近四条，历史可通过 Git 回溯。页面、去重和健康检查优先按适用周读计划，根字段仅兼容旧配置。
- 到生效日期当天，网页按北京时间自动切换当前适用燃油费
- 网页打开时不实时抓 FedEx 或 EIA，避免首屏变慢

## 项目维护

- 系统架构：`docs/system_architecture.md`
- 历史问题、回归防线与剩余风险：[核价可靠性清单](docs/reliability.md)
- 数据版本清单：`docs/data_version_manifest.md`
- 运维手册：`docs/operations_manual.md`
- 发布检查清单：`docs/release_checklist.md`
- 燃油费自动更新方案：`docs/fuel_surcharge_automation_plan.md`
- Cloudflare Worker：`cloudflare/fuel-surcharge-worker/`
- 每次更新价格表、旺季附加费、燃油费、汇率逻辑或网页逻辑，都要更新 `CHANGELOG.md`

线上健康检查：

```bash
python3 scripts/08_health_check.py
```

该脚本会检查：

- Worker 当前燃油费
- GitHub 燃油与旺季计划、线上 HTML 携带的当前及待生效版本；周日缺少下周燃油视为异常。每天北京时间 09:30 计划执行。
- 官方燃油表公告链接变更时报告复核；`NO_TABLE_LINK` 或 `UNAVAILABLE` 不代表已确认官方对照表仍有效。
- 核价页面默认汇率及 ECB 参考接口状态

若结果不是 `OK`，优先按脚本输出定位链路断点。

燃油自动化兜底：

- Cloudflare Worker 只保留查询和缓存刷新接口，不配置 Cron；发布及定时任务由 GitHub Actions 负责。Worker 与 GitHub Actions 均支持在 EIA 历史网页失败时自动回退读取同一周度序列的官方 XLS。
- GitHub 每周四至周日北京时间 16:17（`17 8 * * 0,4,5,6`）检查 EIA 官方周价，数据可用即预存下周费率，只更新 `fuel_schedule`。数据未公布或未变化时不产生提交；网页到生效日才启用。
- GitHub Actions watchdog：北京时间周一 08:23、10:43、12:23、14:43、16:23、18:43、20:23、22:43，周二至周五 08:23。仅当本周费率未写入时才查询 Worker 并尝试同步 `rate_config.json`；手动运行始终复查。
- 本周未入库且 Worker 无法提供有效结果时，定时补查直接使用 EIA。预存、补查及 Worker 查询遇到 EIA 历史网页读取失败时，都会尝试同一周度序列的官方 XLS，不用旧观测补写未来周期。Python 工作流会安装 `xlrd==2.0.2`，Worker 内置零依赖 BIFF8 `.xls` 解析器。Cron 为计划时间，不保证准点执行。Cloudflare Worker 的发布独立于仓库推送。

## 当前风险点

- FedEx 燃油表目前由代码推导区间，后续应沉淀成显式 JSON/CSV 表并抽查。
- 反馈留言入口暂未接数据库，当前不作为正式反馈系统。
- 超过 68kg、偏远地区、特殊处理、税费等特殊案例仍需人工复核。
