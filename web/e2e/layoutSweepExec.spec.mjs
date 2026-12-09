// 执行类列表页的表格版式尺（§L39 还债批次之一，尺子实现见 layoutRulers.mjs，逐字未改）。
// 为什么必须是真浏览器：vitest 跑 jsdom 没有排版引擎——列挤爆/横向溢出/中文竖排在 jsdom
// 里全是绿的（AGENTS.md §6）；判红口径（三档 over=0、首屏 ≤8 列、无竖排）与自证纪律全部
// 住在 layoutRulers.mjs（TIERS = 1680/1440/1280，layoutRulers.mjs:12）。
//
// ══ 这个文件量哪五页、每页的分母从哪来（端点 + 谓词），以及「第一张表是哪张」══
// measure() 只读 DOM 里第一张 `.ant-table-content`（layoutRulers.mjs:37）——一页多表时
// 尺子量的是第一张，所以每页都核过源码（行号为写作时实读）：
//
// ① /#/runs（运行记录，runs.tsx）
//    第一张表 = 页体唯一一张表：runs.tsx:474 的 AdminTable；详情抽屉（runs.tsx:536
//    DrawerShell）只在点行后才挂，goto 阶段不存在第二张表。
//    分母：POST /api-debug 两次（api 调试同步落 run_record）——
//      · GET 靶场 /healthz + status_code=200 断言 ⇒ 一条「通过」；
//      · GET http://127.0.0.1:1/nope ⇒ 一条「请求失败」（端口没人听，秒回 connection
//        refused，不赌外网）。请求体与 ok.body.passed / err.body.ok 回执谓词逐字照抄
//        runs.spec.mjs:32-34/41-48/59-63（api-debug 收 {project_id, request}，同步落记录）。
//    谓词：runs.tsx fetchPage 的 GET /runs?project_id=…（无筛选默认全量），rows>0 由
//    sweep 的 15s 分母硬闸兜（layoutRulers.mjs:204-211）。
//    不需要 prepare：goto 即到位。
//
// ② /#/reports（报告中心，reports.tsx）
//    第一张表 = reports.tsx:438 的 AdminTable；上方的失败类型分布墙 FailureWall
//    （reports.tsx:93-192）只有 Card/StatBlock，没有表——第一张就是要量的那张。
//    分母：POST /scenarios（一步 healthz，形状照抄 reports.spec.mjs:15-27）→
//    POST /scenarios/{id}/run（200，reports.spec.mjs:155-158）→ expect.poll GET /reports
//    条数 >0，90s（轮询形状照抄 layoutParity.spec.mjs:80-88 的 90s 先例——报告是 run 的
//    投影，执行是异步的，不许 sleep）。默认视图（近 7 天、不含调试）含 manual 触发，
//    播种即落窗口内。
//    不需要 prepare。
//
// ③ /#/scene（场景列表，scenes.tsx）
//    第一张表 = scenes.tsx:1167 的场景列表 AdminTable。左栏 ModuleTree 是 antd Tree
//    （api/ModuleTree.tsx:412），不是表；页内唯一另一张 <Table> 住在「从用例生成」弹窗
//    里（scenes.tsx:1396），ModalShell 未开时不渲染内容（ModalShell.tsx:43 把 open 透传
//    antd Modal，forceRender 默认 false）⇒ 未点过「新建场景▸从用例生成」时 DOM 里没有
//    它。页签条只在打开过场景后才出现（scenes.tsx:956 tabs.length>0），activeTab 初值
//    "list"（scenes.tsx:171）⇒ goto 后默认就是列表那张。
//    分母：POST /scenarios 一条（请求体逐字取自 reports.spec.mjs:15-27 的单节点 healthz
//    夹具，与 layoutParity.spec.mjs:27-31 的 REQ 同一被后端验过的形状），
//    谓词 = GET /scenarios 项目列表（sceneApi.list → /scenarios?，api/scene.ts:221；
//    页面调用在 scenes.tsx:346）。
//    不需要 prepare：默认签就是被量的那张表。
//
// ④ /#/adb/cases（ADB 用例，adbCases.tsx）
//    第一张表 = adbCases.tsx:487 的 AdminTable（左栏同样是 ModuleTree/Tree，非表）。
//    分母：POST /adb-cases 两条（steps 形状与 default_device 两态逐字照抄
//    adbCase.spec.mjs:83-94：一条留空=「任一空闲」、一条存未登记 serial——serial 存期
//    不校验存在性，见 adbCase.spec 头注 §4.5），谓词 = GET /adb-cases 项目列表。
//    不需要 prepare。
//
// ⑤ /#/adb/devices（ADB 设备，adbDevices.tsx）——**这页没有表，表尺四条全无出处**：
//    页面是卡片墙（adbDevices.tsx:1453 .tp-device-wall 网格 + card()），全文件不 import
//    任何 Table/AdminTable（文件头 imports adbDevices.tsx:26-55 可验），弹窗/抽屉默认不
//    挂载 ⇒ DOM 里一张 .ant-table-content 都没有。塞进 sweep() 会被 measure()=null 的
//    分母硬闸（rows=0）当场打死——那不是页面错，是页型对不上尺。
//    裁定照 layoutParity.spec.mjs:150-153、198-208 的 system/dashboard 先例：非表形状 =
//    文档级横向溢出（documentElement.scrollWidth ≤ clientWidth）三档逐档量 + 卡片在场。
//    分母不走 POST /adb-devices：该端点入库前**必做真 adb connect 验证**（无 TP_ADB_PATH
//    的环境一律 422 connect_failed 零入库，adbCase.spec.mjs:69-71 头注同款边界）⇒
//    改用 adbDevice.spec.mjs:30-82 已被 e2e 验过的「DB 直插」先例（同 helpers.mjs
//    insertRunDirect 的既有约定：数据经 DB 直种，与 adb 二进制无关；插 idle + offline
//    两台，不碰 Redis 锁——occupied 档才需要）。这不需要任何环境变量注入。
//    卡片 testid adb-device-card-{id}（adbDevice.spec.mjs:131/153）。
//
// 播种纪律：全部走 seedProject + asUser 直连 API（helpers.mjs:9/28），每条 POST 当场断
// 状态码，挂了能一眼看出是哪条播种；播种名一律 ≥6 字——竖排尺的自证要在真格子里塞字
// （layoutRulers.mjs:87-88 找不到 ≥6 字的格子就没处挂）。名字带时间戳：adb_device 的
// 唯一键押在 name 上（backend/app/modules/adb_test/models.py:51），每轮唯一免撞 409。
import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { APP } from "./frontLane.mjs";
import { asUser, parkBallAway, seedProject } from "./helpers.mjs";
import { E2E_DB_URL } from "./dbEnv.mjs";
import { TIERS, READINGS, dumpReadings, sweep } from "./layoutRulers.mjs";

