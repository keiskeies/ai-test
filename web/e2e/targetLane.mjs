/**
 * e2e 的靶场车道：真 HTTP 目标（backend/scripts/target_app.py）的端口，唯一来源。
 *
 * 为什么要有这个文件（仿 D428 frontLane 的先例，2026-12-19）：
 * - 9999 是 e2e 靶场的历史约定端口（target_app.py 的默认值、playwright webServer 的
 *   healthz 探测都钉着它）；
 * - 但 9999 是公共号段，本机实测被一个无关第三方应用长期占用（2026-12-19：
 *   WorkBuddy-app.exe，PID 104388，12-17 起一直在听），playwright 的 webServer 绑不上
 *   直接 exit 3，整条 e2e 起不来；
 * - 「杀不是自己起的进程」属破坏性动作（AGENTS.md §4），不能为了跑 e2e 去杀别人的应用；
 * - 所以靶场端口必须可覆盖：TP_E2E_TARGET_PORT 指路。**默认仍是 9999**（约定不变，
 *   没被占的机器 / CI 上零感知），被占的机器上设一次环境变量即可。
 *
 * 覆盖值取 9998 的依据（不是随手挑的）：
 * - 9998 是 seed_demo.py 演示假接收端的既有号段（其 TP_DEMO_HOOK_URL 默认值），
 *   跟靶场同段可读，一看就知道是「演示 / 靶场」这一族；
 * - e2e 车道与业主演示车道不同时跑（演示假接收端是演示时手动起的临时收端），
 *   2026-12-19 实测 netstat 无监听 ⇒ 不是抢来的号。
 * 要挪只用 TP_E2E_TARGET_PORT，不许再在任何文件里写第二个 9999 字面量。
 */
const raw = process.env.TP_E2E_TARGET_PORT;
const port = raw === undefined || raw.trim() === "" ? 9999 : Number(raw);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error(`TP_E2E_TARGET_PORT 得是个 1~65535 的整数，收到 ${JSON.stringify(raw)}`);
}

/** 靶场 origin（不含尾斜杠），spec 里拼 /healthz、/order/1 这类路径用。 */
export const TARGET = `http://127.0.0.1:${port}`;
export const E2E_TARGET_PORT = port;