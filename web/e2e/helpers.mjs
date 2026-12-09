// e2e 共用件：造数据走 API，UI 只验 UI；AntD 下拉的 a11y 隐藏 listbox 会骗过 role=option。
import { expect, request as pwRequest } from "@playwright/test";
import { E2E_DB_URL } from "./dbEnv.mjs";

export const BASE = "http://127.0.0.1:8321/api/v1";
export const ADMIN = { account: "admin", password: "E2e@Pass123" };

/** 建一个专属项目并把登录态注进浏览器：每个用例自己的数据，互不污染。 */
export async function seedProject(page, label) {
  const ctx = await pwRequest.newContext({ baseURL: BASE + "/" });
  const lr = await ctx.post("auth/login", { data: ADMIN });
  expect(lr.ok()).toBeTruthy();
  const token = (await lr.json()).token;
  const pr = await ctx.post("projects", {
    data: { name: label + "-" + Date.now().toString(36) },
    headers: { Authorization: "Bearer " + token },
  });
  expect(pr.ok()).toBeTruthy();
  const project = await pr.json();
  await ctx.dispose();
  await page.addInitScript(([t, pj]) => {
    localStorage.setItem("tp_token", t);
    localStorage.setItem("tp_project", JSON.stringify(pj));
  }, [token, project]);
  return { token, projectId: project.id, project };
}

/** 带身份直连后端核对事实（UI 显示绿了不算，库里得真有一条）。 */export async function asUser(token, method, path, opts = {}) {
  if (!["get", "post", "patch", "delete", "put"].includes(method)) throw new Error("unsupported method: " + method);
  const ctx = await pwRequest.newContext({
    baseURL: BASE + "/", extraHTTPHeaders: { Authorization: "Bearer " + token },
  });
  // newContext() 返回的就是请求上下文本身，没有再下一层的 .request
  const r = await ctx[method](path, opts);
  const body = await r.json().catch(() => null);
  await ctx.dispose();
  return { status: r.status(), ok: r.ok(), body };
}

/**
 * 等**页面自己**发出的那次写请求返回，然后再做核对。
 *
 * 为什么需要：`click()` 在请求发出后就返回，不等它的话，紧随其后的 asUser 直连 GET 会
 * 跑到 UI 那次 POST 之前——实测见过「UI 点了复制、回执里 0 条副本」，看着像功能坏了，
 * 其实写还没发生（`.tmp/e2e-platops1.log` 里 POST /envs/{id}/copy 的 201 打在核对 GET 之后）。
 * **等响应只保证顺序，断言仍只认 asUser 回执**：这里不返回 body 给测试当期望值，
 * 否则就成了"拿页面自己的话证页面自己"。
 *
 * matchPath 收 pathname：用 `pathEnds("/envs")` 这类精确尾巴，别用 pathHas("/env")——
 * 那会把 /envs/{id}/copy 也算进来，等到的是别的那次写。
 */
export async function waitForWrite(page, method, matchPath, action) {
  const resp = page.waitForResponse((r) => {
    const u = new URL(r.url());
    return r.request().method() === method && matchPath(u.pathname);
  });
  await action();
  return resp;
}

/** waitForWrite 的 pathname 匹配件：尾巴精确匹配（`pathEnds("/envs")` 不命中 /envs/{id}/copy）。 */
export const pathEnds = (tail) => (p) => p.endsWith(tail);
/** waitForWrite 的 pathname 匹配件：中间片段（`pathHas("/envs/" + id)` 精确到那一条资源）。 */
export const pathHas = (mid) => (p) => p.includes(mid);

/**
 * 打开 Pilot 悬浮窗（2026-12-04：`/bench` 路由已删，Pilot 是挂在 App 上的全局悬浮宿主）。
 *
 * 为什么必须先点一下：窗口未打开时是 `display:none`——DOM 一直在（关闭不销毁），
 * 但 Playwright 的 toBeVisible() 要的是真的看得见。所以「点悬浮球」取代了原来的
 * `page.goto("/#/bench")`，而且**不换页**：人还站在原来那一页上。
 *
 * 调用前应当已经登录并落到任意一页（工作台/接口页都行）。
 */