// 靶场 origin 逐字照抄 runs.spec.mjs:10（healthz 无鉴权，reports.spec.mjs 同法使用）。
const TARGET = "http://127.0.0.1:9999";

// 直插设备的 python 解释器与 adbDevice.spec.mjs:19-20 同一取法。
const PY = process.env.TP_PYTHON
  ?? path.resolve(import.meta.dirname, "..", "..", "backend", ".venv", "Scripts", "python.exe");

/**
 * 直插两台设备（在线空闲 / 离线）——INSERT 与帧形状逐字取自 adbDevice.spec.mjs:38-82，
 * 只裁掉 occupied 分支（那要真种 Redis 锁，本页版式量测用不到）。
 * 为什么不许走 POST /adb-devices：入库前必做真 adb connect 验证，CI 无 adb 必 422。
 */
function seedDevicesDirect(projectId, devices) {
  const spec = JSON.stringify({ db: E2E_DB_URL, project_id: projectId, devices });
  execFileSync(PY, ["-c", SEED_DEVICES_PY, spec], {
    cwd: path.resolve(import.meta.dirname, "..", "..", "backend"), encoding: "utf8",
  });
}

const SEED_DEVICES_PY = `
import json, sys, uuid
from datetime import datetime, timezone
from urllib.parse import urlsplit
import pymysql

spec = json.loads(sys.argv[1])
u = urlsplit(spec["db"])
conn = pymysql.connect(host=u.hostname, port=u.port or 3306, user=u.username,
                       password=u.password, database=u.path.lstrip("/"), autocommit=True)
now = datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)
frames = {
    "idle": {"model": "Pixel 6", "os": "13", "online": True, "battery_level": 86,
             "last_check_at": datetime.now(timezone.utc).isoformat()},
    # 离线帧：心跳保留末帧机型/电量、online=False（§11.4.14 灰态的数据基础）
    "offline": {"model": "Nexus 5", "os": "8", "online": False, "battery_level": 12,
             "last_check_at": datetime.now(timezone.utc).isoformat()},
}
with conn.cursor() as cur:
    for s in spec["devices"]:
        cur.execute(
            "INSERT INTO adb_device (id, project_id, name, serial, connect_type, wifi_addr,"
            " enabled, last_state, owner_id, project_public, status, created_at, updated_at)"
            " VALUES (%s,%s,%s,%s,'wifi',%s,1,%s,NULL,1,'normal',%s,%s)",
            (str(uuid.uuid4()), spec["project_id"], s["name"], s["serial"],
             s["serial"].rsplit(":", 1)[0],
             json.dumps(frames[s["state"]], ensure_ascii=False), now, now))
conn.close()
`;

