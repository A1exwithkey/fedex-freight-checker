# CHANGELOG

## v4.0.1 - 2027-01-01（自动化重构与文档收口）

- 同步与健康检查主链路正式移除 Cloudflare Worker 依赖，改为 GitHub Actions 优先直连官方 EIA 周度 XLS（失败回退 HTML），彻底修复手动同步受 Worker 403 阻断的问题；`fuel-watchdog.yml` 中 FedEx 与 DHL 燃油同步解耦，互不阻断提交。
- 将 FedEx APAC 燃油阶梯表外置为显式 JSON `vercel_app/data/fedex_fuel_table.json`（含区间连续性校验）。
- 升级 `scripts/08_health_check.py`：补齐 MyDHL+ 官网 vs GitHub vs 线上三方燃油核对、周日下周 DHL 预存检查、DHL 需求费免期到期前 7 天预警（`EXPIRING_SOON`），并将无法核实燃油表链接的状态明确为 `LINK_UNVERIFIED`。
- 正式打通 Mac 本机 `com.fedex.demand-pdf` 需求附加费自动发布闭环（每周一/周四 16:37 存档中文原件 + 英文公告回退解析 + 沙盒跑 `smoke.ts` + 自动更新 GitHub + 验真线上版本）。
- 前端补齐 `2027-02-05` 后 DHL 需求费免期过期平滑降级（醒目提示「未含 DHL 需求费，需核实」，仍按需求费 0 输出参考总价）；同步更新 `docs/` 全部核心文档与 `README.md`、`HANDOFF.md`。

## v4.0 - 2027-01-01

- 生产网页升级至 UI v4.0：同屏 4 栏对比 FedEx 国际优先 (IP)、FedEx 国际经济 (IE)、DHL 环球快递与 DHL 重货特价；左右双栏等高，右上角沿用向下展开式「数据参考」与「更新说明」，默认重量设为 `1 kg`。
- 接入 FedEx 2027-01-04 协议价（27 分区，原生支持 IP/IE 独立分区与缺区复核）与官方 2026-12-28 需求附加费版本。
- 接入 DHL 2027-01-01 中国出口协议价与美欧重货特价（≥20.1 kg，卡片标注「建议单独核实」，不触发时明细列留空），统一两家总价公式（各自燃油官价 + 3%，共用默认 10% 额外冗余与 6.5 汇率）。
- `scripts/dhl_fuel_watch.py` 新增 `--sync` 滚动 4 周缓存并接入 `.github/workflows/fuel-watchdog.yml`，与 FedEx 燃油共用 GitHub Actions 提前预存与自动发布机制；`scripts/08_health_check.py` 同步纳入 DHL 燃油版本校验。

## 2026-12-23 Worker 与 GitHub 统一 EIA XLS 兜底

- Cloudflare Worker（`cloudflare/fuel-surcharge-worker/src/index.mjs`）新增零依赖 OLE2/BIFF8 `.xls` 解析与官方周度 XLS 回退，并已完成线上部署；实测 `www.eia.gov` 会对 Cloudflare Workers 出口统一返回 HTTP 403（HTML 与 XLS 均受限），而 GitHub Actions 运行器可直接读取官方 XLS。
- `scripts/08_health_check.py` 与 `.github/workflows/rate-audit.yml`（安装 `xlrd==2.0.2`）补齐与 `09_sync_fuel_config_from_worker.py` 一致的官方 EIA XLS 直连回退：当 Worker 返回 `NEED_REVIEW` 时，健康检查改用官方 EIA XLS 实时重算并核对线上网页与配置，同时仍在输出中保留 `worker_status` 与 `fuel_reference_source` 以便追溯。
- 将 `fuel-watchdog.yml` 预存下周费率的 Cron 从每日两次（`17 8,23 * * *`）收紧为周四至周日北京时间 16:17（`17 8 * * 0,4,5,6`），贴合 EIA 美东周三发布窗口并减少无效轮询。
- 合并远端 `2ca0cd3` 已预存的 `2026-12-21 至 2026-12-27` 燃油计划，补充 Worker 与健康检查单元测试并完成线上健康复核。

## 2026-12-22 核价可靠性

