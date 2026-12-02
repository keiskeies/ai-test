"""D335① 计划轴引用保护共享件：六域删除/彻底删除经这里问「被哪些未归档计划挂着」。

为什么放 shared 而不是每个域各抄一份：REGISTRY 桥（`REGISTRY.get("plan_case_refs")`）
与 409 文案在六个域里必须逐字同口径（否则「拦不拦 / 怎么报」按域分叉），契约 1 又禁止
domain 直接 import `testplan.models.PlanCaseLink`——只能经 testplan 注册的只读服务
（同 `ui_test/case_services._scenario_refs` 走 `REGISTRY.get("scenario_case_refs")` 的形状）。
六处调用点因此只做两件：`ref = (await plan_refs(...)).get(id)`、`if ref: raise plan_blocked(...)`。

「未归档」口径：`PlanRecord` 没有 status 列，只有 `archived`（终态、单向门）。归档计划不会
再执行、不构成悬空引用风险，所以 guard 只数 `archived == False` 的计划。回收 / 彻底删除让
对象对计划不可用，才拦；恢复（restore）让对象重新可用，**不拦**（与场景轴 restore 不查引用
同口径，见 `ui_case_restore` / `adb_case_restore`）。
"""
from app.core.errors import ApiError
from app.core.registry import REGISTRY


async def plan_refs(ctx, project_id: str, subject_type: str,
                    subject_ids: list[str]) -> dict[str, dict]:
    """跨模块反查「这些对象被哪些未归档计划挂着」：只经注册表调 `plan_case_refs`（契约 1）。

    返回 `{subject_id: {"count": N, "plans": [{"plan_id","plan_name"}...], "hidden": bool}}`，
    只收 count>0 的对象（与 `_scenario_refs` 的 `_ref_groups` 过滤同形）。无引用 / 词表外
    subject_type → 空 dict（放行，不拦）。

    未注册时按「零引用」放行是不可接受的：那等于注册顺序悄悄决定删除保护生不生效
    （`api_test/case_services._scenario_refs` 同一口径）——宁可 500 让装配问题当场暴露。
    """
    ids = [s for s in dict.fromkeys(subject_ids or []) if s]
    if not ids:
        return {}
    spec = REGISTRY.get("plan_case_refs")
    if spec is None:
        raise ApiError("internal_error", "plan_case_refs 未注册（服务尚未初始化完成）", 500)
    out = await spec.handler(spec.model.model_validate(
        {"project_id": project_id, "subject_type": subject_type, "subject_ids": ids}), ctx)
    data = out.model_dump()
    return {g["subject_id"]: {
        "count": g["count"], "plans": g["plans"],
        "hidden": bool(data["details_hidden"]) and g["count"] > 0,
    } for g in data["groups"]}


def plan_blocked(ref: dict, *, action: str, subject_id: str) -> ApiError:
    """把「被未归档计划挂着」拼成给用户看的 409（六域同文案口径）。

    无 testplan:plan:read 时数量照报、明细隐瞒（reason=missing_plan_read）：拦不拦由**数据**
    决定，不由查看权限决定；「查不到是哪个计划」要说出口，不能退化成「没挂着」的假安慰。
    """
    details = {"subject_id": subject_id, "count": ref["count"], "plans": ref["plans"]}
    if ref["hidden"]:
        return ApiError(
            "referenced_by_plan",
            "该对象被 " + str(ref["count"]) + " 个未归档计划关联，不能" + action
            + "；计划明细需要 testplan:plan:read 权限，请联系有该权限的计划成员先解除关联",
            409, {**details, "reason": "missing_plan_read"})
    names = "、".join("「" + p["plan_name"] + "」" for p in ref["plans"][:5])
    more = " 等 " + str(ref["count"]) + " 个计划" if ref["count"] > 5 else ""
    head = "该对象被 " + str(ref["count"]) + " 个未归档计划关联：" + names + more
    tail = "；先在计划里解除关联（或归档该计划），再" + action
    return ApiError("referenced_by_plan", head + tail, 409, details)