test("执行类四表：运行记录/报告/场景/ADB 用例三档零溢出、首屏 ≤8 列、无文字竖排", async ({ page }) => {
  test.setTimeout(300_000);
  const { token, projectId } = await seedProject(page, "g-exec-量测");
  const pid = (p) => "project_id=" + p;

  // ── 运行记录的分母：两条同步调试（形状逐字照抄 runs.spec.mjs:41-48/59-63）──
  const okDbg = await asUser(token, "post", "api-debug", { data: {
    project_id: projectId,
    request: { method: "GET", url: TARGET + "/healthz",
      assertions: [{ type: "status_code", expected: 200 }] },
  } });
  expect(okDbg.status, "播种失败：调试请求没发出去").toBe(200);
  expect(okDbg.body.passed, "播种失败：healthz 断言没通过，运行记录会少一条").toBeTruthy();
  const errDbg = await asUser(token, "post", "api-debug", { data: {
    project_id: projectId,
    request: { method: "GET", url: "http://127.0.0.1:1/nope", assertions: [] },
  } });
  expect(errDbg.status).toBe(200);
  expect(errDbg.body.ok, "播种失败：端口 1 本该 connection refused，它居然通了").toBeFalsy();

  // ── 场景 + 报告的分母：一条场景（场景页的行）跑一轮（报告页的行是它的投影）──
  // 请求体逐字取自 reports.spec.mjs:15-27（单节点 healthz，被后端验过的既有夹具；
  // 按记忆自编的形状会直接 422——layoutParity.spec.mjs:24-26 头注栽过这跟头）。
  const tag = Date.now().toString(36);
  const sc = await asUser(token, "post", "scenarios", { data: {
    project_id: projectId, name: "版式量测场景甲乙" + tag, priority: "P2",
    step_graph: { version: 1, nodes: [
      { key: "h", kind: "http_direct", name: "健康检查",
        config: { method: "GET", url: TARGET + "/healthz" } }] },
    variables: {}, fail_fast: true, project_public: true,
  } });
  expect(sc.status, "建场景失败，场景页与报告页都没有分母").toBe(201);
  const run = await asUser(token, "post", "scenarios/" + sc.body.id + "/run",
    { data: { project_id: projectId } });
  expect(run.status, "场景执行没发起，报告页会是空表").toBe(200);
  // 执行是异步的：轮询报告列表条数（90s 上限与轮询形状 = layoutParity.spec.mjs:80-88 先例）
  await expect
    .poll(async () => {
      const r = await asUser(token, "get", "reports?" + pid(projectId) + "&size=50");
      return r.body.items.length;
    }, { timeout: 90_000 })
    .toBeGreaterThan(0);

  // ── ADB 用例的分母：两条（serial/任一空闲两态，照抄 adbCase.spec.mjs:83-94）──
  const c1 = await asUser(token, "post", "adb-cases", { data: {
    project_id: projectId, name: "版式量测用例甲" + tag, priority: "P2",
    steps: [{ id: "a1", type: "connect", config: { addr: "10.77.0.9:5555" } }],
    default_device: "10.77.0.9:5555",
  } });
  expect(c1.status, "ADB 用例甲没建出来").toBe(201);
  const c2 = await asUser(token, "post", "adb-cases", { data: {
    project_id: projectId, name: "版式量测用例乙" + tag, priority: "P2",
    steps: [{ id: "a1", type: "connect", config: { addr: "10.77.0.8:5555" } }],
  } });
  expect(c2.status, "ADB 用例乙没建出来").toBe(201);

  // 四页的表都在默认视图（无 Tab 切换、无 query 依赖，逐页源码依据见文件头）⇒ 无 prepare。
  await sweep(page, [
    { route: "/#/runs", testId: "page-runs", name: "运行记录" },
    { route: "/#/reports", testId: "page-reports", name: "报告中心" },
    { route: "/#/scene", testId: "page-scene", name: "场景列表" },
    { route: "/#/adb/cases", testId: "page-adb-cases", name: "ADB 用例" },
  ], "执行类四表");
});

