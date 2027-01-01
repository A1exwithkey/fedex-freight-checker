# 核价可靠性清单（v4.0）

这份清单区分三件事：**官方数据能不能读、费率有没有安全入库、线上实际有没有那一版**。

## 已建立的防线

| 风险面 | 当前防线 |
| --- | --- |
| EIA 历史 HTML 403 / Cloudflare 403 | 已彻底移除同步与健康检查对 Cloudflare Worker 的依赖；GitHub Actions 优先直连官方 EIA 周度 XLS（`EER_EPJK_PF4_RGC_DPGw.xls`），失败再回退 HTML；严格校验序列、频率、单位、周五日期顺序与正值 |
| FedEx / DHL 燃油同步互相连坐 | `fuel-watchdog.yml` 中两家独立步骤执行（`continue-on-error: true`），成功变更方独立提交推送，最后再统一对失败方告警 |
| FedEx APAC 阶梯表隐式硬编码 | 阶梯表已外置为显式 JSON `vercel_app/data/fedex_fuel_table.json`，读取前强制校验区间连续递增；健康检查单独上报 `official_table_notice`（`KNOWN_LINK` / `REVIEW_NEW_TABLE` / `LINK_UNVERIFIED`） |
| 旺季 / 需求附加费滞后或只存档未发布 | Mac 本机 `LaunchAgent` 每周一、周四 16:37 自动运行 `scripts/auto_publish_demand.py --publish`：存档中文 PDF → 拉取英文 PDF（支持官方公告列表回退）→ 临时沙盒跑 `smoke.ts` → 原子更新 GitHub `demand_schedule.json` → 验真线上 `data-demand-versions` |
| DHL 燃油与需求免期盲区 | `08_health_check.py` 每日 09:30 执行 MyDHL+ 官网 vs GitHub vs 线上三方比对、周日下周预存检查、以及 `demandFreeUntil` 到期前 7 天预警（`EXPIRING_SOON`） |
| DHL 合同免期到期后整栏瘫痪 | 过期后平滑降级：顶部醒目黄条提示 + 明细标 `待核（未计）` + 复制自动附带免责后缀，同时仍按需求费 0 输出参考价供业务应急 |

## 固定验收命令

```bash
.venv/bin/python -B -m unittest discover -s scripts
npm --prefix vercel_app run typecheck
npm --prefix vercel_app run smoke
npm --prefix vercel_app run build
.venv/bin/python -B scripts/08_health_check.py
```