export async function openPilot(page) {
  const ball = page.getByTestId("pilot-ball");
  // reload 后 React 重挂载是异步的（user 从本地恢复前 PilotDock 先 return null，
  // 球和窗都还没进 DOM）。isVisible() 是一次性探针，探早了会把「没挂载」看成
  // 「关着窗」，跳过点球，窗就永远开不了。先等「球可见或窗可见」任一先到再行动。
  await Promise.race([
    page.getByTestId("pilot-window").waitFor({ state: "visible", timeout: 10_000 }),
    ball.waitFor({ state: "visible", timeout: 10_000 }),
  ]).catch(() => {
    // 10s 内 App 都没起来是环境问题：下面照常探一次、断言，失败信息自然暴露。
  });
  // 窗口开着时球被 CSS 让位成 display:none（styles.css .tpf-win[data-open="1"]+.tpf-ball），
  // 点一个隐藏的球会 auto-wait 到超时——已开就直接过关（seedDraft 已把窗口打开的路径）。
  const ballVisible = await ball.isVisible().catch(() => false);
  if (ballVisible) await ball.click();
  await expect(page.getByTestId("pilot-window")).toBeVisible();
}

/**
 * 打开某个容器的「⋯」行操作菜单（2026-12-04 交互规范 §3：次要动作都收进菜单）。
 * scope 是 RowActions 的容器 testid（如 case-row-actions / api-row-actions）：
 * 该容器上渲染的唯一 ⋯ 触发钮 testid = `${scope}-more`（见 ui/RowActions.tsx）。
 * 调用前确保目标行/卡已在 scope 容器内（卡片墙的 scope 是卡片子树）。
 * 菜单项在 body 级 portal（antd Dropdown），不在容器子树里——点菜单项请用
 * page.getByTestId(...)，不要套在 row 里查。
 */
export async function openRowMenu(page, scope) {
  await page.getByTestId(scope + "-more").click();
}

/** 开窗 + 点「开始新会话」，把输入区武装出来（未武装时输入区根本不在 DOM 里）。 */
export async function armPilot(page) {
  await openPilot(page);
  await expect(page.getByTestId("bench-start")).toBeEnabled();
  await page.getByTestId("bench-start").click();
  await expect(page.getByTestId("bench-input")).toBeVisible();
}

/**
 * 把 Pilot 悬浮球拖到左上角，让开右下角的行操作菜单（2026-12-04 起 Pilot 是全局
 * 悬浮宿主，球默认停在右下——行 ⋯ 菜单弹出在行右缘，右下角的行点菜单项时会被球
 * 压在下面，Playwright 的 click 会一直「intercepts pointer events」到超时）。
 * 只拖不点：球是可拖动的（useDragBall），松手后吸附到近边。不幂等也安全——
 * 球已经不在右下/persisted 位置时照拖一次，吸附结果一致。
 */
export async function parkBallAway(page) {
  const ball = page.getByTestId("pilot-ball");
  if (!(await ball.isVisible().catch(() => false))) return; // 窗开着球让位，无事可做
  if (!(await ball.isEnabled().catch(() => false))) return;
  // 视口刚换过（setViewportSize）时球的落点是 React 在 resize 事件里重算的，
  // 读早一次会拿到**上一档视口**的坐标。2026-12-09 实测：1680→1440 后 boundingBox
  // 仍报 x=1612（右缘 1658 已在 1440 视口外），mouse.down 落在窗口外 ⇒ 拖动根本没开始，
  // 于是下面那句「没挪开」的断言把"没按到球"报成了"球赖着不走"。先等它回到视口内。
  let box = null;
  for (let i = 0; i < 40; i += 1) {
    box = await ball.boundingBox();
    if (!box) return;
    const vp = page.viewportSize() ?? { width: box.x + box.width, height: box.y + box.height };
    if (box.x + box.width <= vp.width && box.y + box.height <= vp.height) break;
    await page.waitForTimeout(50);
    box = null;
  }
  if (!box) throw new Error("悬浮球始终在视口外，拖不动（视口/吸附算错了）");
  // 拖到左上角：模拟 pointer 序列（useDragBall 监听 pointerdown/move/up），位移 >5px 算拖动
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(10, 10, { steps: 8 });
  await page.mouse.up();
  // 拖动会触发一次 click（useDragBall 的 consumeClick 吞掉），但球位置已刷新；
  // 断言它真的让开了右下角（贴到左/上边）而不是拖了个寂寞
  const after = await ball.boundingBox();
  if (after && box) {
    const movedAway = after.x < 200 || after.y < 200;
    expect(movedAway, "悬浮球没挪开，后续行菜单点击会被它挡住").toBeTruthy();
  }
}