/**
 * ADB 设备页（`/#/adb/devices`）：卡片墙，**没有表**——四条表尺在这里全无出处，
 * 硬塞 sweep() 只会被「rows=0」和「没找到滚动容器」两条自证当场打死（那是尺子对不上
 * 页型，不是页面坏了）。裁定照 system/dashboard 的既有先例（layoutParity.spec.mjs:150-153
 * 的说明 + :198-208 的量法）：非表形状 = 三档视口下文档级横向溢出必须为 0，外加
 * 「卡片真在场」（否则「零溢出」与「啥也没渲染」同形）。
 * 设备行靠 DB 直种（adbDevice.spec.mjs:30-82 先例）：POST /adb-devices 必做真 adb
 * connect 验证，无 adb 环境零入库，这里不碰那条依赖，也就不需要 TP_ADB_PATH。
 * 读数表以 barSkipped 留痕（同 workbench 先例的「跳过必须留痕」纪律）：bar 那条尺挂在
 * 表上，这页没表可挂——跳过与「尺子瞎了」靠读数表里那句「条尺[跳过：非列表页]」区分。
 */
test("ADB 设备是卡片墙：非表形状量三档文档级零横向溢出（表尺无出处，显式跳过并留痕）", async ({ page }) => {
  test.setTimeout(300_000);
  const { token, projectId } = await seedProject(page, "g-exec-设备");
  // name 全局唯一（models.py:51 的唯一键只押 name）⇒ 名字带轮次戳，免撞上一跑的 409。
  const tag = Date.now().toString(36);
  // serial/name 段的格式取自 adbDevice.spec.mjs:119-121（换 10.98 段免和那条腿串数据）。
  seedDevicesDirect(projectId, [
    { name: "版式设备空闲机-" + tag, serial: "10.98.0.1:5555", state: "idle" },
    { name: "版式设备离机离线-" + tag, serial: "10.98.0.2:5555", state: "offline" },
  ]);
  // 直插的是库行，卡片状态（占用未知/空闲）依赖后端随行读的锁读数——Redis 故障只影响
  // 着色不影响行数，这里只数卡不判色，判色的腿在 adbDevice.spec.mjs:116-178。
  expect(token, "seedProject 没给出身份就没法声明这是哪个项目的设备").toBeTruthy();

  try {
    for (const width of TIERS) {
      // 视口高度 900 = sweep 内部同档同高（layoutRulers.mjs:193），两条尺保持同一把椅子。
      await page.setViewportSize({ width, height: 900 });
      await page.goto(APP + "/#/adb/devices");
      await parkBallAway(page);
      await expect(page.getByTestId("page-adb-devices")).toBeVisible();
      await expect(page.getByTestId("adb-device-wall")).toBeVisible();
      // 分母（对齐 sweep 的 15s 硬闸，layoutRulers.mjs:205）：墙上至少一张卡。
      await expect
        .poll(async () => page.getByTestId(/^adb-device-card-/).count(), { timeout: 15_000 })
        .toBeGreaterThan(0);
      const cards = await page.getByTestId(/^adb-device-card-/).count();
      // 文档级溢出尺（表尺滚动容器的读法在这里没有对应物，量法逐字照抄
      // layoutParity.spec.mjs:203-208）：卡片墙若在某档挤爆，撑出来的是文档横向滚动条。
      const doc = await page.evaluate(() => ({
        client: document.documentElement.clientWidth,
        scroll: document.documentElement.scrollWidth,
      }));
      const tagT = `/#/adb/devices @${width} 设备卡片墙`;
      await expect.soft(doc.scroll, `${tagT} 文档级横向溢出 ${doc.scroll - doc.client}px（client=${doc.client}）`)
        .toBeLessThanOrEqual(doc.client);
      // 读数留痕：rows 这格记的是卡数（非表行），over 记文档级溢出；bar 尺无出处 → 跳过留痕。
      READINGS.push({ w: width, route: "/#/adb/devices",
        over: doc.scroll - doc.client, rows: cards, barSkipped: true });
    }
  } finally {
    dumpReadings("设备卡片墙（非表形状：over=文档级，rows=卡数，bar 跳过）");
  }
});