- EIA 历史网页失败时尝试同一周度序列的官方 XLS；缺少目标周观测不输出可用费率，也不写入配置。
- 校验燃油周期的顺序、唯一性、起止日期及数值；网页不再引用尚未生效的旧格式默认费率。
- 分开核对当前线上费率、待生效配置和 Worker 查询结果；添加只读回归流水线、可选官方来源探针和故障清单。

## 2026-12-15 旺季 PDF 本地存档

- 关闭 GitHub 的旺季 PDF 定时读取，保留手动发布与线上健康检查。每月 1 日和 15 日由 Mac 下载中文版，验明生效日后存档，不改线上报价。

## 2026-12-14 简化费率维护

- 取消 Cloudflare 定时及手动写入 GitHub 的路径，保留燃油查询和缓存刷新；GitHub 燃油调度不变。
- 旺季官网检查改为每月 1 日和 15 日，继续保留手动复核及线上健康检查。

## 2026-12-14 费率缓存与远程核验

- 根据 FedEx 官方中国大陆出口文件补齐 09-21 至 12-14 七期旺季版本；每天两次检查新公告，按日期选取 IP/IE 费率和最低收费。
- 统一燃油预存、同步去重、线上版本核验；本周缺失且 Worker 异常时由 GitHub 定时任务直接查询 EIA。每日检查生产页是否带上当前及已预存的版本。
- 保留协议价、Zone、汇率和报价公式；异常文件拒绝覆盖，明确过期且未补齐的旺季版本提示复核。

## 2026-12-14 燃油费发布补查

- 每天两次检查下周燃油费，有官方周价即预存；网页到生效周按北京时间切换，无需等待周一任务。
- GitHub watchdog 增加周一错峰检查和周二至周五补查。本周配置已写入后跳过重复读取；手动运行保留复查。

## v3.4 - 2026-12-07

- 页头增加圆角和两侧留白，外缘仍与核价卡片对齐。
- 汇率输入恢复每次 0.1 的微调步长，默认值仍为 6.5。
- IP / IE 超过 20.5 kg 的货件向上取整到整公斤查档和计费；旺季附加费用查表重量计算，保留每票最低收费。
- 额外冗余输入在失焦时保留至多两位小数，费用明细以短横线标识无效费率。
- Worker Cron 改用 `MON` 表达北京时间周一 08:00、10:00、12:00；保留 GitHub Actions 兜底。

## 2026-12-07 页面边界与燃油兜底

- 对齐页头和核价卡片外缘，修复窄屏堆叠、费用明细和报价长数字的溢出。
- 切换下拉目的地时重置手输覆盖值，清空计价百分比时显示待复核。保留默认汇率 6.5 和原计费逻辑。
- 核实生产 Worker 实际在周日触发，保留 watchdog 的周一 08:20、12:20 及周四、周五 08:20。日志记录触发表达式，手动运行限于主分支。

## 2026-12-01 核价与燃油维护

- 核价页默认使用 1 USD = 6.5 CNY，支持即时手改，拒绝无效汇率并保留 CNY 明细。ECB 接口作为独立参考。
- 移除燃油 Worker 和本地复核脚本的 Telegram 通知、命令和 Webhook。燃油发布继续由 Worker 和 GitHub Actions 执行。
- 当前周的燃油记录缺失时标记待复核，保留上次有效配置。watchdog 增加周四、周五的补查。
- 给未覆盖的重量区间和超 68 kg 显示复核提示。补齐 IP/IE 换算、季节切换及燃油发布回归。
- 升级 Next.js 至 16.4.6，并更新受告警影响的传递依赖。
- 明确美国普通别名的 Zone 2 优先级，修复窄屏页头和费用明细溢出。

## 2026-09-18 本地旺季费生效日修正（未部署）

- 审计发现 2026-09-21 新版费率已直接写入运行数据，计算器没有日期门槛；9 月 21 日前也会使用新版。README 原“待生效”描述不成立。
- 根据前一版已提交数据（commit `13245e6`，2026-09-02 生效）补入旧费率分组，按北京时间 2026-09-21 切换；斐济在旧版归亚洲区。打开的页面每分钟复查日期，跨日时更新旺季费和未手改的燃油默认值。
- 增加生效日前后 smoke 样例；本地 smoke/build 验收。未推送或部署；线上修复需单独核验。


## 2026-09-17 文档校准（内部）

