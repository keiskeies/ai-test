/**
 * e2e 的前端车道：**e2e 自己拥有的那个 origin**，唯一来源。
 *
 * 为什么要有这个文件（D428）：`playwright.config.ts` 与 15 个 spec 各自硬写了
 * `http://127.0.0.1:5173`。而 5173 按仓库规矩（AGENTS.md §2）是「全局只许一个 vite dev」
 * 的开发车道 ⇒ **e2e 和开发抢同一个端口**。两件事因此永远是二选一：
 *
 * - 要么开发中的 dev 活着，playwright 的 `reuseExistingServer: true` **静默复用它**，
 *   于是 ⑦ 跑的是 dev 现编译的磁盘代码，不是 `pnpm build:e2e` 那份 `dist/` ——
 *   `globalSetup` 里那句「dist 必须是带夹具页的构建」只保证文件在盘，管不住谁在服务；
 * - 要么先停掉别人的 dev 才能跑 ⑦，而「杀不是自己起的进程」属破坏性动作，得先要人点头。
 *
 * 本仓 2026-12-07 实测到 5173 上是一个盘外工具的 dev（`@vite/client` 在应答），
 * ⑦ 的前置「5173 没有 dev」直接不成立 —— 这就是上面那条静默复用会真实发生的形状。
 *
 * **端口取 5321 的依据**（不是随手挑的）：
 * - e2e 后端在 `8321`（playwright webServer 自起自收），前端取同段可读的 `5321`，
 *   两个端口一看就知道是一对；
 * - `5173` 被 AGENTS.md §2 钉成 vite dev 专属、`5175` 与 `8320`/`8322` 是 preview 与
 *   pytest UI 靶场的历史占用段（`backend/tests/test_ui_debug.py:30` 明写「前端车道端口
 *   绝不占用」，从 8322 起顺延）；
 * - 2026-12-08 实测：`netstat` 无监听、全仓 `grep -rn "5321"`（docs/web/backend/.github，
 *   排 node_modules）零命中 ⇒ 不是抢来的号。
 * 要挪只用 `TP_E2E_FRONT_PORT`，**不许再在任何文件里写第二个 5173 字面量**。
 */
const raw = process.env.TP_E2E_FRONT_PORT;
const port = raw === undefined || raw.trim() === "" ? 5321 : Number(raw);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error(`TP_E2E_FRONT_PORT 得是个 1~65535 的整数，收到 ${JSON.stringify(raw)}`);
}

/** spec 里 `page.goto(APP + "/#/…")` 用的 origin（不含尾斜杠）。 */
export const APP = `http://127.0.0.1:${port}`;
export const E2E_FRONT_PORT = port;
