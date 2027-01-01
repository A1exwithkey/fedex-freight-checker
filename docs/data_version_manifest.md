# Data Version Manifest / 数据版本清单

本文档说明生产网页（UI v4.0）真实读取的运行时数据文件及其更新机制。

## 生产数据版本核对

| 项目 | 版本或取值规则 | 运行时真源 |
| --- | --- | --- |
| 网页版本 | UI v4.0（2027-01-01） | `vercel_app/lib/app-release.ts` |
| FedEx IP / IE 协议价 | 2027-01-04（27 分区，支持 IP/IE 独立分区） | `vercel_app/data/fedex_ip_ie_data.json` |
| FedEx 旺季 / 需求附加费 | 按北京时间选已生效版本（当前最新 `2026-12-28`）；由 Mac LaunchAgent 每周一/四自动校验发布 | `vercel_app/data/demand_schedule.json` |
| FedEx APAC 燃油阶梯表 | Effective May 18, 2026（显式 98 档表，供自动化查表） | `vercel_app/data/fedex_fuel_table.json` |
| FedEx 燃油周计划与默认汇率 | GitHub Actions 直连 EIA 周度 XLS 提前预存近 4 周；燃油冗余 +3%，默认汇率 6.5 | `vercel_app/data/rate_config.json` |
| DHL 出口协议价与重货特价 | 2027-01-01（9 分区、233 目的地；美欧 ≥20.1kg 重货特价；合同需求费免期预计至 `2027-02-05`） | `vercel_app/data/dhl_rates.json` |
| DHL 燃油周计划 | GitHub Actions 直连 MyDHL+ 中国官网提前预存近 4 周；燃油冗余 +3% | `vercel_app/data/dhl_fuel_schedule.json` |

## 历史和本机资料（不供线上网页读取）

| 路径 | 说明 |
| --- | --- |
| `private_rates/`（已 `.gitignore`） | 本机私密原件 PDF、逐页索引与比价分析，不提交公开仓库 |
| `data_raw/`、`data_processed/`、`outputs/` | 早期加工数据与历史 Excel 输出 |
| `app/streamlit_app.py` | 已退役的 Streamlit 历史版本 |
| `cloudflare/fuel-surcharge-worker/` | 已退场出同步主链路的旧查询 Worker（仅留历史代码与单测） |

## 每日线上健康检查

运行：

```bash
python3 scripts/08_health_check.py
```

检查范围：

- FedEx 燃油三方核对：官方 EIA 周度 XLS vs GitHub `rate_config.json` vs 线上网页 `data-fuel-versions`（含周日下周预存检查）
- DHL 燃油三方核对：MyDHL+ 官网 vs GitHub `dhl_fuel_schedule.json` vs 线上网页 `data-dhl-fuel-versions`（含周日下周预存检查）
- FedEx 旺季版本核对：GitHub `demand_schedule.json` vs 线上网页 `data-demand-versions`
- DHL 需求费免期倒计时：距离 `demandFreeUntil` 不足 7 天自动预警 `EXPIRING_SOON`，过期报 `EXPIRED`
- 页面身份与默认汇率 `1 USD = 6.5 CNY`