/**
 * 选 AntD Select 的项：只点浮层里真正可见的那一项。
 * rc-select 在输入框内部还藏了一份 role=listbox 的无障碍副本，
 * getByRole("option") 会先命中那份隐藏节点并一直等可见。
 */
export async function pickOption(page, name) {
  // 连着开两个下拉时，上一个仍在退场动画里（class 是 slide-up-leave，并不带 hidden），
  // 严格模式下会撞到两个浮层 → 取最后打开的那个
  const dropdown = page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden)").last();
  await expect(dropdown).toBeVisible();
  await dropdown.locator(".ant-select-item-option").filter({ hasText: name }).first().click();
}

/**
 * ISO（带或不带偏移）→ 东八区墙钟 `YYYY-MM-DD HH:mm:ss`。
 *
 * **故意在 e2e 里独立实现，不 import src/shared/timefmt**：被测件和预期值不能共用
 * 同一条换算路径，否则换算整个写错时两边一起错、断言照样绿（ledger R68 就是这么漏的：
 * 当时页面 `slice(0,19)` 截断画 UTC 钟点，而断言是形状正则 `/^\d{4}-\d{2} \d{2}:\d{2}:\d{2}$/`，
 * 早 8 小时完全测不出来）。这里钉死具体钟点，UTC 03:24 与东八区 11:24 只能选一个。
 * Asia/Shanghai 自 1991 年起无夏令时，固定 +08:00 与 Intl 的 timeZone 换算等价。
 */
export function wallClock(iso) {
  const s = String(iso).trim();
  const d = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(s) ? s : s + "Z");
  if (Number.isNaN(d.getTime())) throw new Error("bad iso: " + iso);
  const t = new Date(d.getTime() + 8 * 3600_000);
  const p = (n) => String(n).padStart(2, "0");
  return `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`
    + ` ${p(t.getUTCHours())}:${p(t.getUTCMinutes())}:${p(t.getUTCSeconds())}`;
}

/**
 * 以「项目内另一种角色」的身份进入浏览器：管理员建项目 → 建用户 → 挂角色 → 用新身份登录。
 * 返回的 project 是按该身份重新 GET 过的，因此 my_perms 就是他真实的生效权限——
 * 按钮显隐的用例必须拿服务端下发的那份，而不是前端猜的。
 */
export async function seedMember(page, label, role, account) {
  const ctx = await pwRequest.newContext({ baseURL: BASE + "/" });
  const lr = await ctx.post("auth/login", { data: ADMIN });
  expect(lr.ok()).toBeTruthy();
  const adminToken = (await lr.json()).token;
  const H = { Authorization: "Bearer " + adminToken };

  const pr = await ctx.post("projects", {
    data: { name: label + "-" + Date.now().toString(36) }, headers: H,
  });
  expect(pr.ok()).toBeTruthy();
  const projectId = (await pr.json()).id;

  const acct = account + "_" + Date.now().toString(36).slice(-5);
  const ur = await ctx.post("system/users", {
    data: { account: acct, name: "成员" + role, password: "Member@123" }, headers: H,
  });
  expect(ur.ok()).toBeTruthy();
  const userId = (await ur.json()).id;

  const mr = await ctx.put("projects/" + projectId + "/members/" + userId, {
    data: { role_code: role },
    headers: { ...H, "Content-Type": "application/json" },
  });
  expect(mr.ok(), "挂角色失败: " + JSON.stringify(await mr.json())).toBeTruthy();

  const lr2 = await ctx.post("auth/login", { data: { account: acct, password: "Member@123" } });
  expect(lr2.ok()).toBeTruthy();
  const token = (await lr2.json()).token;
  const H2 = { Authorization: "Bearer " + token };
  // 该身份视角下的项目（含服务端下发的 my_perms）
  const prj = await ctx.get("projects/" + projectId, { headers: H2 });
  expect(prj.ok()).toBeTruthy();
  const project = await prj.json();
  await ctx.dispose();

  await page.addInitScript(([tk, pj]) => {
    localStorage.setItem("tp_token", tk);
    localStorage.setItem("tp_project", JSON.stringify(pj));
  }, [token, project]);
  return { token, projectId, project, userId, account: acct };
}


