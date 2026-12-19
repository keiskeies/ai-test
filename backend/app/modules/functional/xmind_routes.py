"""D339（审计 A5）：功能用例 `.xmind` 模板 / 导出 / 导入（multipart 与文件流走独立 router）。

手法同 `routes.py`（R26）与 `defect/routes.py`（D327）：契约 1 禁止 functional import iam，
依赖由装配层注入，鉴权复用 `core.build_ctx` 再 require 权限位；multipart 与二进制流塞不进
REGISTRY 的「pydantic in / pydantic out」形状，所以另立 router。翻译层在 `xmind_codec.py`
（纯函数，不碰 DB），本文件只做「DB ⇄ 词表」的编排。

三条口径（都是踩过后定下来的，改之前先读）：

**1. `id:` 只当查询钥匙，绝不写进库。** `functional_case` 上有
`uq(project_id, num)`（models.py:60），而取号走的是 `num_sequence` 计数器
（`project_meta/services.py:98` 的 `ON DUPLICATE KEY UPDATE`）——计数器**不认识**手工写进去的
num。若导入把脑图里的 num 直接落库，后续 `_next_num` 会撞上唯一键变成 500，而且没有任何
服务能把计数器推上去（全仓 `num_sequence` 只有那一处 SQL）。所以：num 命中已有用例 = 更新它，
没命中 = 该行报错（**不是**新建一条带该 num 的用例）。新建一律用 `_next_num` 发号。
代价写清楚：从别的项目拷来的脑图，num 全部落空报错——这是有意的，静默改号会让用户手里的
编号失去意义。

**2. 更新覆盖脑图表征得到的那几列。** name / priority / precondition / remark / tags /
steps / module —— 脑图里没有的（case_status、owner、自定义字段、版本）一概不碰。
用户拿一份旧脑图回来更新，不该把别人改过的状态清成默认值。

**3. 全有或全无，且一次给全所有错。** 与 Excel 那条路同尺：任何一行错 → 整批 422、
零落库、`errors[]` 带脑图路径。翻译层已经把「一处错吃掉同一条用例其余错误」修掉了
（节点级错误一律攒进 `node_errors`，只有整份文件级才抛），这里不得再用 try/raise 早退。

**3b. 「两趟」的诚实边界**（写这条是因为第一版把它说过头了）：建模块走
`functional_module_create`，而它**自带 commit**（`services.py:368`）——所以第二趟一旦失败，
已建的模块不会回滚。唯一的守法是让**任何能从载荷判出的失败都发生在第一趟**：编号、重复
编号、回收站、名称长度、层级、标签合计长（`shared/tags.join_tags` 会抛 422）、以及会撞
`Text` 列宽 1406 的前置/备注/步骤长度。把这些全前置之后，写阶段只剩 DB 级失败。
新增载荷级校验时，加在第一趟，不要加在写循环里。

**4. 路径表只认正常状态的模块。** `path_to_id` 若把回收站里的模块也算进去，脑图里同名的一
级分类会被解析成「那个回收掉的模块」，用例于是挂进一个树上看不到、列表却算正常的模块——
一条只在数据里留痕、UI 上完全静默的坏数据。回收站的分类不参与寻址：要复用它，先还原。
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile
from fastapi.responses import Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError
from app.core.service import build_ctx
from app.core.versioning import resolve_version_id
from app.modules.functional import xmind_codec as xm
from app.modules.functional.exchange import MAX_UPLOAD_BYTES
from app.modules.functional.models import (
    STATUS_NORMAL,
    FunctionalCase,
    FunctionalModule,
)
from app.modules.functional.schemas import CaseStep
from app.modules.functional.services import (
    _dump_steps,
    _load_steps,
    _next_num,
    _resolve_template,
)
from app.shared.tags import join_tags, split_tags

_XMIND = "application/x-xmind"


def _module_paths(rows: list[Any]) -> dict[str, str]:
    """id → 全路径（`父/子`）。与 `routes._module_paths` 同口径，这里要的是反向表。"""
    by_id = {str(r.id): (r.parent_id, r.name) for r in rows}

    def path(mid: str) -> str:
        parts: list[str] = []
        seen: set[str] = set()
        cur: str | None = mid
        while cur and cur in by_id and cur not in seen:
            seen.add(cur)
            parent, name = by_id[cur]
            parts.append(str(name))
            cur = str(parent) if parent else None
        return "/".join(reversed(parts))

    return {mid: path(mid) for mid in by_id}


def _subtree_ids(rows: list[Any], root_id: str) -> set[str]:
    children: dict[str, list[str]] = {}
    for r in rows:
        if r.parent_id:
            children.setdefault(str(r.parent_id), []).append(str(r.id))
    out: set[str] = set()
    stack = [root_id]
    while stack:
        cur = stack.pop()
        if cur in out:
            continue
        out.add(cur)
        stack.extend(children.get(cur, []))
    return out


def _to_xmind_case(case: FunctionalCase, path: tuple[str, ...]) -> xm.XmindCase:
    return xm.XmindCase(
        name=case.name,
        priority=case.priority,
        num=case.num,
        module_path=path,
        precondition=case.precondition,
        remark=case.remark,
        tags=split_tags(case.tags),
        steps=[xm.XmindStep(desc=str(s.get("desc") or ""), expected=str(s.get("expected") or ""))
               for s in _load_steps(case.steps)],
    )


def build_functional_xmind_router(*, get_db_dep: Any, get_user_dep: Any, user_model: Any) -> APIRouter:
    router = APIRouter(tags=["functional"])

    @router.get("/functional-cases/xmind-template")
    async def xmind_template(
        project_id: str = Query(...),
        db: AsyncSession = Depends(get_db_dep),
        user: user_model = Depends(get_user_dep),
    ):
        """空白脑图模板：根 + 一条把词表写全的示例用例。

        **模板里刻意不写 `id:`**，这一点是被自己的测试逼出来的、不是遗漏：
        - 写个真号（如 `id:100001`）⇒ 用户下载后原样导回，`by_num` 命中他项目里那条 100001，
          走更新分支把**真用例的姓名/优先级/前置/步骤/标签全换成示例内容**（`xmind_routes` 的
          更新段）。一份「模板」成了删数据的按钮。
        - 写个假号 ⇒ 解析侧记 `id: 后面的编号不是整数`，模板自己就 `parsed.ok is False`，
          下载即报错。
        所以模板只演示 `tc:`/`pc:`/`rc:`/`tag:`；`id:` 是「更新哪条」的钥匙，只在**导出件**里
        由系统自己写出来（`_to_xmind_case` 带 num），用户要学它应该改导出件而不是模板。
        """
        ctx = await build_ctx(db, user, {"project_id": project_id}, entry="http")
        ctx.require("functional:case:read")
        demo = xm.XmindCase(
            name="示例：用例名称写在 tc: 后面", priority="P2", module_path=("示例模块",),
            precondition="前置条件写在 pc: 子节点", remark="备注写在 rc: 子节点",
            tags=["标签A", "标签B"],
            steps=[xm.XmindStep(desc="步骤一", expected="步骤一的预期结果（挂在步骤下面）")],
        )
        return Response(
            content=xm.build_document("用例导入模板", [("示例模块",)], [
                xm.XmindCase(name="删掉我，直接在模块下挂 tc: 节点", priority="P2",
                             module_path=("示例模块",)),
                demo,
            ]),
            media_type=_XMIND,
            headers={"Content-Disposition": 'attachment; filename="functional-cases-template.xmind"'},
        )

    @router.get("/functional-cases/xmind-export")
    async def xmind_export(
        project_id: str = Query(...),
        module_id: str | None = Query(default=None),
        ids: str | None = Query(default=None, max_length=16000),
        db: AsyncSession = Depends(get_db_dep),
        user: user_model = Depends(get_user_dep),
    ):
        """导出为 `.xmind`：默认整项目，给 module_id 就只导那棵子树（含未分类以外的模块）；
        给 ids（逗号分隔，≤500）就只导所选用例（「导出所选脑图」，与导出所选 Excel 同尺）。"""
        ctx = await build_ctx(db, user, {"project_id": project_id}, entry="http")
        ctx.require("functional:case:read")
        mods = (await db.execute(
            select(FunctionalModule).where(FunctionalModule.project_id == project_id)
        )).scalars().all()
        paths = _module_paths(list(mods))
        keep: set[str] | None = None
        if module_id is not None:
            if module_id not in paths:
                raise ApiError("not_found", "模块不存在", 404, {"module_id": module_id})
            keep = _subtree_ids(list(mods), module_id)
        selected: set[str] | None = None
        if ids is not None:
            wanted = [i.strip() for i in ids.split(",") if i.strip()]
            if not wanted:
                raise ApiError("empty_ids", "ids 为空", 422, {})
            if len(wanted) > 500:
                raise ApiError("too_many_ids", "一次最多导出 500 条", 422, {"limit": 500})
            selected = set(wanted)
        cases = (await db.execute(
            select(FunctionalCase)
            .where(FunctionalCase.project_id == project_id, FunctionalCase.status == STATUS_NORMAL)
            .order_by(FunctionalCase.num)
        )).scalars().all()
        out: list[xm.XmindCase] = []
        used_paths: list[tuple[str, ...]] = []
        for c in cases:
            if keep is not None and (not c.module_id or str(c.module_id) not in keep):
                continue
            if selected is not None and str(c.id) not in selected:
                continue
            path = tuple(p for p in paths.get(str(c.module_id or ""), "").split("/") if p)
            out.append(_to_xmind_case(c, path))
            if path and path not in used_paths:
                used_paths.append(path)
        # 空模块也要出现在脑图里：用户按模块导出一棵还没挂用例的树，得到空文件会被当成导出坏了。
        for mid in sorted(keep) if keep is not None else []:
            p = tuple(x for x in paths[mid].split("/") if x)
            if p and p not in used_paths:
                used_paths.append(p)
        return Response(
            content=xm.build_document("用例", used_paths, out),
            media_type=_XMIND,
            headers={"Content-Disposition": 'attachment; filename="functional-cases.xmind"'},
        )

    @router.post("/functional-cases/xmind-import")
    async def xmind_import(
        project_id: str = Form(...),
        file: UploadFile = File(...),
        db: AsyncSession = Depends(get_db_dep),
        user: user_model = Depends(get_user_dep),
    ):
        """导入：命中 `id:` 的更新、没带的更新不了就报错、没写 `id:` 的新建。

        两趟：先只做「解析 + 定位」（零写入），有任何错就地 422 给全；第二趟才写。
        第二趟之所以能假定「不会失败」，是因为任何**从载荷就能判出来**的失败都在第一趟
        判掉了（见模块 docstring 的 3b）——建模块的服务自带 commit，兜不住回滚。
        """
        ctx = await build_ctx(db, user, {"project_id": project_id}, entry="http")
        ctx.require("functional:case:create")
        data = bytearray()
        while True:
            chunk = await file.read(1024 * 1024)
            if not chunk:
                break
            data.extend(chunk)
            if len(data) > MAX_UPLOAD_BYTES:
                raise ApiError("file_too_large", "脑图不能超过 10MB", 413,
                               {"max_bytes": MAX_UPLOAD_BYTES})
        if not data:
            raise ApiError("empty_file", "空文件不能导入", 422, {})
        try:
            parsed = xm.parse_document(bytes(data))
        except xm.XmindFormatError as e:
            raise ApiError("import_invalid", str(e), 422,
                           {"errors": [{"path": "", "message": str(e)}]}) from e
        if not parsed.ok:
            raise ApiError("import_invalid", f"脑图有 {len(parsed.errors)} 处问题，一处都没落库",
                           422, {"errors": parsed.errors})

        mods = (await db.execute(
            select(FunctionalModule).where(FunctionalModule.project_id == project_id)
        )).scalars().all()
        path_to_id, recycled_slots = _module_index(list(mods))
        rows = (await db.execute(
            select(FunctionalCase.id, FunctionalCase.num, FunctionalCase.status)
            .where(FunctionalCase.project_id == project_id)
        )).all()
        by_num = {int(r.num): (str(r.id), str(r.status)) for r in rows}

        errors: list[dict[str, str]] = []
        seen_nums: set[int] = set()
        for c in parsed.cases:
            where = "/".join([*c.module_path, c.name])
            if c.num is not None:
                if c.num in seen_nums:
                    errors.append({"path": where, "message": f"编号 {c.num} 在脑图里出现了两次"})
                    continue
                seen_nums.add(c.num)
                hit = by_num.get(c.num)
                if hit is None:
                    errors.append({"path": where, "message":
                                   f"编号 {c.num} 在本项目不存在：`id:` 只用来更新已有用例，"
                                   "新建请把这一行删掉"})
                    continue
                if hit[1] != STATUS_NORMAL:
                    errors.append({"path": where,
                                   "message": f"编号 {c.num} 的用例在回收站里，不能通过导入更新"})
                    continue
        # 用例轴查完**接着**查模块轴，最后才一次性抛：少了这一段，「父级在回收站」这类
        # 失败会落到写阶段的服务里，而那时同批前几个模块已经 commit 了（3b）。
        errors.extend(_module_plan(parsed.module_paths, path_to_id, recycled_slots))
        if errors:
            raise ApiError("import_invalid", f"脑图有 {len(errors)} 处问题，一处都没落库", 422,
                           {"errors": errors})

        tpl = await _resolve_template(ctx, project_id, None)
        # 与 `functional_case_create` 同口径：项目启用了版本时落到 open+latest 的默认版本。
        # 留 NULL 的话，用例能建出来、列表按版本一筛就消失——两条「新建用例」的路径给出
        # 两种结果，比导入报错难查得多（NULL 的含义是「项目没启用版本」，不是「懒得填」）。
        vid = await resolve_version_id(db, project_id, None)
        created = updated = 0
        for path in parsed.module_paths:
            if "/".join(path) in path_to_id:
                continue
            node_id = await _create_module(ctx, db, project_id, path, path_to_id)
            path_to_id["/".join(path)] = node_id
        for c in parsed.cases:
            module_id: str | None = None
            if c.module_path:
                module_id = path_to_id.get("/".join(c.module_path))
            steps = [CaseStep(desc=s.desc, expected=s.expected) for s in c.steps if s.desc or s.expected]
            tags = join_tags(c.tags)
            if c.num is None:
                num = await _next_num(ctx, project_id)
                db.add(FunctionalCase(
                    project_id=project_id, num=num, name=c.name, priority=c.priority,
                    module_id=module_id, template_id=tpl.template_id, precondition=c.precondition,
                    steps=_dump_steps(steps), remark=c.remark, tags=tags, status=STATUS_NORMAL,
                    version_id=vid,
                    created_by=ctx.user_id, updated_by=ctx.user_id,
                ))
                created += 1
                continue
            case_id, _ = by_num[c.num]
            row = (await db.execute(
                select(FunctionalCase).where(FunctionalCase.id == case_id)
            )).scalar_one()
            row.name = c.name
            row.priority = c.priority
            row.module_id = module_id
            row.precondition = c.precondition
            row.steps = _dump_steps(steps)
            row.remark = c.remark
            row.tags = tags
            row.updated_by = ctx.user_id
            updated += 1
        await db.commit()
        return {"created": created, "updated": updated, "rows": len(parsed.cases),
                "modules": len(parsed.module_paths)}

    return router


async def _create_module(ctx, db: AsyncSession, project_id: str,
                         path: tuple[str, ...], path_to_id: dict[str, str]) -> str:
    """按父先子后的顺序补一条缺失路径，返回叶子 id。

    走 `functional_module_create` 服务（REGISTRY 派发）而不是自己 INSERT：同父重名 409、
    父模块必须在正常状态、以及 `functional:module:create` 权限位都在它身上，抄一份必然分叉。
    缺模块导入时是**建**而不是报错——脑图的日常用法就是「在脑图里长出新分类」。

    调用前必须先过 `_module_plan`：这个函数（准确地说是它派发的服务，`services.py:368`）
    **每建一个模块就 commit 一次**，所以这里抛错等于留下半个模块树。`_module_plan` 的职责
    就是把这条路径上所有能从载荷判出的失败提前判掉，让这里只剩 DB 级失败。
    """
    from app.core.registry import REGISTRY

    spec = REGISTRY.get("functional_module_create")
    assert spec is not None, "functional 服务未注册（main._SERVICE_MODULES 漏了？）"
    parent: str | None = None
    for i in range(1, len(path) + 1):
        key = "/".join(path[:i])
        hit = path_to_id.get(key)
        if hit is not None:
            parent = hit
            continue
        out = await spec.handler(spec.model.model_validate({
            "project_id": project_id, "parent_id": parent, "name": path[i - 1],
        }), ctx)
        parent = str(out.id)
        path_to_id[key] = parent
    assert parent is not None, "空模块路径不该走到这里"
    return parent


def _module_index(mods: list[Any]) -> tuple[dict[str, str], set[tuple[str | None, str]]]:
    """一份模块行 → (可寻址的 路径→id, 被回收站占住的 (父 id, 名) 槽位)。

    两个都必须给：少了第二个，回收站那格只能等写阶段撞 404 或唯一键 1062；少了第一个的
    过滤，回收掉的分类会被当成「已存在的模块」直接挂用例上去——树上看不到、列表算它正常，
    一条只在库里留痕的坏数据（见模块 docstring 第 4 条）。

    单独成函数是为了能被直接测：这两条口径写在端点里就只能靠端到端撞，而端到端一旦漏了
    某一格，探针里那份复制品照样绿。
    """
    normal = [m for m in mods if m.status == STATUS_NORMAL]
    path_to_id = {v.strip(): k for k, v in _module_paths(normal).items()}
    recycled_slots = {(m.parent_id, str(m.name))
                      for m in mods if m.status != STATUS_NORMAL}
    return path_to_id, recycled_slots


def _module_plan(paths: list[tuple[str, ...]], path_to_id: dict[str, str],
                 recycled_slots: set[tuple[str | None, str]]) -> list[dict[str, str]]:
    """把「建模块这一趟会怎么失败」在写之前逐段算一遍，返回带路径的错误列表。

    为什么要自己算：`functional_module_create` 的失败路径都在**写阶段**才抛，而它中途
    commit，先建的兄弟模块退不回去（`services.py:368`）。

    要拦的是回收站占位。回收只翻 `status`，不改 `parent_id`/`name`（`services.py:437`），
    所以回收掉的分类仍占着 `uq_functional_module_parent_name` 的槽位，而服务查重名用的
    `_sibling_name_taken` 只看 `STATUS_NORMAL`——那道 409 抓不到它。于是同一个槽位有两种
    落法：路径正好指向那个回收模块时撞 `_module()` 的 404「模块不存在（在回收站）」；
    只是与它同级重名时连 404 都没有，直接撞唯一键变 1062（500）。两条都不该到用户面前。

    父级在回收站的情形由那一段自己被点名（父路径同样要建），所以不在这里重复报一遍。
    返回**全部**问题而不是第一个：与 Excel 那条路同尺，一屏给全。
    """
    # 先把所有路径的**前缀段**去重摊平。`module_paths` 只在整条路径级别去重，`A/B` 与
    # `A/C` 会把 `A` 带进来两次——不去重就是同一个模块在同屏里报两遍同样的话。
    segs: list[tuple[str, ...]] = []
    seen: set[tuple[str, ...]] = set()
    for path in paths:
        for i in range(1, len(path) + 1):
            seg = path[:i]
            if seg not in seen:
                seen.add(seg)
                segs.append(seg)
    errors: list[dict[str, str]] = []
    for seg in segs:
        key = "/".join(seg)
        if key in path_to_id:
            continue  # 已存在的正常模块：不建，也就不可能失败
        parent_id: str | None = None
        if len(seg) > 1:
            parent_key = "/".join(seg[:-1])
            if parent_key not in path_to_id:
                # 父也待建：此刻还没有父 id 可比对，说不上冲突；父那一段自己会被点名。
                continue
            parent_id = path_to_id[parent_key]
        name = seg[-1]
        if (parent_id, name) in recycled_slots:
            errors.append({"path": key, "message":
                           f"模块「{name}」在回收站里或与其同级分类重名："
                           "回收的分类不参与导入，请先还原或彻底删除它"})
    return errors