- README 新增「当前状态（2026-09-17 校准）」一节：确认 UI v3.3 / 数据 2026-09-15 为线上现行版本，主、备两个线上地址当日均验证可访问。
- README 修正 Cloudflare Worker 自动发布次数：由“周一 08:00 和 12:00 两次”改为实际的“周一 08:00、10:00、12:00 共 3 次”，依据 `cloudflare/fuel-surcharge-worker/wrangler.toml`（2026-07-06 V3.4.1 已将 Cron 从 2 次增加到 3 次，README 此前未同步）。
- README 补充备用网址说明：备用域名未配置 Supabase 环境变量，页面底部显示“统计未启用”、汇率显示手动默认值，仅作主域名异常时兜底。
- README 按内部要求移除当前燃油费的具体费率数字（原文“FedEx 49.00%，工具 52.00%”），改为指向 `vercel_app/data/rate_config.json`；燃油周口径不变，仍为 2026-09-14 至 2026-09-20。
- README 澄清仓库对应关系：本地目录 `fedex-freight-checker-cloud` 对应 GitHub 远程仓库 `fedex-freight-checker`，与已归档的本地旧仓库 `fedex-freight-checker` 是两个不同仓库。
- 本次仅校准 README 文档，不改变代码、费率数据和部署配置；文件保持未提交状态（远程仓库为 PUBLIC，严禁在确认前推送）。

## Security Maintenance - 2026-09-15

- 将 Next.js 从 `16.2.7` 升级到已修复的 `16.3.5`。
- 将测试运行器 `tsx` 从 `4.21.0` 升级到 `4.23.13`，同步使用修复后的 esbuild。
- `npm audit` 已清零；报价逻辑和费率数据未修改。

## Data V3.5 - 2026-09-15

- 将中国大陆出口旺季附加费直接切换为 `FEDEX旺季附加费-2026.9.21日起生效.pdf`，网页显示生效日期 `2026-09-21`。
- 更新澳大利亚/斐济/新西兰、美国和波多黎各、加拿大、墨西哥、拉丁美洲和加勒比地区、以色列、欧洲及印度的 IP/IE 费率。
- 将斐济从普通亚洲区调整到澳大利亚/斐济/新西兰费率组。
- 印度只采用中国大陆出口列 `0.8 CNY/kg`；不采用 ImportOne 列的 `3.8 CNY/kg`。
- 保留每票最低收费 `1.80 CNY`，继续排除 ImportOne 和 G3P。
- 修正中文 PDF 校验逻辑，最低收费改为直接读取 PDF 第 3 页脚注；同步补充斐济、印度、英国和美国的 smoke 样例。

## UI V3.3 - 2026-08-20

- 按用户提供的 A 版参考图重排核价页面，保留左窄右宽、细分割线、IP/IE 对称报价和克制的蓝/青绿服务身份色。
- 将目的地匹配状态、重量、汇率、燃油附加费率和额外冗余设为默认可见；版本与规则信息集中到右上角“数据参考”。
- 删除推荐、节省金额和服务选择建议；公开费用明细与最终 USD 计算公式。
- 更新 2026-09-02 中国大陆出口旺季附加费：首页亚洲费率拆分为澳大利亚/新西兰、关岛/日本、马来西亚、越南和其余亚洲。
- 将页面压缩到更适合首屏核价的密度；数据版本、燃油构成、汇率日期和状态集中到右上角“数据参考”。
- 更新说明补齐 V1.0 至 V3.3 的主要版本记录，移除无实际使用场景的反馈入口。
- 费用明细与计算方式改为紧凑并列布局；基础运费补充固定查表或每公斤费率乘重量说明。
- 左侧冗余输入改为“额外冗余 10%”，费用明细新增对应冗余金额行，最终计算结果保持不变。
- 实际重量改为完整输入框，清理计价参数多余分割线；计算方式补充旺季费日期、燃油周期和燃油构成。
- 页面主体收紧至居中宽度，标题放大并下沉；右侧费用明细与计算方式改为等高弹性布局，减少底部空白。
- 在不改变左右网格和报价数据的前提下，将页面纵向间距整体放宽约 15%，并额外增加标题与主体内容之间的留白。
- 将页面画布由浅灰调整为接近纯白的极浅灰，保留轻微层级但降低整体灰度。
- 完成 smoke、production build、桌面与手机端回归后发布。

