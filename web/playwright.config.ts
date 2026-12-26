import path from "node:path";
import { defineConfig } from "@playwright/test";
// e2e 库的连接串：进程环境 → backend/.env 派生 → 响亮报错（口径见 e2e/dbEnv.mjs 文件头）
import { E2E_DB_URL, E2E_REDIS_URL } from "./e2e/dbEnv.mjs";
// e2e 自己的前端车道（D428）：默认 5321，端口出处与理由见 e2e/frontLane.mjs 文件头
import { APP, E2E_FRONT_PORT } from "./e2e/frontLane.mjs";
// e2e 的靶场车道：默认 9999，可被 TP_E2E_TARGET_PORT 覆盖（9999 被第三方应用占用时），
// 端口出处与理由见 e2e/targetLane.mjs 文件头
import { TARGET, E2E_TARGET_PORT } from "./e2e/targetLane.mjs";

const BACKEND = "http://127.0.0.1:8321";
const FRONT = APP;
const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, "..");
// Windows 开发用 venv 绝对路径；CI(Linux) 设 TP_PYTHON=python（setup-python 已装依赖）
const PY = process.env.TP_PYTHON ?? path.join(ROOT, "backend", ".venv", "Scripts", "python.exe");

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  // workers 为什么是 1（不是「先这样写着」）：判定规则原文抄在这里，供以后每条新用例自查 ——
  // **一条用例可以并发，当且仅当它读写的行全部落在自己 seed 出来的项目内，并且它的任何断言
  // 都不是全局计数**（同口径见 docs/2026-12-13-e2e-consolidation.md §3）。今天有三样共享的
  // 可变状态挡住它：① e2e 库不 wipe（globalSetup 只做 alembic upgrade head）；② 一个后端进程
  // （TP_EXEC_MODE=inline，同进程跑引擎）；③ 全局表 —— model_config 没有 project_id，
  // 那两条漏卡的 spec 已删，机制还在（globalSetup.mjs:15-17 记着）。
  // 放开的方式**不是**把这里改成 N（那会让所有既有用例突然并发，而没人核过它们的隔离性），
  // 而是给满足上面判据的用例单独挂 test.describe.configure({ mode: "parallel" })，
  // 再用 `-j 3` 实跑一次证明互不污染 —— 没跑过就没有依据，所以这里保持 1。
  // D1189：已按此落地四个文件（layoutParity / layoutOptimization / sceneList / overlays）
  // 挂 parallel，`-j 1` 与 `-j 3` 各实跑一次都绿；默认仍然串行，只有命令行给 `-j N`
  // 才并发（auth 改全局登录态，仍串行）。
  // D1290：p2FilterPushdown / p2Home 逐条复核过 —— 两条都只读写自己 seedProject 建的项目
  // （项目名带时间戳、报表定义/定时任务按 project_id 建了又删），没有任何全局计数断言，
  // 按同一判据补挂 parallel；`-j 1` 与 `-j 3` 各实跑一次都绿。
  workers: 1,
  reporter: [["list"]],
  // dist/ 必须是带夹具页的构建（e2e/globalSetup.mjs 说人话报错，而不是让 editor.spec 超时）
  globalSetup: "./e2e/globalSetup.mjs",
  use: {
    baseURL: FRONT,
    viewport: { width: 1440, height: 900 },
    // 红了要有现场。这两项此前没开，于是失败时只剩 list reporter 那几行文本 —— 而 e2e 的红
    // 恰恰最难靠文本复现（时序、视口、真 HTTP 往返）。只在失败时留，成功用例不产文件；
    // 产物落 test-results/（web/.gitignore:4 已忽略），不会进提交。
    // 位置有讲究：必须待在**这个** use 里。同一个对象字面量里写两个 use 键，JS 静默取后者，
    // 写在前一份里等于没写（本仓踩过）。兜得住它的是类型检查而不是人眼：npx tsc -b 报
    // TS1117 "An object literal cannot have multiple properties with the same name"（实测输出）。
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: [
    {
      // 先跟到 head 再起服务：e2e 库落后一版就是满屏 500，排查成本极高
      command: `"${PY}" -m alembic upgrade head && "${PY}" -m uvicorn app.server:app --port 8321`,
      cwd: path.join(ROOT, "backend"),
      env: {
        TP_ENV: "e2e",
        TP_DB_URL: E2E_DB_URL,
        TP_REDIS_URL: E2E_REDIS_URL,
        TP_SECRET_KEY: "e2e-secret-key-0123456789abcdef0123456789",
        TP_BOOTSTRAP_ACCOUNT: "admin",
        TP_BOOTSTRAP_PASSWORD: "E2e@Pass123",
        TP_MODEL_SEED_BASE_URL: "fake://basic_two_tools",
        TP_MODEL_SEED_NAME: "fake-basic",
        // e2e 后端没有 Celery worker：不设这个的话 exec_mode 默认 celery，任何执行场景的
        // e2e 都会 503 executor_unavailable。inline 跑的是同一份引擎（R42）；「真走 worker」
        // 由 backend/scripts/verify_worker.py 单独证明，e2e 只断言产品行为（计划 T9 裁定）。
        TP_EXEC_MODE: "inline",
        // 1D T10 假 adb 的 opt-in 直通：env 对象会整体替换 process.env，所以假设备通路
        // 必须显式转接（不设 = 形状与之前完全一致，mixedScene ① 的「无设备如实红」照常跑；
        // 设了 = mixedScene ②③ 的全绿通路与 demo 手册 §3 手持路径同源）。
        // 生成这对路径的命令见 docs/superpowers/plans/README-1d-demo.md §门禁不依赖 emulator。
        ...(process.env.TP_ADB_PATH ? { TP_ADB_PATH: process.env.TP_ADB_PATH } : {}),
        ...(process.env.FAKE_ADB_STATE ? { FAKE_ADB_STATE: process.env.FAKE_ADB_STATE } : {}),
      },
      url: BACKEND + "/api/v1/healthz",
      timeout: 120_000,
      reuseExistingServer: true,
      stdout: "pipe",
      stderr: "pipe",
    },
    {
      // 靶场：真 HTTP 目标（e2e 的调试请求真的打到它，不用假传输）。
      // 端口经 TP_TARGET_PORT 转接 targetLane 的唯一来源（默认 9999；被占的机器上
      // 设 TP_E2E_TARGET_PORT 即可挪走，理由见 e2e/targetLane.mjs 文件头）。
      // reuseExistingServer: true 保留——9999 若被**别人的**应用占着（实测发生过），
      // 健康检查通过 = 那上面恰好跑着可用的靶场就复用，不通 = 响亮失败，不静默。
      command: `"${PY}" scripts/target_app.py`,
      cwd: path.join(ROOT, "backend"),
      env: { TP_TARGET_PORT: String(E2E_TARGET_PORT) },
      url: TARGET + "/healthz",
      timeout: 120_000,
      reuseExistingServer: true,
      stdout: "pipe",
      stderr: "pipe",
    },
    {
      // D428：前端车道是 e2e 专属端口（默认 5321），**不复用任何东西** ⇒
      // `reuseExistingServer: false`。挂在 5173 上时，别人活着一个 dev 就会被静默复用，
      // 测的其实是磁盘现编译的代码而不是这份 dist；换到专属端口后端口被占 = 上一轮
      // preview 或占号者没清场，响亮失败比静默复用便宜。dist 新鲜度另由 globalSetup 拦。
      command: `npx vite preview --host 127.0.0.1 --port ${E2E_FRONT_PORT} --strictPort`,
      cwd: HERE,
      env: { TP_BACKEND: BACKEND },
      url: FRONT,
      timeout: 120_000,
      reuseExistingServer: false,
      stdout: "pipe",
      stderr: "pipe",
    },
  ],
});