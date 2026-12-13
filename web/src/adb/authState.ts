// 设备授权态（六档）的前端唯一词表 —— 计划 §8「状态点从二值 → 六档着色」。
//
// 为什么卡片原来只有二值：`online` 是 `auth_state == "ready"` 的**派生**字段
// （adb_state.py:9 明写「这两个字段最容易互相打架，所以 online 由本模块派生」），
// 所以旧卡片读 `online` 时，unauthorized / authorizing / connecting / error 全都被
// 压成「离线」灰点 —— 而那正是最不该只显示一片灰的几档：unauthorized 只差在设备屏幕上
// 点一下「允许」，灰点会让人去拔线重插。六档从 `last_state.auth_state` 直接读，
// **不读 online**（读了就又回到二值）。
//
// 词表与 backend/app/modules/execution/adb_state.py 的 AUTH_STATES 逐字对齐（七值含
// unknown 兜底）。这个方向不能反：生成物 schema.d.ts 本窗口不重跑 gen:api，引不到
// 枚举，所以在这里抄一份并靠 adbDevices.test.tsx 的「与后端词表同集合」腿钉住漂移。

/** 后端 AUTH_STATES 的镜像：六档 + `unknown`（一次都没读到 / 读到的词不认识）。 */
export const AUTH_STATES = [
  "ready", "authorizing", "unauthorized", "connecting", "offline", "error", "unknown",
] as const;
export type AuthState = (typeof AUTH_STATES)[number];

/** 表外的值（后端将来加档、或别的工具写的脏行）一律降 `unknown`，不许抛也不许当 ready。 */
export function authStateOf(state: Record<string, unknown> | null | undefined): AuthState {
  const v = state?.auth_state;
  return typeof v === "string" && (AUTH_STATES as readonly string[]).includes(v)
    ? (v as AuthState) : "unknown";
}

/**
 * 状态点六档着色。三条口径：
 * - 色值一律 CSS var（深浅两套自动跟随，同 CARD_COLOR 的理由）；
 * - **只有 `ready` 是绿的**：其余五档都不该被扫读成「一切正常」；
 * - `authorizing` 与 `connecting` 同为蓝 = 「在推进，等一下」。这两档分开是因为
 *   **话**不同（一个等授权框、一个等链路），色可以同——点讲的是「要不要现在动手」。
 * - `unauthorized` 用红而不是琥珀：它是本页唯一「动一下手就能好」的档，需要抢注意力；
 *   `error`（bootloader/recovery/host 等）用琥珀：那是要换处置路径的异常，不是点一下的事。
 */
export const AUTH_DOT_COLOR: Record<AuthState, string> = {
  ready: "var(--tp-primary-500)",
  authorizing: "var(--tp-func-processing)",
  connecting: "var(--tp-func-processing)",
  unauthorized: "var(--tp-func-error)",
  offline: "var(--tp-text-4)",
  error: "var(--tp-func-warning)",
  unknown: "var(--tp-text-4)",
};

/**
 * 状态标签的 antd 预设色（与点同调）。**只有色变、字不变**：Tag 的文字是冻结的诚实口径
 * （「空闲/占用/离线/占用未知」，且与筛选条、后端 state 词表逐字对齐），语义不靠颜色承载，
 * 颜色只负责让「点」和「标签」不再各说一套话（未授权时点是红的、标签却还是 default 灰）。
 */
export const AUTH_TAG_COLOR: Record<AuthState, string> = {
  ready: "green", authorizing: "blue", connecting: "blue", unauthorized: "red",
  offline: "default", error: "volcano", unknown: "default",
};

