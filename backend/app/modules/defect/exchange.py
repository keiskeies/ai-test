"""D327（审计 A8）：缺陷 Excel 导入/导出模板（纯函数层，不碰 DB / ctx）。

为什么照 `functional/exchange.py` 而不是照缺陷自己的导出：`defect_export` 出的是 CSV
（`services.py` 的 `_EXPORT_COLUMNS`），CSV 在中文 Excel 里带 BOM/编码坑，而且列是写死的、
不带自定义字段列。导入是**迁移场景**（从别的缺陷系统搬进来），必须与功能用例同一套
「模板 → 填写 → 上传」的形状，否则用户在同一个产品里要学两种表格。

与功能用例那层的三处不同（不是复制粘贴能覆盖的部分）：
- 多了 严重程度 / 状态 / 处理人 / 标签 四列，且都是**词表列**：人在 Excel 里写中文标签
  （致命 / 处理中），库里存的是码（major / in_process）。label↔code 的映射表由调用方
  现算后传进来（状态图随项目变，处理人名单随库变），本层不认识 DB。
- 没有模块列：缺陷没有模块树，落点由请求上的 `template_id` 决定模板，不猜路径。
- 状态留空 = 落状态图起始态（与 `defect_create` 同一口径）；写了但图里没有 → 行级报错，
  不静默降级成新建。

诚实边界（与 functional 那条路一致）：
- 一列一字段：固定列 + 当前模板的自定义字段列，多模板字段不合并（写进模板的说明页）。
- 导入全有或全无：任何一行错 → 整批 422 并逐行给原因，一行都不落库。
- 「编号」列只读：导入时忽略它（重新取号），避免把外部系统的 ID 当成我们的 num 写进去。
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import date, datetime
from io import BytesIO
from typing import Any

import openpyxl
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from app.modules.defect.models import DEFECT_SEVERITIES
from app.shared.custom_fields import FIELD_TYPE_LABELS, MULTI_TYPES, OPTION_TYPES

# 「严重程度」导出写中文标签，与 web/src/api/defect.ts 的 SEVERITY_META 逐字一致。
# 两边手抄（后端这份 + 前端那份），由 tests/test_d327_defect_exchange.py 做相等断言钉住：
# 第 11 道差集「同一枚举两端手写」——前端改文案、后端导出还在写英文码，没人会发现。
SEVERITY_LABELS: dict[str, str] = {
    "critical": "致命",
    "major": "严重",
    "minor": "一般",
    "trivial": "提示",
}
PRIORITIES: tuple[str, ...] = ("P0", "P1", "P2", "P3")
DEFAULT_PRIORITY = "P2"
MAX_ROWS = 2000
MAX_UPLOAD_BYTES = 10 * 1024 * 1024

FIXED_HEADERS: tuple[str, ...] = (
    "编号", "标题*", "描述", "优先级", "严重程度", "状态", "处理人", "标签",
)
TITLE_HEADER = "标题*"
_SHEET = "缺陷"
_HELP = "填写说明"
_HEADER_FILL = PatternFill("solid", fgColor="E8F0FE")
_HEADER_FONT = Font(bold=True)


class ImportError_(ValueError):
    """导入行级错误（带 Excel 行号，1 基；0 = 整份文件的问题）。"""

    def __init__(self, row: int, message: str):
        super().__init__(message)
        self.row = row
        self.message = message


def custom_header(name: str, required: bool) -> str:
    return name + ("*" if required else "")


def headers_for(fields: list) -> list[str]:
    return [*FIXED_HEADERS, *(custom_header(f.name, f.required) for f in fields)]


def severity_to_label(code: Any) -> Any:
    return SEVERITY_LABELS.get(str(code), code) if code else None


def _to_code(label_map: Mapping[str, str], raw: Any) -> str:
    """标签/码都收（人填「致命」或「major」都能认），认不出原样返回交给调用方判错。"""
    s = str(raw).strip()
    return label_map.get(s, s)


def _write_sheet(ws, headers: list[str], rows: list[list[Any]]) -> None:
    ws.append(headers)
    for cell in ws[1]:
        cell.fill = _HEADER_FILL
        cell.font = _HEADER_FONT
        cell.alignment = Alignment(vertical="center")
    for r in rows:
        ws.append(r)
    widths = {i: max(10, min(48, len(str(h)) + 6)) for i, h in enumerate(headers, start=1)}
    for i, w in widths.items():
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.freeze_panes = "A2"


def _help_sheet(wb, fields: list, status_labels: Mapping[str, str],
                severity_labels: Mapping[str, str]) -> None:
    """说明页的词表是**调用方传进来的生效词表**，不是这里的常量。

    状态图每项目可整份覆盖（D267），写死「新建/处理中/…」会让定制过状态图的项目
    拿着一份填了也导不进去的模板——那是把校验推给用户去撞 422。
    """
    ws = wb.create_sheet(_HELP)
    ws.append(["列", "类型", "必填", "可选项/说明"])
    for cell in ws[1]:
        cell.font = _HEADER_FONT
        cell.fill = _HEADER_FILL
    ws.append(["编号", "只读", "否", "update 模式按编号匹配既有缺陷；create 模式忽略并重新取号"])
    ws.append([TITLE_HEADER, "单行文本", "是", "最长 255 字"])
    ws.append(["描述", "多行文本", "否", "最长 5000 字"])
    ws.append(["优先级", "下拉", "否", "/".join(PRIORITIES) + "，留空按 " + DEFAULT_PRIORITY])
    ws.append(["严重程度", "下拉", "否",
               "／".join(f"{v}（{k}）" for k, v in severity_labels.items()) + "，留空 = 未评估"])
    ws.append(["状态", "下拉", "否",
               "／".join(status_labels.values()) + "，留空 = 落状态图起始态"])
    ws.append(["处理人", "文本", "否", "用户姓名或账号；留空 = 暂不指派"])
    ws.append(["标签", "文本", "否", "多个用逗号分隔"])
    for f in fields:
        if f.options:
            opts = "、".join(
                (str(o.label) if str(o.label) == str(o.value) else f"{o.label}（{o.value}）")
                for o in f.options
            )
            extra = "可选项：" + opts
        else:
            extra = "多值用逗号分隔" if f.type in MULTI_TYPES else ""
        ws.append([
            custom_header(f.name, f.required),
            FIELD_TYPE_LABELS.get(f.type, f.type),
            "是" if f.required else "否",
            extra,
        ])
    for i, w in ((1, 20), (2, 12), (3, 8), (4, 60)):
        ws.column_dimensions[get_column_letter(i)].width = w


def template_bytes(fields: list, *, status_labels: Mapping[str, str] | None = None,
                   severity_labels: Mapping[str, str] | None = None) -> bytes:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = _SHEET
    _write_sheet(ws, headers_for(fields), [])
    _help_sheet(wb, fields, status_labels or {}, severity_labels or SEVERITY_LABELS)
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def export_bytes(rows: list[list[Any]], fields: list, *,
                 status_labels: Mapping[str, str] | None = None,
                 severity_labels: Mapping[str, str] | None = None) -> bytes:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = _SHEET
    _write_sheet(ws, headers_for(fields), rows)
    _help_sheet(wb, fields, status_labels or {}, severity_labels or SEVERITY_LABELS)
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _norm_header(v: Any) -> str:
    return str(v).strip().replace("*", "").replace("＊", "") if v is not None else ""


def _cell_multi(v: Any) -> list[str]:
    if v is None:
        return []
    raw = str(v).replace("，", ",").replace("、", ",").replace("；", ",").replace(";", ",")
    return [x.strip() for x in raw.replace("\n", ",").split(",") if x.strip()]


def _option_maps(field) -> tuple[dict[str, str], dict[str, str]]:
    to_value: dict[str, str] = {}
    to_label: dict[str, str] = {}
    for o in field.options or []:
        to_value[str(o.label).strip()] = str(o.value)
        to_value[str(o.value)] = str(o.value)
        to_label[str(o.value)] = str(o.label)
    return to_value, to_label


def export_option_cell(field, v: Any) -> Any:
    if v is None:
        return None
    if field.type not in OPTION_TYPES:
        if field.type in MULTI_TYPES and isinstance(v, list):
            return ",".join(str(x) for x in v)
        return v
    _, to_label = _option_maps(field)
    if isinstance(v, list):
        return ",".join(to_label.get(str(x), str(x)) for x in v)
    return to_label.get(str(v), str(v))


def _cell_value(field, v: Any) -> Any:
    if v is None or (isinstance(v, str) and v.strip() == ""):
        return None
    if field.type in MULTI_TYPES:
        vals = _cell_multi(v)
        if field.type in OPTION_TYPES:
            to_value, _ = _option_maps(field)
            vals = [to_value.get(x, x) for x in vals]
        return vals
    if field.type in OPTION_TYPES:
        to_value, _ = _option_maps(field)
        return to_value.get(str(v).strip(), str(v).strip())
    if field.type in ("date", "datetime"):
        if isinstance(v, datetime):
            return v.isoformat() if field.type == "datetime" else v.date().isoformat()
        if isinstance(v, date):
            return v.isoformat()
        return str(v).strip()
    if field.type == "int":
        if isinstance(v, float) and v.is_integer():
            return int(v)
        return v if isinstance(v, int) else str(v).strip()
    if field.type == "float":
        return v if isinstance(v, (int, float)) else float(str(v).strip())
    return str(v).strip()


def parse_workbook(
    data: bytes,
    fields: list,
    *,
    status_labels: Mapping[str, str],
    handler_lookup: Mapping[str, str],
    severity_labels: Mapping[str, str] | None = None,
) -> list[dict[str, Any]]:
    """解析 + **格式级与词表级**校验；语义校验（必填自定义字段）由调用方按行做。

    行字典：{row, title, description, priority, severity, status, handle_user_id, tags, custom}。
    `severity` / `status` 空 = None（不编默认值）；处理人认不出人时**不给空**，而是在本层直接
    抛行级错——「处理人写错就静默不指派」会让人以为缺陷已经派下去了。

    `status_labels` 是 (码 → 人看的名字)，调用方从生效状态图现算（D267 后每项目可覆盖，
    写死默认五态会误判定制过的项目）。`handler_lookup` 是 (人填的字 → user_id)，由调用方
    按姓名与账号各登记一条——本层不认识用户表，无法自己判断「张伟」是谁。
    """
    sev = dict(severity_labels or SEVERITY_LABELS)
    try:
        wb = openpyxl.load_workbook(BytesIO(data), read_only=True, data_only=True)
    except Exception as e:  # noqa: BLE001 —— 损坏文件/非 xlsx 统一转成人话
        raise ImportError_(0, "文件不是可读的 .xlsx（另存为 Excel 工作簿后重试）") from e
    ws = wb[_SHEET] if _SHEET in wb.sheetnames else wb[wb.sheetnames[0]]
    it = ws.iter_rows(values_only=True)
    try:
        header = next(it)
    except StopIteration as e:
        raise ImportError_(0, "表格是空的（第一行应为列头）") from e
    cols = {_norm_header(h): i for i, h in enumerate(header) if h is not None}
    if _norm_header(TITLE_HEADER) not in cols:
        raise ImportError_(0, "缺少必填列「标题」——请用「下载模板」的列头")
    # 反向索引：标签 → 码。同一项目的状态名重复（用户自定义时没约束唯一）时保留第一个，
    # 命中歧义由调用方那份映射负责——这里不猜。
    status_to_key = {v.strip(): k for k, v in status_labels.items()}
    handler_to_id = {str(k).strip(): v for k, v in handler_lookup.items()}
    sev_to_code = {v.strip(): k for k, v in sev.items()}
    sev_to_code.update({str(k).strip(): str(k) for k in sev})
    field_by_header = {_norm_header(custom_header(f.name, f.required)): f for f in fields}
    out: list[dict[str, Any]] = []
    for idx, row in enumerate(it, start=2):
        if row is None or all(v is None or (isinstance(v, str) and v.strip() == "") for v in row):
            continue  # 尾随空行是 Excel 常态
        if len(out) >= MAX_ROWS:
            raise ImportError_(idx, f"一次最多导入 {MAX_ROWS} 行，请拆成多个文件")
        title = str(row[cols[_norm_header(TITLE_HEADER)]] or "").strip()
        if not title:
            raise ImportError_(idx, "「标题」不能为空")
        if len(title) > 255:
            raise ImportError_(idx, "「标题」超过 255 字")
        pri = str(row[cols["优先级"]] or "").strip() if "优先级" in cols else ""
        if pri and pri not in PRIORITIES:
            raise ImportError_(idx, "「优先级」只支持 P0/P1/P2/P3，收到：" + pri)
        # 0126：解析「编号」列供 update 模式按编号匹配既有缺陷（create 模式仍忽略并重新取号）。
        raw_num = row[cols["编号"]] if "编号" in cols else None
        num: int | None = None
        if isinstance(raw_num, bool):
            num = None
        elif isinstance(raw_num, int):
            num = raw_num if raw_num > 0 else None
        elif isinstance(raw_num, float) and raw_num.is_integer() and raw_num > 0:
            num = int(raw_num)
        elif isinstance(raw_num, str) and raw_num.strip().isdigit():
            num = int(raw_num.strip()) or None
        desc = str(row[cols["描述"]] or "").strip() if "描述" in cols else ""
        if len(desc) > 5000:
            raise ImportError_(idx, "「描述」超过 5000 字")
        raw_sev = str(row[cols["严重程度"]] or "").strip() if "严重程度" in cols else ""
        severity = _to_code(sev_to_code, raw_sev) if raw_sev else None
        if severity is not None and severity not in DEFECT_SEVERITIES:
            raise ImportError_(idx, "「严重程度」只支持 " + "／".join(
                f"{SEVERITY_LABELS.get(s, s)}（{s}）" for s in DEFECT_SEVERITIES
            ) + "，收到：" + raw_sev)
        raw_status = str(row[cols["状态"]] or "").strip() if "状态" in cols else ""
        status = _to_code(status_to_key, raw_status) if raw_status else None
        if status is not None and status not in status_labels:
            raise ImportError_(idx, "「状态」不在本项目的状态图里，收到：" + raw_status)
        raw_handler = str(row[cols["处理人"]] or "").strip() if "处理人" in cols else ""
        handle_user_id = handler_to_id.get(raw_handler) if raw_handler else None
        if raw_handler and handle_user_id is None:
            raise ImportError_(idx, "「处理人」找不到这个人（填用户姓名或账号），收到：" + raw_handler)
        tags = _cell_multi(row[cols["标签"]]) if "标签" in cols else []
        custom: dict[str, Any] = {}
        for h, f in field_by_header.items():
            if h in cols:
                v = _cell_value(f, row[cols[h]])
                if v is not None and v != []:
                    custom[f.field_id] = v
        out.append({
            "row": idx,
            "num": num,
            "priority_given": bool(pri),
            "title": title,
            "description": desc or None,
            "priority": pri or DEFAULT_PRIORITY,
            "severity": severity,
            "status": status,
            "handle_user_id": handle_user_id,
            "tags": tags,
            "custom": custom,
        })
    if not out:
        raise ImportError_(0, "没有解析到任何数据行（列头之外全空）")
    return out
