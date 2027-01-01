# Fuel Surcharge Automation / 燃油自动更新方案

## 当前机制（v4.0，已去 Cloudflare Worker 依赖）

- **FedEx 燃油**：GitHub Actions（`.github/workflows/fuel-watchdog.yml`）直连官方 EIA 周度 XLS（`EER_EPJK_PF4_RGC_DPGw.xls`，失败回退 HTML），套用显式阶梯表 `vercel_app/data/fedex_fuel_table.json`（两周滞后口径）+ 3% 燃油冗余，写入 `vercel_app/data/rate_config.json` 的 `fuel_schedule`（滚动保留近 4 周）。
- **DHL 燃油**：同一工作流内的独立解耦步骤调用 `scripts/dhl_fuel_watch.py --sync`，直连 MyDHL+ 中国官网抓取当周及下周公示费率，写入 `vercel_app/data/dhl_fuel_schedule.json`（滚动保留近 4 周，工具侧加 3% 燃油冗余）。
- **解耦提交**：FedEx 与 DHL 分别执行并独立判断变更；任一方成功更新即立即提交推送并触发 Vercel 部署，不会因另一方官网临时抖动而被阻断。
- **调度节奏**：
  - 提前预存：每周四至周日北京时间 16:17（`17 8 * * 0,4,5,6`）
  - 当周补查：北京时间周一 08:23、10:43、12:23、14:43、16:23、18:43、20:23、22:43，周二至周五 08:23
  - 网页打开时不实时抓外网，按北京时间自动选用已缓存生效周。
- **历史说明**：Cloudflare Worker 因出口持续被 EIA 返回 HTTP 403，自 2026-12-17 起连续三周未参与自动预存，已退出同步与健康检查主链路。