## V3.4.1-fuel-worker-cron-retry-2026-07-06 - 2026-07-06

- 验证 Cloudflare Worker 可直接发布燃油费到 GitHub，并已更新网页燃油费至 2026-07-06 至 2026-07-12。
- 将 Cloudflare Cron 从 2 次增加到 3 次：北京时间周一 08:00、10:00、12:00，降低单次定时触发不稳定的风险。
- 明确 Cloudflare Worker 为燃油费主发布链路，GitHub Actions watchdog 只作为兜底。

## V3.4.0-demand-surcharge-2026-06-29 - 2026-06-29

- 更新旺季附加费至 `FEDEX需求附加费-2026.6.29日更新.pdf`，生效日期为 2026-06-29。
- 旺季附加费新增 IP / IE 分服务费率：美国和波多黎各、加拿大、墨西哥、拉丁美洲 IP 为 5.4 CNY/kg，IE 为 4.0 CNY/kg。
- 将 MEISA 拆分为第 1 组和第 2 组：第 1 组 11.2 CNY/kg，第 2 组 17.4 CNY/kg。
- 保留每票最低收费 1.80 CNY，并继续只使用“中国大陆出口的国际货件”口径，排除 ImportOne 和 G3P。
- 更新 `scripts/04_extract_demand_surcharge_pdf.py`、`data_processed/`、`vercel_app/data/`、README 和数据版本清单。

## V3.3.0-fuel-watchdog-2026-06-29 - 2026-06-29

- 将 Cloudflare Worker 燃油检查时间提前 2 小时，改为北京时间周一 08:00 和 12:00。
- 新增 GitHub Actions `FedEx fuel watchdog`，在北京时间周一 08:20 和 12:20 读取 Worker 公开燃油结果并兜底更新 `vercel_app/data/rate_config.json`。
- 新增 `scripts/09_sync_fuel_config_from_worker.py`，用于从 Worker 公开接口同步本地燃油配置，供 watchdog 和人工修复使用。
- 将网页燃油配置更新为 2026-06-29 至 2026-07-05：FedEx 38.50%，工具按 +3% 冗余后为 41.50%。
- 更新 README、燃油自动化方案、运维手册、发布检查清单和数据版本清单。

## V3.2.0-maintainability-2026-06-22 - 2026-06-22

- 明确当前生产主线为 `vercel_app/`、`vercel_app/data/` 和 `cloudflare/fuel-surcharge-worker/`，Excel / Streamlit 保留为历史验证资产。
- 新增 `docs/system_architecture.md`，记录前端、业务逻辑、数据、集成和配置分层。
- 新增 `docs/data_version_manifest.md`，明确生产数据文件、历史加工数据和当前版本。
- 新增 `scripts/08_health_check.py`，用于检查 Worker、GitHub 配置、线上网页和汇率 API 是否一致。
- 更新 `README.md` 当前版本、燃油费版本和健康检查入口，降低后续维护和 AI 接手成本。

## V3.1.2-fuel-week-2026-06-22 - 2026-06-22

- 将网页燃油配置更新为 2026-06-22 至 2026-06-28：FedEx 41.50%，工具按 +3% 冗余后为 44.50%。
- 为 Cloudflare Fuel Surcharge Worker 的 Cron 和手动发布路径增加结构化日志，记录燃油周、GitHub 更新状态、失败原因和 commit SHA，便于定位自动发布失败。
- 为 Cron 增加顶层错误捕获；若定时任务失败，会写入 Worker 日志并尝试发送 Telegram 失败通知。

## V3.1.1-worker-cache-2026-06-15 - 2026-06-15

- 重新部署 Cloudflare Fuel Surcharge Worker，将线上 `FUEL_BUFFER_RATE` 从 `0.05` 修正为 `0.03`。
- 将 Worker `/fuel-current` 缓存键升级为 v2，避免继续命中旧的 `+5%` 燃油冗余缓存。
- 将公开燃油缓存时间从 7 天缩短为 6 小时，减少部署后显示旧燃油口径的风险。

## V3.1.0-github-vercel-automation-2026-06-15 - 2026-06-15

