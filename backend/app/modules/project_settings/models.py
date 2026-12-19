"""项目设置模型（D199）：应用开关与误报规则。

应用开关是一张 (project_id, key) 覆盖表：没有行 = 用代码里的默认值；有行 = 项目显式开关。
误报规则用于把已知失败标成误报（消费者后续接执行/报告）。
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import JSON, Boolean, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, ProjectScopedMixin, TimestampMixin, UtcDateTime, new_id

APPLICATIONS: tuple[dict, ...] = (
    # 每一项都必须有真消费方（D318 的裁定依据）：开关的 description 是对用户的承诺，
    # 画在设置页上却没人读它 = 假控件。逐条落点：
    #   functional.re_review → functional/services.py（编辑后置重新提审）
    #   api.test / ui.test / testplan.enable / mock.enable → 侧栏菜单（web/src/layout/navMenu.tsx LEAF_APP）
    #   share.enable → 分享钮隐藏 + share_link_create 的 409 application_disabled
    #   minder.enable → 功能用例页的「脑图」视图档
    # 原「bug.sync 缺陷三方同步」已删（D318）：本平台没有 Jira/禅道 同步器，也没有
    # 缺陷平台绑定入口（口径同 2026-11-24「没有第三方同步就没有写入方，不做死列」）。
    # 留着一个打开也没人读的开关，等于替一个不存在的功能作承诺。
    {"key": "functional.re_review", "group": "测试跟踪", "label": "用例编辑后自动重审",
     "default": True, "description": "名称/描述实际变化时，把该用例在所有评审里置为重新提审"},
    {"key": "api.test", "group": "接口测试", "label": "接口测试",
     "default": True, "description": "项目菜单显示接口定义/用例/场景"},
    {"key": "ui.test", "group": "UI 测试", "label": "UI 测试",
     "default": True, "description": "项目菜单显示元素库/UI 用例"},
    {"key": "testplan.enable", "group": "测试跟踪", "label": "测试计划",
     "default": True, "description": "项目菜单显示测试计划"},
    {"key": "mock.enable", "group": "接口测试", "label": "API Mock",
     "default": False, "description": "项目菜单显示 Mock 服务"},
    {"key": "share.enable", "group": "协作", "label": "分享链接",
     "default": False, "description": "允许生成报告/文档分享链接（关闭不影响已建好的链接）"},
    {"key": "minder.enable", "group": "测试跟踪", "label": "用例脑图",
     "default": False, "description": "用例库脑图入口"},
)
APP_BY_KEY = {a["key"]: a for a in APPLICATIONS}


class ProjectApplication(Base):
    __tablename__ = "project_application"

    project_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(UtcDateTime(), nullable=False)


# ══════════ 项目级应用配置（0132，对齐 MS AppManage.vue 的非开关配置项）══════════
# APPLICATIONS 只放「有菜单/行为消费方的布尔开关」（见上方逐条落点）；MS 应用管理页还有
# 一批**项目级配置值**（报告清理表达式、分享有效期、评审人、快捷菜单、TCP Mock 端口、
# 资源池、工作台规则等）。它们不是开/关，也不该塞进 APPLICATIONS 的 bool 列：
# 单独一张 (project_id, key) 覆盖表存 JSON 值，默认值在 APP_CONFIGS 里。
# 每条都写明对应 MS 常量名（project_application / AppManage.vue 的字段），便于对表。
# 无行 = 用 default；未知 key 422。值类型按 kind 校验（bool/int/text/enum/members）。
APP_CONFIGS: tuple[dict, ...] = (
    # ── 测试跟踪 ──
    {"key": "track.case_public", "ms_key": "CASE_PUBLIC", "group": "测试跟踪",
     "label": "用例公开", "kind": "bool", "default": False,
     "description": "允许把功能用例公开到用例库（项目级开关；MS CASE_PUBLIC）"},
    {"key": "track.case_custom_num", "ms_key": "CASE_CUSTOM_NUM", "group": "测试跟踪",
     "label": "用例自定义编号", "kind": "bool", "default": False,
     "description": "功能用例编号使用项目编号规则（前缀/起始/步长见模板与字段页的编号规则）"},
    {"key": "track.clean_report", "ms_key": "CLEAN_TRACK_REPORT", "group": "测试跟踪",
     "label": "定时清理测试跟踪报告", "kind": "bool", "default": False,
     "description": "按清理表达式清理测试计划报告；表达式见下一项"},
    {"key": "track.clean_report_expr", "ms_key": "CLEAN_TRACK_REPORT_EXPR", "group": "测试跟踪",
     "label": "测试跟踪报告清理表达式", "kind": "text", "default": "",
     "description": "cron 或保留时长表达式（如 30d）；空串 = 未配置，不执行清理"},
    {"key": "track.share_report_time", "ms_key": "TRACK_SHARE_REPORT_TIME", "group": "测试跟踪",
     "label": "测试跟踪分享链接有效期", "kind": "text", "default": "",
     "description": "报告分享链接有效期；空串 = 不限（沿用分享页配置）"},
    # ── 接口测试 ──
    {"key": "api.url_repeatable", "ms_key": "URL_REPEATABLE", "group": "接口测试",
     "label": "接口 URL 可重复", "kind": "bool", "default": False,
     "description": "同一项目允许接口定义使用重复的 URL"},
    {"key": "api.scenario_custom_num", "ms_key": "SCENARIO_CUSTOM_NUM", "group": "接口测试",
     "label": "场景自定义编号", "kind": "bool", "default": False,
     "description": "场景编号使用项目编号规则（模板与字段页按场景配置）"},
    {"key": "api.mock_tcp_open", "ms_key": "MOCK_TCP_OPEN", "group": "接口测试",
     "label": "TCP Mock 端口开关", "kind": "bool", "default": False,
     "description": "开启后 Mock 服务监听 TCP Mock 端口"},
    {"key": "api.mock_tcp_port", "ms_key": "MOCK_TCP_PORT", "group": "接口测试",
     "label": "TCP Mock 端口", "kind": "int", "default": 0, "min": 0, "max": 65535,
     "description": "0 = 未配置；1-65535 为 TCP Mock 监听端口"},
    {"key": "api.clean_report", "ms_key": "CLEAN_API_REPORT", "group": "接口测试",
     "label": "定时清理接口报告", "kind": "bool", "default": False,
     "description": "按清理表达式清理接口报告；表达式见下一项"},
    {"key": "api.clean_report_expr", "ms_key": "CLEAN_API_REPORT_EXPR", "group": "接口测试",
     "label": "接口报告清理表达式", "kind": "text", "default": "",
     "description": "cron 或保留时长表达式；空串 = 未配置，不执行清理"},
    {"key": "api.share_report_time", "ms_key": "API_SHARE_REPORT_TIME", "group": "接口测试",
     "label": "接口分享报告有效期", "kind": "text", "default": "",
     "description": "接口报告分享链接有效期；空串 = 不限"},
    {"key": "api.pool_enable", "ms_key": "POOL_ENABLE", "group": "接口测试",
     "label": "接口测试使用资源池", "kind": "bool", "default": False,
     "description": "开启后接口执行走下面选中的资源池"},
    {"key": "api.resource_pool_id", "ms_key": "RESOURCE_POOL_ID", "group": "接口测试",
     "label": "接口测试资源池", "kind": "text", "default": "",
     "description": "资源池 id；空串 = 未选（资源池列表见资源池页）"},
    {"key": "api.script_reviewer", "ms_key": "API_SCRIPT_REVIEWER", "group": "接口测试",
     "label": "接口脚本评审人", "kind": "members", "default": [],
     "description": "需要评审接口前置脚本时通知的评审人（项目成员 user id 列表）"},
    {"key": "api.review_test_script", "ms_key": "API_REVIEW_TEST_SCRIPT", "group": "接口测试",
     "label": "接口脚本需评审", "kind": "bool", "default": False,
     "description": "接口测试脚本变更需要评审人通过（MS API_REVIEW_TEST_SCRIPT）"},
    {"key": "api.quick_menu", "ms_key": "API_QUICK_MENU", "group": "接口测试",
     "label": "接口快捷按钮", "kind": "enum", "default": "api",
     "options": [{"value": "debug", "label": "快捷调试"}, {"value": "api", "label": "接口"}],
     "description": "接口定义列表快捷操作按钮（MS 快捷调试 / 接口）"},
    # ── UI 测试 ──
    {"key": "ui.clean_report", "ms_key": "CLEAN_UI_REPORT", "group": "UI 测试",
     "label": "定时清理 UI 报告", "kind": "bool", "default": False,
     "description": "按清理表达式清理 UI 报告；表达式见下一项"},
    {"key": "ui.clean_report_expr", "ms_key": "CLEAN_UI_REPORT_EXPR", "group": "UI 测试",
     "label": "UI 报告清理表达式", "kind": "text", "default": "",
     "description": "cron 或保留时长表达式；空串 = 未配置，不执行清理"},
    {"key": "ui.share_report_time", "ms_key": "UI_SHARE_REPORT_TIME", "group": "UI 测试",
     "label": "UI 分享报告有效期", "kind": "text", "default": "",
     "description": "UI 报告分享链接有效期；空串 = 不限"},
    {"key": "ui.quick_menu", "ms_key": "UI_QUICK_MENU", "group": "UI 测试",
     "label": "UI 调试模式", "kind": "enum", "default": "local",
     "options": [{"value": "local", "label": "本地调试"}, {"value": "server", "label": "服务端调试"}],
     "description": "UI 用例快捷调试执行位置（本地/服务端）"},
    # ── 性能测试 ──
    {"key": "perf.clean_report", "ms_key": "CLEAN_LOAD_REPORT", "group": "性能测试",
     "label": "定时清理性能报告", "kind": "bool", "default": False,
     "description": "按清理表达式清理性能报告；表达式见下一项"},
    {"key": "perf.clean_report_expr", "ms_key": "CLEAN_LOAD_REPORT_EXPR", "group": "性能测试",
     "label": "性能报告清理表达式", "kind": "text", "default": "",
     "description": "cron 或保留时长表达式；空串 = 未配置，不执行清理"},
    {"key": "perf.share_report_time", "ms_key": "PERFORMANCE_SHARE_REPORT_TIME", "group": "性能测试",
     "label": "性能分享报告有效期", "kind": "text", "default": "",
     "description": "性能报告分享链接有效期；空串 = 不限"},
    {"key": "perf.script_reviewer", "ms_key": "PERFORMANCE_SCRIPT_REVIEWER", "group": "性能测试",
     "label": "性能脚本评审人", "kind": "members", "default": [],
     "description": "性能测试脚本评审人（项目成员 user id 列表）"},
    {"key": "perf.review_script", "ms_key": "PERFORMANCE_REVIEW_LOAD_TEST_SCRIPT",
     "group": "性能测试", "label": "性能脚本需评审", "kind": "bool", "default": False,
     "description": "性能测试脚本变更需要评审人通过"},
    # ── 我的工作台 ──
    {"key": "workbench.open_update_time", "ms_key": "OPEN_UPDATE_TIME", "group": "我的工作台",
     "label": "工作台按更新时间刷新", "kind": "bool", "default": False,
     "description": "工作台待办按「更新时间条件」刷新（MS OPEN_UPDATE_TIME）"},
    {"key": "workbench.open_update_rule_time", "ms_key": "OPEN_UPDATE_RULE_TIME",
     "group": "我的工作台", "label": "启用更新规则时间", "kind": "bool", "default": False,
     "description": "工作台规则按聚合时间窗口刷新"},
    {"key": "workbench.trigger_update", "ms_key": "TRIGGER_UPDATE", "group": "我的工作台",
     "label": "工作台刷新规则", "kind": "text", "default": "",
     "description": "工作台刷新规则表达式；空串 = 未配置"},
)
APP_CONFIG_BY_KEY = {c["key"]: c for c in APP_CONFIGS}

# 误报库状态词表（MS ErrorReportLibraryList：SENDED = 平台下发的规则，禁止编辑，
# 编辑钮按 status === 'SENDED' 禁用）。本地存量行由迁移 0132 默认 EDIT。
FAKE_ERROR_STATUSES: tuple[str, ...] = ("EDIT", "SENDED")


class FakeError(ProjectScopedMixin, TimestampMixin, Base):
    """误报规则库（D325 起有真消费方）：执行核经 shared/fake_error.py 读它。

    执行期判定链：环境开关（env config.fake_error）→ 本表启用的规则 → 命中的规则名
    记进 RunResult.fake_error → execution.save_run 定 run_record.status。
    消费者是 api_test 的接口执行与场景引擎的 http 步骤，不是「后续」。
    """

    __tablename__ = "fake_error"
    __table_args__ = (
        UniqueConstraint("project_id", "name", name="uq_fake_error_project_name"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    pattern: Mapped[str] = mapped_column(String(500), nullable=False)
    # 0132（MS ErrorReportLibraryList）：errorCode 是误报库的人读错误码（可空，存量行没有）；
    # status = EDIT/SENDED，SENDED 平台规则禁止编辑与删除（ENABLED 开关与 status 是两轴：
    # enabled 管规则是否参与匹配，status 管这条行能不能被改）。
    error_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="EDIT",
                                        server_default="EDIT")
    # 主体轴（0070）：拿响应哪一段去比。默认 any＝码+头+体拼合，让 0035 建的旧规则继续生效。
    subject: Mapped[str] = mapped_column(String(16), nullable=False, default="any")
    match_type: Mapped[str] = mapped_column(String(16), nullable=False, default="contains")
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class ProjectAppConfig(TimestampMixin, Base):
    """(project_id, key) 项目应用配置覆盖表；无行 = APP_CONFIGS 默认值。"""

    __tablename__ = "project_app_config"

    project_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[object] = mapped_column(JSON, nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


SCRIPT_LANGUAGES: tuple[str, ...] = ("python", "javascript", "groovy", "shell")

# 脚本模板（MS EditFunction.vue 的 ScriptNavMenu 模版插入）：纯代码常量，不落库。
# 内容全部在受限沙箱白名单内（无网络、无文件系统），保证点「测试」能真跑。
SCRIPT_TEMPLATES: tuple[dict, ...] = (
    # 协议与 shared/sandbox.py 一致：脚本里只有 ctx.vars（可读写）与 ctx.last_response，
    # 不是 dict 本身——写成 ctx.get / ctx[...] 会立刻 AttributeError/TypeError。
    {"key": "log_and_vars", "name": "记录日志与变量", "category": "基础", "language": "python",
     "description": "读 ctx.vars 里的变量、打印日志并写回结果",
     "content": "name = ctx.vars.get('name', 'world')\nlog('hello ' + str(name))\nctx.vars['result'] = 'hello ' + str(name)\n"},
    {"key": "json_parse", "name": "解析 JSON", "category": "数据", "language": "python",
     "description": "把 ctx.vars['raw'] 当 JSON 解析成字典写回 ctx.vars['parsed']",
     "content": "raw = ctx.vars.get('raw', '{}')\nctx.vars['parsed'] = json.loads(raw)\nlog('keys=' + ','.join(ctx.vars['parsed'].keys()))\n"},
    {"key": "sign_md5", "name": "计算 MD5 签名", "category": "签名", "language": "python",
     "description": "对 ctx.vars['text'] 计算 md5 签名写回 ctx.vars['sign']",
     "content": "text = str(ctx.vars.get('text', ''))\nctx.vars['sign'] = hashlib.md5(text.encode('utf-8')).hexdigest()\n"},
    {"key": "assert_value", "name": "断言取值", "category": "断言", "language": "python",
     "description": "校验 ctx.vars['actual'] 等于期望值，不等抛错",
     "content": "actual = ctx.vars.get('actual')\nexpected = ctx.vars.get('expected')\nif actual != expected:\n    raise ValueError('期望 ' + str(expected) + ' 实际 ' + str(actual))\nctx.vars['passed'] = True\n"},
)


class PublicScript(ProjectScopedMixin, TimestampMixin, Base):
    """公共脚本（C2）：可复用脚本库；内容更新时 version+1。"""

    __tablename__ = "public_script"
    __table_args__ = (
        UniqueConstraint("project_id", "name", name="uq_public_script_project_name"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    language: Mapped[str] = mapped_column(String(24), nullable=False, default="python")
    content: Mapped[str] = mapped_column(Text, nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    # D639 P1：标签（逗号串，口径见 app/shared/tags.py；列宽 500 对齐 filelib）。
    tags: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
