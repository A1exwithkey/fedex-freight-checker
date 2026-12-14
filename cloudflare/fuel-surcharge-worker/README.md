# FedEx Fuel Surcharge Worker

Worker 查询 [EIA USGC 航空燃油周价格](https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx?f=W&n=PET&s=EER_EPJK_PF4_RGC_DPG)，套用 FedEx APAC 燃油表并加 3 个百分点。它只查询和缓存本周费率，不写 GitHub；GitHub Actions 更新网页打包配置，由 Vercel 自动部署。

## 定时和故障

- Worker 不再运行 Cron。`wrangler.toml` 使用空 Cron 列表，部署时移除旧触发。
- GitHub Actions watchdog 在周一白天、晚间及周二至周五早上分段兜底，具体时间见[运维手册](../../docs/operations_manual.md)。定时任务仅在本周费率尚未写入时才读取公开 `/fuel-current`；手动运行仍会复查。
- 缺少当前周、EIA 请求失败或燃油表无法匹配时，Worker 报 `NEED_REVIEW`，保留最近有效部署。故障可查 Cloudflare 日志和 GitHub Actions。页面在配置过期时显示复核提示。
- 成功结果缓存最多约 6 小时，超过适用周时立即视作失效。

## 接口

| 方法与路径 | 用途 |
| --- | --- |
| `GET /fuel-current` | 公开查看计算结果和适用周期 |
| `GET /check` | 直接检查 EIA 和费率表 |
| `POST /refresh-fuel-current` | 刷新有效结果缓存 |

除公开接口外，使用 `Authorization: Bearer <MANUAL_CHECK_TOKEN>`。已退役的 `/publish-fuel-config` 返回 404。

## 配置与发布

- Worker 不再需要旧的 `GITHUB_TOKEN`；`MANUAL_CHECK_TOKEN` 仍用于管理接口。燃油冗余 `FUEL_BUFFER_RATE` 由 `wrangler.toml` 配置。
- 首次发布前运行 `node --test cloudflare/fuel-surcharge-worker/src/index.test.mjs`（从仓库根目录）。
- 从本目录用已授权的 Wrangler 部署后，确认 Cron 清空、`/fuel-current` 正常、旧发布接口返回 404。
- 从旧版升级时，确认旧 Webhook 路径已返回 404。若旧 Bot 只用于 FedEx，可解绑指向此 Worker 的 Webhook，并清理本 Worker 的 `TELEGRAM_BOT_TOKEN` 与 `TELEGRAM_CHAT_ID`。共享 Bot 先核对实际归属。