- 将网页版本更新为 V3.1，网页版本日期更新为 2026-06-15。
- 将燃油费配置更新为 2026-06-15 至 2026-06-21：FedEx 43.00%，工具按 +3% 冗余后为 46.00%。
- 将 `vercel_app/` 作为 GitHub / Vercel 长期部署入口纳入项目管理，避免继续依赖手动 Vercel 快照。
- 明确长期自动更新链路：Cloudflare Worker 更新 `vercel_app/data/rate_config.json`，GitHub commit 触发 Vercel 自动部署。
- 更新 README、部署方案和运维手册，记录 GitHub/Vercel 连接要求和当前燃油费版本。

## V3.0.1-docs-maintenance-2026-06-07 - 2026-06-07

- 更新 `README.md`，将项目主线改为 Vercel / Next.js 网页版，并同步 IP + IE、3% 燃油冗余、Supabase 统计和当前线上地址。
- 更新 `docs/release_checklist.md`，将发布检查项从 Streamlit / IP 单服务调整为 Vercel / IP+IE 同屏报价。
- 更新 `docs/operations_manual.md`、`docs/fuel_surcharge_automation_plan.md`、`docs/deployment_plan.md` 和 `docs/web_operations_next_steps.md`，统一当前 Vercel / Supabase / Cloudflare Worker 维护口径。
- 更新 `cloudflare/fuel-surcharge-worker/README.md`，修正配置路径、3% 燃油冗余、Vercel 自动部署和 Telegram `/stats` 说明。
- 修正 Cloudflare Worker Telegram `/stats` 文案，不再引用已废弃的 Streamlit 本地 CSV 统计。
- 本次不改变报价公式、费率数据、UI 或部署配置。

## V2.6.1-fuel-worker-2026-05-24 - 2026-05-24

- 新增 `cloudflare/fuel-surcharge-worker/`，用于定时读取 EIA 官方 USGC 周价格并套用 FedEx 官方燃油附加费表后发送 Telegram 通知。
- 燃油费自动检查不自动修改正式报价，仍需人工确认后更新网页配置。
- Cloudflare Cron 设置为北京时间每周一 10:00 和 14:00 各检查一次。
- Telegram Token、Chat ID 和手动测试密钥改为 Cloudflare Secret 配置，不写入代码。
- Cloudflare 普通抓取和 Browser Rendering 均无法稳定读取 FedEx 页面当前行，Worker 改为读取 EIA 官方 USGC 周价格并套用 FedEx 官方燃油附加费表。
- 新增 `scripts/06_check_fedex_fuel_official_sources.py`，用于本地复核 EIA 周价格、FedEx 表匹配结果和官网 +5% 后的工具建议燃油费。
- Worker 新增 Telegram webhook：支持 `/check`、`/status`、`/stats`、`/help` 命令，并提供 `/set-telegram-webhook` 和 `/telegram-webhook-info` 管理入口。
- Worker 新增公开 `/fuel-current` 接口；Streamlit 打开时优先读取该接口自动更新默认燃油费，失败时回退到 `rate_config.json`。
- `/fuel-current` 改为优先读取 Cloudflare Cache；定时任务和手动刷新负责更新缓存，避免每个网页访问者触发 EIA 实时抓取。
- Streamlit 读取燃油接口的缓存时间从 6 小时改为 5 分钟，首屏读取超时降到 1.2 秒，并把本地兜底燃油费更新为 2026-05-25 至 2026-05-31 版本：FedEx 49.50%，本工具 54.50%。
- 为恢复首屏速度，Streamlit 暂停运行时读取 Worker，改为只读本地 `rate_config.json`；Worker 保留每周自动检查和 Telegram 通知。
- Worker 新增 GitHub 自动发布逻辑：燃油结果 `OK` 且配置发生变化时，自动更新 `data_processed/rate_config.json`，由 Streamlit 监听 GitHub commit 后自动部署。

## V2.6.0-web-polish-2026-05-20 - 2026-05-20

