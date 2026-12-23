# Data Version Manifest / 数据版本清单

本文档说明哪些数据是生产网页真实读取的数据，哪些只是历史加工产物。

## 生产数据版本如何核对

| 项目 | 版本或取值规则 | 来源文件 |
| --- | --- | --- |
| 网页版本 | UI 版本号和发布日期 | `vercel_app/lib/app-release.ts` |
| IP / IE 协议价 | 2026-01-05 | `vercel_app/data/fedex_ip_ie_data.json` |
| 旺季附加费 | 按北京时间选已生效版本。此次核对仓库最新记录为 2026-12-14；早于 2026-09-21 的报价保留历史规则 | `vercel_app/data/demand_schedule.json` + `vercel_app/lib/seasonal-surcharge.ts` |
| 燃油适用周、FedEx 费率、工具费率 | 按北京时间选 `fuel_schedule` 对应记录，由健康检查核对线上版本 | `vercel_app/data/rate_config.json` |
| 燃油冗余 | +3 个百分点 | `vercel_app/data/rate_config.json` |
| 汇率 | 核价页默认 6.5，可手动调整。ECB 为独立参考 | `vercel_app/data/rate_config.json` |

## 生产数据文件

### `vercel_app/data/fedex_ip_ie_data.json`

用途：

- 国家/地区 alias
- IP / IE 分区
- IP / IE 固定费率
- IP / IE 每公斤费率
- 国家/地区对应的旺季大区

这是网页报价核心数据。

### `vercel_app/data/demand_schedule.json`

保存 2026-09-21 起的旺季附加费版本，包括生效区间、各区 IP/IE 费率、每票最低收费、官方原件链接和校验摘要。Mac 下载到 `~/FedEx-Demand-PDFs` 的中文版是原件档案，不是线上运行数据。

### `vercel_app/data/rate_config.json`

用途：

- 配置版本日期（非 UI 发布日期）
- 协议价日期
- 兼容旧配置的燃油字段和按日期取用的 `fuel_schedule`
- 默认汇率
- 燃油自动更新来源说明

这是燃油和默认汇率配置的核心数据。

## 历史和加工数据

| 路径 | 说明 |
| --- | --- |
| `data_raw/` | 原始 PDF 和人工提供资料 |
| `data_processed/` | CSV / JSON 中间数据，供复核和生成使用 |
| `outputs/` | 历史 Excel 输出 |
| `app/streamlit_app.py` | Streamlit 历史版本 |
| `scripts/01_*` - `07_*` | 数据提取、Excel 生成、网页 JSON 生成脚本 |

历史数据不应被生产网页直接读取。

## 健康检查

运行：

```bash
python3 scripts/08_health_check.py
```

检查内容：

- Cloudflare Worker 当前燃油周和费率
- GitHub `rate_config.json` 当前燃油周和费率
- 线上网页是否包含当前及已预存的燃油与旺季版本
- 核价页默认汇率是否为 6.5

若健康检查失败，按顺序定位：

```text
Worker 旧 → 检查 EIA 数据、费率查表和 Worker 查询状态
Worker 新、GitHub 旧 → 查 GitHub 燃油同步任务及配置提交
GitHub 新、网页旧 → Vercel 自动部署或缓存问题
本地下载 PDF、网页旧 → 检查是否已人工验证并提交旺季版本表
ECB 参考日期旧 → 查看 ECB 原始源是否已发布新日期
```