/**
 * 授权态的中文（C-2 新增，本仓唯一一份）。**与 `AUTH_TAG_COLOR` 同样是全档覆盖的
 * `Record<AuthState, string>`** —— 编译期就挡漏档，运行时漏档由 `authLabel` 兜原码。
 *
 * 三条口径：
 * - 这是**授权维**的话，不是设备**占用维**的话。上面 `AUTH_TAG_COLOR` 的注释里那句冻结口径
 *   「空闲/占用/离线/占用未知」说的是 occupation（idle/occupied/offline/unknown，
 *   adbDevices.tsx:72），一个讲「这台能不能派活」、一个讲「主机认不认这台」，
 *   两维在 adbDevices 的卡片上是并排各说各的（:1174-1178），抄过来就是把两件事说成一件。
 * - `unknown` 不许假装认识。本文件的纪律是「未知就不解释」（`AUTH_GUIDE_SOURCES.unknown`），
 *   标签也一样：「授权态未知」承认的是**我们没读到状态词**这件事实，而不是编一个具体态。
 * - 词要短到能进 125px 的表格列（adbDiscover.tsx 的「授权态」列宽），所以是「已授权」
 *   而不是「已授权，可执行测试」——后者归 `AUTH_HINTS` / `authRowText` 那句话。
 */
export const AUTH_LABELS: Record<AuthState, string> = {
  ready: "已授权",
  authorizing: "授权中",
  unauthorized: "未授权",
  connecting: "连接中",
  offline: "离线",
  error: "读数异常",
  unknown: "授权态未知",
};

/**
 * 查授权态中文。入参收 `AuthState`（已归一的档）也收原始 `auth_state` 串：
 * 后者先过 `authStateOf` 归一，所以表外的词（后端将来加档）落到 `unknown` 的中文，
 * 而不是画一个空白 —— 加档时页面翻成「授权态未知」是**诚实**的，画空白才是要治的病
 * （`adbTroubleshoot.contract.test.ts:219-226` 那条门挡的正是后一种；本表只覆盖授权维，
 * 「建议通路」那一列按同一份理由继续直出原值）。
 */
export function authLabel(state: AuthState | string | null | undefined): string {
  return AUTH_LABELS[authStateOf(typeof state === "string" ? { auth_state: state } : state)];
}

/**
 * 卡片上那句「能照着做的话」。**优先用后端 `auth_hint`**（adb_state.AUTH_HINTS，四档有），
 * 前端不另抄一份同样的话；后端没给的三档（ready/error/unknown）这里补的是**不同源**的
 * 信息（error 补 adb 原词），补不出的就返回 null —— 空着比编一句强（§13 纪律 1）。
 */
export function authRowText(state: Record<string, unknown> | null | undefined): string | null {
  const hint = state?.auth_hint;
  if (typeof hint === "string" && hint.trim()) return hint.trim();
  const auth = authStateOf(state);
  if (auth !== "error") return null;
  const raw = state?.raw_state;
  return typeof raw === "string" && raw.trim()
    ? `读数异常，adb 原词：${raw.trim()}（不是能跑测试的状态）`
    : "读数异常：这次没拿到 adb 的原词";
}

/**
 * 授权引导正文（点卡片主操作打开）。每档给「能照着做的动作」，并在末行标出处：
 * **标 adb 官方/AOSP 的标成官方，标我们自己经验的老实标经验**——「撤销 USB 调试授权」
 * 具体进哪个版本官方未成文（计划 §2.6），写成官方就是假权威。
 * ready 档理论上到不了这里（入口只在未授权时出现），给一句实话而不是空弹窗。
 */
