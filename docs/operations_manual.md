# Operations Manual

## 目标

这份文档说明如何维护 `fedex-freight-checker`，避免协议价、旺季附加费、燃油费、汇率、统计和网页版本混在一起。

当前主线：

- 网页：Vercel / Next.js，目录 `vercel_app/`
- 运行数据：`vercel_app/data/` 下的协议价、旺季附加费版本表和燃油配置。
- 统计：Vercel API 写入 Supabase
- 燃油费：GitHub Actions 定时检查，变化时更新配置，Vercel 自动部署。Cloudflare Worker 仅提供查询。

长期维护前提：

- `vercel_app/` 必须被 Git 跟踪并推送到 GitHub。
- Vercel 项目必须连接 GitHub 仓库，Root Directory 为 `vercel_app`。
- GitHub Actions 是自动更新 `vercel_app/data/rate_config.json` 的唯一写入方。
- 不再用手动 `vercel deploy` 快照作为长期生产发布方式。

## 常规更新流程

遇到自动化失败先看[核价可靠性清单](reliability.md)，依次区分取数、配置入库和生产展示。只读回归检查不会写 GitHub 或部署；需要验证 GitHub 是否能直接读取 EIA XLS 时，可手动运行 `FedEx quote regression` 的可选探针。

### 1. 更新 IP / IE 协议价

适用场景：FedEx 给了新的中国出口 IP / IE 协议价文件。

1. 把源文件放到 `data_raw/`。
2. 更新对应提取脚本和版本日期。
3. 确认仍只读取：
   - 中国 FedEx 国际出口
   - FedEx IP / IE
   - 包裹价格
4. 重新生成网页数据：

```bash
python3 scripts/07_build_vercel_ip_ie_data.py
```

5. 检查 `vercel_app/data/fedex_ip_ie_data.json`。
6. 运行网页烟测：

```bash
cd vercel_app
npm run smoke
npm run build
```

7. 更新 `CHANGELOG.md`。

### 2. 更新旺季附加费

适用场景：FedEx 发布新的 Demand Surcharge / 旺季附加费 PDF。

1. Mac 每月 1 日、15 日北京时间 16:37 检查中文公告，将新版原件存到 `~/FedEx-Demand-PDFs`。GitHub 不再定时下载旺季 PDF。下载只存档，不改线上报价。
2. 确认需上线时，取得同版官方英文 PDF。用 `scripts/demand_watchdog.py --pdf-url` 校验人民币出口列、IP/IE 费率、最低收费、生效周期和区域脚注；不使用进口或 G3P 费率。
3. 验证通过后，加 `--write` 更新 `vercel_app/data/demand_schedule.json`。常规费率调整不用重建 `fedex_ip_ie_data.json`；区域或服务定义变化时，停更并人工核对映射。
4. 运行 `npm --prefix vercel_app run smoke` 和 `npm --prefix vercel_app run build`。核对版本表后提交推送，由 Vercel 部署并按北京时间生效。GitHub 仍保留手动验证和发布入口，但若云端无法读取官方文件，走本地验证。

### 3. 更新燃油附加费

当前规则：

- FedEx 官网燃油费 + 3% 冗余
- 网页读取 `vercel_app/data/rate_config.json`
- `fuel_schedule` 可提前写入下一适用周
- 到生效日当天，网页按北京时间自动切换适用周

自动检查方式：

1. GitHub Actions 直接读取 EIA 预存下周，缺本周缓存时可通过 Cloudflare 查询。
2. 套用 FedEx APAC 燃油附加费表。
3. 计算 FedEx 官网燃油费和官网 +3% 后的工具值。
4. 如果配置变化，由 GitHub Actions 更新 `vercel_app/data/rate_config.json`。
5. GitHub 有新 commit 后，Vercel 自动部署。
6. GitHub Actions 日志记录检查和更新结果。

当前定时：

- Cloudflare Worker 不再使用 Cron，查询接口仍提供本周费率，并在 EIA 历史网页失败时自动回退解析同一周度序列官方 XLS。
- GitHub Actions watchdog：北京时间周一 08:23、10:43、12:23、14:43、16:23、18:43、20:23、22:43，以及周二至周五 08:23。
- 提前准备：每周四至周日北京时间 16:17（`17 8 * * 0,4,5,6`）；也可手动运行 watchdog 的 `prepare-next` 模式。只预存有匹配 EIA 观测的下周费率，未变化不写；不改变当周报价，到日由网页自动选用。

若本周费率已写入，定时任务记录 `ALREADY_CURRENT` 后退出；否则通过公开 `/fuel-current` 读取本周有效结果并提交。手动运行不跳过复查，适用于核对同周数据修订。两条路径共用 Worker 和 EIA 数据源，不修改费率口径。GitHub 的实际运行时间可能晚于 Cron，核对时优先看日志的触发表达式、执行时间和写入结果。

本地复核命令：

```bash
python3 scripts/06_check_fedex_fuel_official_sources.py
```

线上健康检查：

```bash
python3 scripts/08_health_check.py
```

按 Worker 公开结果同步本地配置：

```bash
python3 scripts/09_sync_fuel_config_from_worker.py
```

Cloudflare Worker 详见：

```text
cloudflare/fuel-surcharge-worker/README.md
```

### 4. 更新汇率

网页初始汇率来自 `vercel_app/data/rate_config.json`，默认 1 USD = 6.5 CNY。手动修改后即时换算两个服务的 USD，刷新恢复默认值。汇率无效时保留 CNY 明细，USD 待复核。

ECB 参考汇率接口位于 `vercel_app/app/api/exchange-rate/route.ts`，供运维健康检查查看。

### 5. 更新网页

网页入口：

```bash
cd vercel_app
npm run dev
```

原则：

- 不扩大业务范围。
- 不增加 IPE、进口、重货等服务。
- 销售常看的结果放上面，细节放下面。
- 改 UI 前后都跑 `npm run smoke` 和 `npm run build`。
- 不把抓取逻辑放到用户打开网页时执行，避免页面变慢。

## 发布前必须确认

- 网页版本日期已更新。
- IP / IE 协议价日期已更新。
- 旺季附加费日期已更新。
- 燃油费适用周、官网燃油费和 +3% 后工具值正确。
- 默认汇率 6.5，手改之后即时更新 USD 金额。
- `Need Review` 项不会假装报价成功。
- 默认美国逻辑仍是美国其他地区 Zone 2。
- 线上地址可访问：`https://microsensor-fedex.vercel.app/`。
- Vercel Production Deployment 来源应为 GitHub commit，而不是孤立的手动快照。

## Git 规则

每次业务规则、数据源、自动化或网页逻辑变化，都要单独 commit。

建议 commit message：

```text
Update FedEx fuel schedule for 2026-06-08
Refresh seasonal surcharge mapping
Refine Vercel release documentation
```

不要把 `.env`、密码、账号、API key、Telegram token、Supabase secret 或 GitHub token 提交进 Git。
