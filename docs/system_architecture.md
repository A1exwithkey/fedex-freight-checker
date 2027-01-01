# System Architecture / 系统架构

本文档定义 `fedex-freight-checker`（v4.0）当前生产主线，避免与早期 Excel、Streamlit、Cloudflare Worker 等历史阶段混淆。

## 当前定位

内部 FedEx + DHL 国际出口运费快速预估工具，生产主线由以下 4 部分组成：

```text
Vercel / Next.js 网页（vercel_app/，UI v4.0）
+ 6 份结构化 JSON 运行时费率数据（vercel_app/data/）
+ GitHub Actions 双承运商解耦燃油自动同步与每日三方健康检查
+ Mac 本机 LaunchAgent（每周一/四 16:37 需求附加费存档 + 校验 + 自动发布）
+ Supabase 轻量访问/试算统计
```

> 注：自 2026-12-17 起连续三周全部燃油预存均由 GitHub Actions 直连 EIA 完成，Cloudflare Worker 因出口持续被 EIA 403 拦截已正式退出同步与健康检查主链路。

## 主线目录

| 目录 / 文件 | 作用 | 是否生产主线 |
| --- | --- | --- |
| `vercel_app/` | Next.js v4.0 网页应用 | 是 |
| `vercel_app/data/fedex_ip_ie_data.json` | FedEx 2027 IP / IE 协议价与 27 分区 | 是 |
| `vercel_app/data/demand_schedule.json` | FedEx 旺季 / 需求附加费版本表 | 是 |
| `vercel_app/data/fedex_fuel_table.json` | FedEx APAC 燃油阶梯表（显式 JSON） | 是 |
| `vercel_app/data/rate_config.json` | FedEx 燃油周缓存与默认汇率 | 是 |
| `vercel_app/data/dhl_rates.json` | DHL 2027 协议价、重货特价与免期配置 | 是 |
| `vercel_app/data/dhl_fuel_schedule.json` | DHL 中国每周燃油缓存 | 是 |
| `vercel_app/lib/calculator.ts` | FedEx 核价核心逻辑 | 是 |
| `vercel_app/lib/dhl-quote.ts` | DHL 核价与重货特价逻辑 | 是 |
| `.github/workflows/fuel-watchdog.yml` | FedEx 与 DHL 解耦周燃油自动同步 | 是 |
| `.github/workflows/rate-audit.yml` | 每日 09:30 三方健康检查 | 是 |
| `.github/workflows/quote-regression.yml` | 每次推送只读回归检查 | 是 |
| `scripts/06_*`、`08_*`、`09_*`、`dhl_fuel_watch.py` | 燃油同步与健康检查脚本 | 是 |
| `scripts/demand_watchdog.py`、`download_demand_pdf.py`、`auto_publish_demand.py` | Mac 需求附加费闭环发布脚本 | 是（本机触发） |
| `cloudflare/fuel-surcharge-worker/` | 历史查询 Worker（已退出主链路） | 否，历史留存 |
| `app/`、`data_processed/`、`outputs/` | 历史 Streamlit / Excel 资产 | 否，归档 |

## 关键自动化数据流

### 1. 每周燃油自动缓存（GitHub Actions · 解耦互不阻断）

```text
每周四–周日 16:17 提前预存 + 周一–周五补查（fuel-watchdog.yml）
  ├── FedEx 独立步骤：EIA 官方周度 XLS（HTML 回退）→ fedex_fuel_table.json → rate_config.json
  └── DHL   独立步骤：MyDHL+ 中国官网 → dhl_fuel_schedule.json
        ↓ 任一成功变更即单独/合并提交 main → Vercel 自动部署 → 网页按北京时间切周
```

### 2. 需求附加费自动发布（Mac LaunchAgent）

```text
每周一 / 周四 16:37（com.fedex.demand-pdf，每 30 分钟补查漏跑）
  → 下载中文原件存档至 ~/FedEx-Demand-PDFs
  → 拉取对应官方英文 PDF（支持公告列表自动回退）→ 解析校验 + 临时沙盒跑 smoke.ts
  → GitHub Contents API 更新 demand_schedule.json → Vercel 部署 → 校验线上 data-demand-versions
```

### 3. 前端核价公式（FedEx 与 DHL 统一）

```text
最终 USD = (基础运费 + 旺季 / 需求附加费) × (1 + 承运商燃油率) × (1 + 额外冗余) ÷ 汇率
```

- 两家燃油均在各自官网当周费率基础上加 3 个百分点；全渠道共用默认 10% 额外冗余与 6.5 汇率。
- DHL 需求费在 `demandFreeUntil`（预计 `2027-02-05`）前按 `0` 计算；到期后平滑降级：页面与复制文案均醒目提示「未含 DHL 需求费，需核实」，但仍保留按 `0` 计算的参考总价避免业务中断。