export const AUTH_GUIDE_STEPS: Record<AuthState, string[]> = {
  unauthorized: [
    "点亮屏幕，在设备的「允许 USB 调试」弹窗上点允许（首次连接、换执行机、或授权被撤销都会弹）。",
    "Android 11 起授权 7 天自动过期（AOSP DEFAULT_ADB_ALLOWED_CONNECTION_TIME = 604800000），到期后要重新点一次允许。",
    "在设备上找不到那台主机的授权：开发者选项 → 撤销 USB 调试授权，然后重连重弹（该入口具体在哪个版本，官方未成文，因设备而异）。",
    "设备上一个弹窗都没有：先换数据线、再换 USB 口；执行机侧 ~/.android/adbkey 就是授权本体，换机或换容器等于换身份。",
    "平台不做批量自动免弹窗授权：user 版机型官方没有任何手段，承诺了就是假绿。",
  ],
  authorizing: [
    "授权正在协商，等 2–5 秒再刷新，先别急着重连（急着重连会把协商打断，反而更慢）。",
    "顺手把屏幕点亮：屏幕熄了设备可能不弹授权框。",
  ],
  connecting: [
    "链路还在建立，稍后刷新即可。",
    "长时间停在连接中：网络通路回「测试连接」重发一次 adb connect；USB 线重插一次。",
  ],
  offline: [
    "先重连：USB 用 adb reconnect，网络通路断开再连一次。",
    "不行就拔插一次线，或在执行机上重启 adbd。",
    "网络通路还要区分「端口没人听」：connection refused 是对端根本没在监听，与「连上了但没授权」是两件事。",
  ],
  error: [
    "bootloader / recovery / rescue / sideload / detached 这些模式跑不了测试，先把设备切回系统。",
    "host 是 adb 自己列出的伪设备行，不是一台真机器。",
    "Linux 上出现在状态列的 no permissions (…) 是宿主机 USB 权限（udev 规则），属运维问题不是设备问题。",
  ],
  ready: [
    "这台设备已授权，无需处理。",
    "如果刚才还报未授权：等一轮心跳（15s）刷新，或点「测试连接」立刻重读一次。",
  ],
  unknown: [
    "这条读数我们认不出来（没有状态词，或状态词不在词表里），所以不猜它是什么。",
    "打开「测试连接」看 adb 的原始输出，那是唯一可信的一句。",
  ],
};

/**
 * 授权引导的出处说明（与步骤分开显示：步骤是「做什么」，这句是「凭什么」）。
 */
export const AUTH_GUIDE_SOURCES: Record<AuthState, string> = {
  unauthorized: "出处：AOSP 授权时长常量与 adb 官方文档为官方成文；「撤销授权入口在哪一版」为社区经验，已如实标注。",
  authorizing: "出处：本仓 docs/2026-12-06-adb-device-access-plan.md §2.3 的 adb 状态-处置对照表。",
  connecting: "出处：同上（connecting 是 track-devices 会推的一档，旧代码当离线会假红）。",
  offline: "出处：同上；connection refused 的区分来自 §2.3 错误原文表。",
  error: "出处：同上（bootloader/recovery/host 的归类来自 adb_state._STATE_TABLE）。",
  ready: "出处：本模块词表与 adb_state.AUTH_STATES 同集合。",
  unknown: "出处：未知就不解释——编一句处置建议比留白更有害。",
};

/**
 * 只有 `unauthorized` 抢主操作。判别：这一步是不是「人现在就能做、做完就好了」——
 * authorizing / connecting 的正确处置是「等」，把它们摆成主操作等于鼓励人去干预；
 * error（bootloader 等）与 unknown 的处置不在点子上。所以引导入口全页只有这一枚。
 */
export function authGuideOpen(state: Record<string, unknown> | null | undefined): boolean {
  return authStateOf(state) === "unauthorized";
}

/**
 * 这三档**不许**把卡片压成 opacity 0.72 的灰卡。
 * 共同点：transport 在、设备看得见、事情正在推进或只差人动手一下。灰卡说的是「这台没了」，
 * 把 unauthorized 灰掉正是计划 §8 点名要治的「只有一片灰」——读者看不出它其实只差在屏幕上
 * 点一下允许，下一步就去拔线重插，把一次点击的事做成一次重连。
 * offline / error / unknown 反过来：现在这张卡上确实无事可做，安静地灰是对的。
 */
export const AUTH_ACTIONABLE: readonly AuthState[] = ["unauthorized", "authorizing", "connecting"];

export function authActionable(state: Record<string, unknown> | null | undefined): boolean {
  return AUTH_ACTIONABLE.includes(authStateOf(state));
}
