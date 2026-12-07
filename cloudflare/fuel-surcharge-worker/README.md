# FedEx Fuel Surcharge Worker

Worker 读取 [EIA USGC 航空燃油周价格](https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx?f=W&n=PET&s=EER_EPJK_PF4_RGC_DPG)，套用 FedEx APAC 燃油表，并加上 3 个百分点的工具冗余。当结果覆盖北京时间当前周且配置有变化时，Worker 将 `vercel_app/data/rate_config.json` 提交到 GitHub，由 Vercel 部署。页面使用打包配置。

## 定时和故障

- Cloudflare Cron 使用 UTC。应配置 `0 0 * * MON`、`0 2 * * MON`、`0 4 * * MON`，对应北京时间周一 08:00、10:00、12:00。旧表达式中的 `1` 表示周日，2026-12-06 的 Cron Events 已证实该偏移。
- GitHub Actions watchdog 读取公开 `/fuel-current`。保留北京时间周一 08:20、12:20，以及周四、周五 08:20。周五补查在 2026-12-04 实际写入了新配置。
- 2026-12-07 已在生产控制台替换三个旧触发并刷新核对，首次计划运行是 2026-12-14。待 Cron Events 证实周一实际执行且完成有效周写入后，再考虑删除 GitHub 周一 08:20；继续保留周一 12:20 及周四、周五的补查。
- 缺少当前周、EIA 请求失败或燃油表无法匹配时，Worker 报 `NEED_REVIEW`，保留最近有效部署。故障可查 Cloudflare 日志和 GitHub Actions。页面在配置过期时显示复核提示。
- 成功结果缓存最多约 6 小时，超过适用周时立即视作失效。重复发布相同结果不会产生新提交。

## 接口

| 方法与路径 | 用途 |
| --- | --- |
| `GET /fuel-current` | 公开查看计算结果和适用周期 |
| `GET /check` | 直接检查 EIA 和费率表 |
| `POST /refresh-fuel-current` | 刷新有效结果缓存 |
| `POST /publish-fuel-config` | 检查并在需要时发布 GitHub 配置 |

除公开接口外，使用 `Authorization: Bearer <MANUAL_CHECK_TOKEN>`。发布接口返回 `github_update`，跳过或失败时返回非 2xx。

## 配置与发布

- `GITHUB_TOKEN` 用于当前仓库 Contents 读写，`MANUAL_CHECK_TOKEN` 用于管理接口。两者在 Worker Secrets 管理。
- 可选变量为 `GITHUB_OWNER`、`GITHUB_REPO`、`GITHUB_BRANCH`。燃油冗余 `FUEL_BUFFER_RATE` 由 `wrangler.toml` 配置。
- 首次发布前运行 `node --test cloudflare/fuel-surcharge-worker/src/index.test.mjs`（从仓库根目录）。
- 从本目录用已授权的 Wrangler 部署后，复核 Cron、`/fuel-current` 和 GitHub → Vercel 链路。
- 从旧版升级时，确认旧 Webhook 路径已返回 404。若旧 Bot 只用于 FedEx，可解绑指向此 Worker 的 Webhook，并清理本 Worker 的 `TELEGRAM_BOT_TOKEN` 与 `TELEGRAM_CHAT_ID`。共享 Bot 先核对实际归属。