- 网页计算接入 `demand_surcharge_latest.csv`，旺季附加费更新为 2026-05-11 版本。
- 新增 `data_processed/rate_config.json` 和 `scripts/05_update_fuel_config.py`，燃油费改为配置化更新，当前 FedEx 燃油费率为 48.75%，加 5% 冗余后默认 53.75%。
- 更新通知补充 V1 / V1.1 版本说明。
- 页面整体上移，反馈留言文案精简，基础运费计算表格数值统一两位小数。
- 新增 `scripts/04_extract_demand_surcharge_pdf.py`，用于从本地 FedEx 旺季附加费 PDF 提取中国大陆出口费率摘要。
- 新增 `scripts/03_probe_fedex_surcharges.py`，用于探测 FedEx 燃油费和旺季附加费页面、PDF 链接和版本日期。
- 网页版本更新为 `2026-05-20`。
- 页面文案统一将“需求附加费”改为“旺季附加费”。
- 顶部版本说明改为：网址版本、IP 协议价、旺季附加费、燃油费和燃油附加费率。
- 优化内部预估免责声明，补充超过 68kg、偏远地区、特殊处理、税费等特殊案例需单独复核。
- 试算次数改为用户实际修改输入后才记录，避免打开网页即计入试算。
- 反馈留言从邮件入口改为页面内留言入口，支持发送留言、点赞和删除本人留言。
- 基础运费计算表格改为统一左对齐展示。
- 新增 `docs/web_operations_next_steps.md`，记录访问统计、留言、燃油费和旺季附加费自动更新的后续方案。

## V2.5.0-local-web-trial-2026-05-17 - 2026-05-17

- 反馈留言改为引导用户发送邮件至 `ethan.du@microsensor.cn`。
- 云端试用版新增页面底部轻量统计，显示总访问次数、试算次数和最近使用记录，不展示英文后台表格。
- 使用日志按固定字段写入，避免访问记录和试算记录字段不同导致页面报错。
- 新增 `.streamlit/config.toml`，为云端试用版设置基础页面配置。
- 新增 `docs/deployment_plan.md`，记录最小云端部署方案。
- Streamlit 网页燃油费口径改为 FedEx 官网 48% + 5% 冗余，默认输入值为 53%。
- 页面顶部和输入区增加燃油来源说明：FedEx 中国燃油附加费页面，当前采用 2026-04-06 至 2026-05-17 版本。
- 修正目的地下拉和手输逻辑：最后改动的输入源优先。
- 报价结果新增最终 CNY，并将指标顺序调整为最终 USD、最终 CNY、基础运费、燃油附加费、需求附加费。
- 将“自动匹配”区域改名为“基础运费计算”，并展示基础运费算法。
- 输入区自动带出 IP Zone、需求附加费大区和预计需求附加费。
- 顶部新增“更新通知”和“反馈留言”轻量入口。
- 将“更新通知”和“反馈留言”移到标题同一行右上角，更新通知简化为“5月17日发布第一个版本”。
- 页面顶部新增内部预估免责声明。
- 新增 `docs/fuel_surcharge_automation_plan.md`，记录燃油费云端定时抓取方案。
- 新增项目正式化文档：`docs/operations_manual.md` 和 `docs/release_checklist.md`。
- 新增 `data_raw/FEDEX需求附加费-2026.4.13日生效至另行通知.pdf`。
- 需求附加费改用 2026-04-13 PDF，只读取“中国大陆出口的国际货件”列。
- 更新需求附加费区域费率：美国和波多黎各 0、加拿大 0、墨西哥 0、亚洲 0、澳新 0、印度 0、欧洲 8.0、以色列 24.0、MEISA 11.2、LAC 0。
- 需求附加费最低收费规则改为：费率大于 0 时按 `MAX(weight × rate, 1.80)`；费率为 0 时需求附加费为 0。
- Excel `calculator` 调整为四块：输入区、自动匹配区、报价结果、版本信息。
- Excel 顶部显示工具版本、IP 协议价日期、需求附加费日期和燃油费维护说明。
- Streamlit 本地网页从占位原型升级为可试算版本，支持目的地下拉、手输、重量、燃油、冗余、汇率和结果展示。
- Netherlands Antilles、Syrian Arab Republic、Yemen 仍保留 `Need Review`，不硬猜。
- 输出文件更新为 `outputs/运费核价助手_FedEx_IP_V2.5_网页试算版.xlsx`。

## V2.4.0-horizontal-quote-panel - 2026-05-16

