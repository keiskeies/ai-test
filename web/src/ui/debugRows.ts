// UI 调试载荷的纯换算件（T17）：把后端 UiDebugOut 摊平成界面直接渲染的行。
// 纯模块（无 React/DOM）——node 环境 vitest 可测，与 commands.ts 同一纪律。
// 后端形状的事实源（debug_services.py:475 UiDebugOut / ui_core._row_cmd）：
//   commands[] = {id,type,status,message,elapsed_ms,assertions,detail}
//   artifacts[] = {kind,step_key,ref,bytes,reason}，ref 是 {run_id}/{name} 相对路径
// R108：断言行 {type,passed,expected,actual,error,path} 直接进 api/DebugPanel，这里只收集不改写。

/** 与后端 UiDebugOut 手写镜像（schema.d.ts 的 POST 响应是 unknown，照 ui.ts 的 Page 同法）。 */
export interface UiDebugResult {
  run_id: string;
  status: string; // passed/failed/error/cancelled
  ok: boolean;
  passed: boolean;
  elapsed_ms: number;
  error: string | null;
  env_name: string | null;
  vars: Record<string, string>;
  commands: Record<string, unknown>[];
  artifacts: UiArtifactRef[];
}

export interface UiArtifactRef {
  kind: string; // SCREENSHOT / DOM
  step_key: string;
  ref: string;
  bytes: number;
  reason?: string | null;
}

/** ref "{run_id}/{name}" → fetchArtifactBlob 要的 name（ref 前缀就是 run 目录，不猜第二套拼法）。 */
export function artifactName(ref: string): string {
  const i = ref.lastIndexOf("/");
  return i >= 0 ? ref.slice(i + 1) : ref;
}

export interface ShotRow {
  name: string;
  reason: string;
}

/** 按命令行归组的截图（step_key = 命令 id，R102）；DOM 快照不进这里（不是图）。 */
export function shotsByStep(artifacts: UiArtifactRef[]): Record<string, ShotRow[]> {
  const map: Record<string, ShotRow[]> = {};
  for (const a of artifacts ?? []) {
    if (!a || a.kind !== "SCREENSHOT" || typeof a.ref !== "string" || a.ref === "") continue;
    const key = String(a.step_key ?? "?");
    (map[key] ??= []).push({ name: artifactName(a.ref), reason: String(a.reason ?? "截图") });
  }
  return map;
}

/**
 * 报告侧（step detail 的 detail.artifacts 摘要）截图 → 按**命令 id** 归组。
 * 制品 key 有两种实测形状，这里都落到同一行组：
 *   · 独立 UI 运行：_execute_ui_run 直接按命令 id 落 step_key，摘要没有 command 键；
 *   · 场景内 ui_case：h_ui_case 按画布步骤 key 落 step_key（保证报告制品区按步骤对得上号），
 *     命令 id 留在摘要的 command 键里保 provenance。
 * （golden test_golden_1c 的两段制品断言是这两种形状的事实源。）
 */
export function shotsByCommand(
  artifacts: Array<UiArtifactRef & { command?: string | null }>,
): Record<string, ShotRow[]> {
  return shotsByStep((artifacts ?? []).map((a) => (
    a && typeof a.command === "string" && a.command !== ""
      ? { ...a, step_key: a.command }
      : a
  )));
}

/** 收集全部断言行（保持命令行顺序；R108 形状原样透传，不改键名）。 */
export function assertionRows(commands: Record<string, unknown>[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const c of commands ?? []) {
    const rows = c?.assertions;
    if (Array.isArray(rows)) out.push(...(rows as Record<string, unknown>[]));
  }
  return out;
}

/** 命令行 → 可渲染行；对缺键的畸形载荷也给出行（显示 "?"），绝不抛。 */
export interface DebugCmdRow {
  id: string;
  type: string;
  status: string;
  message: string;
  elapsed_ms: number;
  assertions: number;
}

export function cmdRows(commands: Record<string, unknown>[]): DebugCmdRow[] {
  return (commands ?? []).map((c, i) => ({
    id: typeof c?.id === "string" && c.id !== "" ? c.id : "?" + (i + 1),
    type: typeof c?.type === "string" ? c.type : "?",
    status: typeof c?.status === "string" ? c.status : "error",
    message: typeof c?.message === "string" ? c.message : "",
    elapsed_ms: typeof c?.elapsed_ms === "number" ? c.elapsed_ms : 0,
    assertions: Array.isArray(c?.assertions) ? (c.assertions as unknown[]).length : 0,
  }));
}
