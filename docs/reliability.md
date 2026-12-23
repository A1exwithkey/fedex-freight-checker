# FedEx 核价可靠性清单

这份清单区分三件事：**官方数据能不能读、费率有没有安全入库、线上实际有没有那一版**。上游失败不等于线上报价过期，而入库成功也不等于已经部署。

## 已确认的问题与修复

| 问题 | 证据与既有修复 | 今后的防线 |
| --- | --- | --- |
| 同一 EIA 历史网页多次 403 | [12 月 20 日运行](https://github.com/A1exwithkey/fedex-freight-checker/actions/runs/50637956600)、[12 月 22 日运行](https://github.com/A1exwithkey/fedex-freight-checker/actions/runs/50967493307) 都对同一地址失败；换 HTTP 客户端不是独立数据源 | 403 不重试同一地址；只使用同一 [EIA 周度序列](https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx?f=W&n=PET&s=EER_EPJK_PF4_RGC_DPG) 的官方 XLS 备用。验序列、频率、单位、日期顺序和数值。两处都不可读则报错、不写配置 |
| 周一任务没准时执行，或官方观测尚未发布 | 旧 Worker 的星期表达式曾触发在周日；项目先错峰补查，再按 [1944cbc](https://github.com/A1exwithkey/fedex-freight-checker/commit/1944cbc) 提前预存 | 按北京时间匹配周一到周日；下周未有观测时返回 `NEXT_WEEK_PENDING`，不把上一周的数当成本周。本周已入库则跳过重复的补查 |
| 写入、部署、展示混淆 | 早期 Vercel 曾因仓库根目录配置不对而需要重新连线；[12 月 22 日健康检查](https://github.com/A1exwithkey/fedex-freight-checker/actions/runs/51003043501) 是 Worker 失败，但生产已带当前周期 | 工作流版本、Git 版本和网页版本分别核对。健康输出区分当前线上版本、待生效版本和 Worker；没有 Worker 数据时不报“价格不一致”，但仍保留失败告警 |
| 同一周期被不同写入者覆盖，或旧缓存沿用 | 燃油冗余更新后曾修复缓存 [5cd0b4b](https://github.com/A1exwithkey/fedex-freight-checker/commit/5cd0b4b)；[2981adb](https://github.com/A1exwithkey/fedex-freight-checker/commit/2981adb) 下线 Worker 写入 | GitHub Actions 统一写入；保存前拒绝重复周、日期错位、费率异常。前端阻止尚未生效的旧格式字段作为默认值；已过期记录只作明确标注的估算 |
| 旺季文件曾过期，且 FedEx 云端拒绝访问 | [GitHub 公告取数](https://github.com/A1exwithkey/fedex-freight-checker/actions/runs/49306017727) 和 [PDF 直链](https://github.com/A1exwithkey/fedex-freight-checker/actions/runs/49306400714) 均失败；[36b7519](https://github.com/A1exwithkey/fedex-freight-checker/commit/36b7519) 改由 Mac 本地归档 | 下载不等于发布。人工复核官方文件的生效周期、出口列、服务和区域；现有英文解析器对模板或区域变化拒绝覆盖。明确结束且没有接续的版本必须标记异常 |
| 报价和界面边界回归 | [4eb679b](https://github.com/A1exwithkey/fedex-freight-checker/commit/4eb679b) 修复报价校验和汇率默认行为、退役 Telegram；[ae7330f](https://github.com/A1exwithkey/fedex-freight-checker/commit/ae7330f) 修正计费重量与周一调度；后续分别修复页头、金额换行和卡片对齐 | 自动回归覆盖重量边界、地名、历史旺季版本和汇率；涉及布局的改动另做桌面和窄屏视觉检查。旧通知及发布接口保持关闭 |

## 固定验收流程

1. **取数**：核对官方系列和数据口径。对 403、空页面、错误工作簿、过期观测分别测试。备用同属 EIA，不承诺可覆盖整个数据源的中断。
2. **校验及入库**：只接受匹配北京当前周或目标周的费率。历史记录不倒填，下一版未获确认时不修改；同一份数据重复处理不提交。不修改协议价、Zone 和汇率配置。
3. **回归**：`.github/workflows/quote-regression.yml` 用只读权限运行离线测试、类型检查和报价烟测；可以手动选择只读 EIA XLS 探针。探针不会执行实际的同步脚本、Git 写入或部署。自动化写入时在原工作流内校验燃油配置；不能依赖机器人推送一定会触发其它工作流。
4. **部署核验**：提交成功后看 Vercel 生产部署，再运行 `python3 -B scripts/08_health_check.py`，确认对外网页携带当前及已预存版本。不要用“定时任务成功”替代线上验证。

`deployed_rates_status` 表示当前生效版本；`upcoming_rates_status` 表示预存状态。周中尚未预存可为 `PENDING`；周日仍未预存或 GitHub 已有版本但网页未包含时必须复核。Worker 失败也需跟踪，不能假装来源健康。

## 仍需盯住的风险

- **优先：云端是否可访问 XLS。** 2026-12-23 线上实测确认：GitHub Actions 运行器可直接下载并解析官方 `EER_EPJK_PF4_RGC_DPGw.xls`（`HTTP 200`），而 `www.eia.gov` 对 Cloudflare Workers 出口的 HTML 与 XLS 子请求均返回 `HTTP 403`。因此 `09_sync_fuel_config_from_worker.py` 与 `08_health_check.py`（及 `rate-audit.yml`）在 Worker 不可用时均自动回退直连官方 EIA XLS 校验；若两者均不可读则明确报错 `NEED_REVIEW`，不猜费率。
- **优先：官方对照表更新。** EIA 只给油价，不给 FedEx 的换算表。发现新公告要核对官方表和生效日；公告没有链接或当前不可取，不能据此断言官方费率表没改。
- **较高：旺季没有明确截止日、Mac 漏开机或 PDF 模板变更。** 中文原件存档不能替代线上验收；核对下载日志和版本清单。未知格式先人工复核，不自动扩展映射。
- **较高：触发、发布和客户端延迟。** GitHub 定时可能延后；生产部署可能延迟；标签页若打开在新版本部署前，不会自动下载新配置，需要刷新。Git 推送冲突时从最新版本重新验证，不强推。
- **维护：依赖、额度和凭据。** 定期检查 Actions/Vercel 运行状态、依赖安全更新。Cloudflare 不需要 GitHub 写入凭据；已有生产和共享密钥不可在排障时擅自删除。
