# Fuel Surcharge Automation

EIA USGC 航空燃油周价格 → Cloudflare Worker 套用 FedEx APAC 燃油表 → 提交 GitHub 燃油配置 → Vercel 部署。

- Worker 按现有两周滞后口径换算北京时间生效周期。工具费率合计为 FedEx 燃油费率加 3 个百分点。
- 公开接口只发布当前周有效状态。缺少数据、表区间未匹配或 GitHub 发布失败时，日志记录具体阶段，页面保留上次有效配置并显示过期提示。
- Cloudflare 用 `MON` 将三个触发明确配置为北京时间周一 08:00、10:00、12:00。GitHub Actions 保留周一 08:20、12:20，以及周四、周五 08:20。两条链路共用数据源，源数据延迟时均保留既有配置。
- 网页从部署内的 `vercel_app/data/rate_config.json` 按北京时间选择费率。如有预先写入的未来周配置，到日期后生效。
- 旺季附加费仍由人工复核 FedEx 大陆出口 PDF 并更新对应数据包。
- 本地复核使用 `python3 scripts/06_check_fedex_fuel_official_sources.py`，生产诊断使用 `python3 scripts/08_health_check.py`。

接口、凭据和部署验收见 [Worker README](../cloudflare/fuel-surcharge-worker/README.md)。
