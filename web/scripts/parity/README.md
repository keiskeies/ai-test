# 缺口清点尺子（`web/scripts/parity/`）

MeterSphere 复刻的对账靠这五把尺子机械抽取，**不靠人眼扫源码**。
现行台账：[`docs/2026-12-15-ms-parity-gap-ledger.md`](../../../docs/2026-12-15-ms-parity-gap-ledger.md)。

## 规矩：尺子进库，读数不进库

产物一律写 `web/.tmp/parity/`（gitignore）。生成物一旦提交就有第二套真相，
而且 MeterSphere 源码升级后，旧的 `ms-endpoints.json` 会假装自己还是事实。
要留结论就写进 `docs/` 的台账正文，并把 `文件:行` 一起搬进去。

## 跑法（有依赖顺序，后两把读前两把的 JSON）

```powershell
python web/scripts/parity/ms_endpoint_scan.py
python web/scripts/parity/tp_surface_scan.py
python web/scripts/parity/tp_pages_scan.py
python web/scripts/parity/ms_ctrl_rollup.py
python web/scripts/parity/gap_matrix.py
```

三个根路径都可覆盖，默认值就是本机现状：

| 变量 | 含义 | 默认 |
|---|---|---|
| `MS_SRC` | MeterSphere v2.10 源码根（只读参照，GPLv3） | `D:/item/metersphere` |
| `TP_REPO` | TestPilot 仓库根 | `D:/item/ai-test` |
| `TP_PARITY_OUT` | 产物目录 | `<TP_REPO>/web/.tmp/parity` |

`ms_endpoint_scan.py` 需要 MS 源码在场；拿不到时后四把里的 `ms_ctrl_rollup.py` /
`gap_matrix.py` 会因为缺 `ms-endpoints.json` 直接报错，这是有意的 —— 半套数据算出来的
缺口比没有缺口更坏。

## 每把尺子量什么

| 脚本 | 输出 | 口径 |
|---|---|---|
| `ms_endpoint_scan.py` | `ms-endpoints.json/.md` | MS 全部 HTTP 端点 + 权限串 + Spring 类级前缀拼接 |
| `ms_ctrl_rollup.py` | `ms-controllers.md` | 按「模块 → controller」压成摘要，供逐 controller 判有无 |
| `tp_surface_scan.py` | `tp-surface.json/.md` | TestPilot `@service` / 权限位 / 裸路由 / 哈希路由 / 菜单叶子 |
| `tp_pages_scan.py` | `tp-pages.json/.md` | 每个路由页的页签、按钮、列、testid、空态变体 |
| `gap_matrix.py` | `gap-matrix.md` | 权限点 ↔ 模块的机械判定，产出「疑似缺口」清单 |

## `gap_matrix.py` 的两个已知假缺口来源（改它之前先读）

1. **不能按服务名前缀匹配** —— `api_export` 不带 `api_definition_` 前缀，按前缀匹配会报假缺口。
   正确口径是「该权限头归属的模块语料里，实体词 ∩ 动作词同时命中」。
2. **导入导出/上传类端点走 `routes.py` 裸路由，不在 `@service` 里** —— 语料必须把裸路由算进去。

`gap_matrix.py` 输出的是**机械口径**（未命中就算缺），比台账 §2 的实际缺口多一截：
里面含已复核的假缺口与已裁定的不做项。**两个数不是一个东西，引用时别混**。