/**
 * 直插一条 run_record（+ 可选步骤行与 SCREENSHOT 制品文件）。
 *
 * 为什么存在：1C 的 UI **执行**（T7-T10）由另一条线并行开发，T11 的列表/报告测试
 * 不能依赖一条还不存在的执行链——与后端 tests 里「fixture 数据一律经 models 直插」
 * 同一约定（test_report_center.py 头注）。制品文件按后端默认 artifacts_dir 落盘，
 * 下载端点按魔数嗅 content-type，所以这里写的是真 PNG 字节，不是文本占位。
 *
 * 走 python+pymysql 子进程：web 包不带 MySQL 驱动（前端零新依赖），而 playwright
 * 本就依赖这个 venv（playwright.config.ts 的 PY）。
 */
export function insertRunDirect(row) {
  const here = import.meta.dirname;
  const backendDir = path.resolve(here, "..", "..", "backend");
  const py = process.env.TP_PYTHON ?? path.join(backendDir, ".venv", "Scripts", "python.exe");
  const db = E2E_DB_URL;
  const spec = JSON.stringify({ ...row, db });
  const out = execFileSync(py, ["-c", INSERT_RUN_PY, spec], {
    cwd: backendDir, encoding: "utf8",
  });
  return JSON.parse(out.trim().split("\n").pop());
}

import { execFileSync } from "node:child_process";
import path from "node:path";

const INSERT_RUN_PY = `
import base64, json, os, sys, uuid
from datetime import datetime, timezone
from urllib.parse import urlsplit
import pymysql

spec = json.loads(sys.argv[1])
u = urlsplit(spec["db"].replace("+asyncmy", "+asyncmy"))  # keep netloc parse
run_id = str(uuid.uuid4())
now = datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)
stats = {"total": 1, "pass": 1, "fail": 0, "skip": 0, "error": 0}
graph = {"version": 1, "nodes": [{"key": "u1", "kind": spec["subject_type"],
                                  "name": spec["subject_name"]}],
         "results": {"u1": "pass"}}
conn = pymysql.connect(host=u.hostname, port=u.port or 3306, user=u.username,
                       password=u.password, database=u.path.lstrip("/"), autocommit=True)
with conn.cursor() as cur:
    cur.execute(
        "INSERT INTO run_record (id, project_id, subject_type, subject_id, subject_name,"
        " \`trigger\`, status, created_by, started_at, finished_at, created_at, updated_at,"
        " stats, summary_graph, cancel_requested)"
        " VALUES (%s,%s,%s,%s,%s,%s,%s,NULL,%s,%s,%s,%s,%s,%s,0)",
        (run_id, spec["project_id"], spec["subject_type"], "subj-" + run_id[:8],
         spec["subject_name"], spec.get("trigger", "manual"), spec.get("status", "passed"),
         now, now, now, now, json.dumps(stats), json.dumps(graph)))
    name = None
    if spec.get("screenshot"):
        # 1x1 真 PNG（魔数完整）：报告页 <img> 必须能真解码（naturalWidth>0），
        # 文本占位会把「src 拼错也绿」的失败模式放进来——计划纪律 1 明确禁止。
        png = base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ"
            "AAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
        name = "shot-" + uuid.uuid4().hex[:8] + ".png"
        ref = run_id + "/" + name
        # 与服务进程**同一个锚点** artifact_root()（config 的 repo-root 解析）：
        # 手拼 os.getcwd()+artifacts_dir 在 cwd=backend 时会写进 backend/backend/，
        # 库里 ref 不变但服务端按仓库根解析 → 报告页 404「制品不存在」。
        from app.modules.execution.artifacts import artifact_root
        root = str(artifact_root())
        d = os.path.join(root, run_id)
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, name), "wb") as f:
            f.write(png)
        cur.execute(
            "INSERT INTO run_step_result (id, run_id, step_key, row_no, kind, status,"
            " parent_step_key, subject_name, attempts, elapsed_ms, created_at, updated_at)"
            " VALUES (%s,%s,'u1',0,'ui_case','pass',NULL,%s,1,12,%s,%s)",
            (str(uuid.uuid4()), run_id, spec["subject_name"], now, now))
        cur.execute(
            "INSERT INTO run_artifact (id, run_id, step_key, kind, ref, bytes, created_at)"
            " VALUES (%s,%s,'u1','SCREENSHOT',%s,%s,%s)",
            (str(uuid.uuid4()), run_id, ref, len(png), now))
conn.close()
print(json.dumps({"run_id": run_id, "artifact_name": name}))
`;