- 将 `calculator` 从竖向输入/输出改为横向报价面板。
- 目的地下拉改为按英文 A-Z 排序，显示格式为 `English (中文)`。
- 下拉列表剔除美国西部邮编州行，仅保留国家/地区和美国西部汇总项。
- 顶部输入区保留目的地、手输、重量、燃油、冗余、汇率、旺季最低收费。
- 自动匹配区横向展示匹配国家、IP 分区、旺季大区、旺季费率、基础运费、旺季附加费、最终 USD。
- 字段名和公式行隐藏，保留可复核能力但不干扰使用。
- 旺季最低收费默认留空；空白时按 `实际重量 × 旺季费率` 计算。
- 修正美国西部旺季大区为北美区。
- 输出文件更新为 `outputs/运费核价助手_FedEx_IP_V2.4_横向报价版.xlsx`。

## V2.3.0-demand-surcharge - 2026-05-16

- 新增 FedEx Demand Surcharge 旺季附加费逻辑。
- 新增结构化数据：`demand_surcharge_rates.csv` 和 `country_demand_region.csv`。
- `country_alias` 增加旺季区域、区域代码、每公斤费率、最低收费、校验状态字段。
- Excel 计算器新增旺季附加费区域、旺季费率、旺季附加费、含旺季基础运费。
- 计算公式调整为：`(Base Freight CNY + Demand Surcharge CNY) × (1 + Fuel Rate) × Redundancy Factor ÷ Exchange Rate`。
- 旺季附加费按 `MAX(weight_kg × rate_cny_per_kg, minimum_cny)` 计算，默认最低 RMB 7.2/票。
- FedEx 官方旺季区域未明确列出的 Netherlands Antilles、Syrian Arab Republic、Yemen 保留 `Need Review`，不硬猜。
- Streamlit 原型同步加入旺季附加费计算。
- 输出文件更新为 `outputs/运费核价助手_FedEx_IP_V2.3_旺季附加费版.xlsx`。

## V2.2.0-excel-dropdown-fix - 2026-05-16

- 修正 Excel 计算器交互：新增中文目的地下拉，保留可选手动输入；手动输入优先于下拉。
- 将默认燃油附加费率从 18% 改为 48%。
- 将“安全系数”改名为“冗余系数”。
- 公式改用更传统的 `VLOOKUP` / `SUMIFS`，去掉 `XLOOKUP` / `LET`，降低打开修复和旧版兼容风险。
- 将字体改为 Calibri 风格，减少宋体感。
- 修复 PDF 换行导致的中文国家/地区名称内部空格，例如“中国香港特别行政区”。
- 新增隐藏数据源 sheet `country_dropdown`，下拉使用命名区域 `country_dropdown_list`。
- 输出文件更新为 `outputs/运费核价助手_FedEx_IP_V2.2_下拉修正版.xlsx`。

## V2.1.0-excel-ui-reference - 2026-05-16

- 根据外部同类工具经验新增 `docs/online_research_notes.md`。
- Excel 默认输出更新为 `outputs/运费核价助手_FedEx_IP_V2.1_中文美化版.xlsx`。
- 将 `calculator` 调整为第一个 sheet，打开文件后优先看到计算器。
- 计算器界面中文优先，保留英文字段名和公式文本，方便后续转 Python / Streamlit。
- 调整字体、列宽、填色、边框、冻结窗格和最终 USD 结果高亮。
- `country_zone_ip` Excel 展示改为中文显示名优先，同时保留英文/中文/Zone/页码/校验状态字段。
- 不改变核心数据抽取逻辑和计算公式。

## V2.0.0-excel-master - 2026-05-16

- 建立 `fedex-freight-checker` 项目结构。
- 将原始 PDF 和 V1 Excel 纳入 `data_raw/`。
- 新增 `scripts/01_extract_ip_data.py`，从 PDF 第 7-10 页提取 IP 包裹费率，从第 20-24 页提取 IP Zone。
- 新增 `scripts/02_build_excel.py`，从 `data_processed/fedex_ip_data.json` 生成 Excel 母版。
- 输出结构化 CSV/JSON 数据，便于后续 Streamlit 读取。
- 生成优化版 Excel：`outputs/运费核价助手_FedEx_IP_V2_优化版.xlsx`。
- 校验结果：V1 Excel 费率表与 PDF 抽取值对比 0 个差异。
- 发现并修正：V1 Excel 国家分区表存在 14 行换行粘连风险，V2 已重新解析国家/地区与 IP Zone。
- 明确美国默认逻辑：`USA` / `United States` / `美国` 默认按美国其他地区 Zone 2；美国西部 Zone 1 需要明确输入或后续邮编判断。
