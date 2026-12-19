"""Mock 模型（D201）。

- `mock_service`：一个可公开访问的 Mock 入口（`/mock/{service_id}/...`）。
- `mock_rule`：方法 + 路径匹配（exact/prefix/regex），返回状态码/头/体/延迟。
公开路由不鉴权（Mock 的用途就是被外部调用），服务关闭或没有匹配规则时 404。
"""
from __future__ import annotations

from sqlalchemy import JSON, Boolean, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, ProjectScopedMixin, TimestampMixin, new_id

METHODS: tuple[str, ...] = ("GET", "POST", "PUT", "PATCH", "DELETE", "ANY")
MATCH_TYPES: tuple[str, ...] = ("exact", "prefix", "regex")


class MockService(ProjectScopedMixin, TimestampMixin, Base):
    __tablename__ = "mock_service"
    __table_args__ = (
        UniqueConstraint("project_id", "name", name="uq_mock_service_project_name"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class MockRule(ProjectScopedMixin, TimestampMixin, Base):
    __tablename__ = "mock_rule"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    service_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    method: Mapped[str] = mapped_column(String(8), nullable=False, default="GET")
    path: Mapped[str] = mapped_column(String(500), nullable=False)
    match_type: Mapped[str] = mapped_column(String(8), nullable=False, default="exact")
    status_code: Mapped[int] = mapped_column(Integer, nullable=False, default=200)
    headers: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    body: Mapped[str | None] = mapped_column(Text, nullable=True)
    # D357：入站请求维度匹配条件（「按请求头/参数分流」）。`headers`/`body` 是**响应**内容，
    # 本列才是**入站请求**要满足的条件：{"headers": {k: v}, "params": {k: v}}，留空即纯
    # 方法+路径匹配（今天的行为，零回填）。
    match_req: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    delay_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    priority: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # 0097：这条规则是为哪个接口定义写的（接口详情 MOCK Tab 的归属轴）。可空 = 未绑定，
    # 存量规则本来就不是从接口建的，NULL 是它们的真话（零回填）。
    # 为什么不用 method+path 反推：接口 path 一改，Mock「消失」在用户眼里就是丢了配置——
    # 静默断链。绑定的是身份不是坐标：接口改 path 不动 Mock（Mock 匹配的是 mock 服务的
    # path，本来就与接口真实 path 解耦）。删接口也不级联删规则（接口进回收站时 Mock
    # 还得继续演，这正是 Mock 的存在理由之一）。
    api_definition_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    # 0127（P0-1）：对齐 MeterSphere Mock 规则模型的新增配置。
    # - match_rules：多位置条件链（header/query/rest/body），每条带匹配范围
    #   （eq/not_eq/contain/regular/length_*）；match_all=True 时全部满足（AND），False 为任一满足（OR）。
    #   与旧 match_req 并存：旧字段的 headers/params 精确匹配语义不变（零回填）。
    # - request_body_schema：请求体 JSON Schema（文档/校验用，不参与拦截）。
    # - body_type：响应体格式 raw/json/xml/from_api/json_schema（已含 xml/json 原文的存量行用 raw，
    #   内容照旧）；body_schema 仅在 body_type=json_schema 时参与渲染。
    # - from_api_id：body_type=from_api 时跟随哪个接口定义的响应示例（可空 = 运营填 body）。
    # - rsp_encode：响应编码（utf-8/base64）；base64 时渲染后的正文按 UTF-8 编码再 base64 输出。
    # - variables：响应变量列表 [{name, value, range_type, type, description}]，渲染时解析为
    #   ${name} 占位符的取值（详见 render.py 的口径）。
    # - script：后置脚本正文（Python 沙箱，与全仓脚本同一护栏；可改 ctx.vars["response"]）。
    match_rules: Mapped[list | None] = mapped_column(JSON, nullable=True)
    match_all: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="1")
    request_body_schema: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    body_type: Mapped[str] = mapped_column(String(16), nullable=False, default="raw",
                                           server_default="raw")
    body_schema: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    from_api_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    rsp_encode: Mapped[str] = mapped_column(String(16), nullable=False, default="utf-8",
                                            server_default="utf-8")
    variables: Mapped[list | None] = mapped_column(JSON, nullable=True)
    script: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
