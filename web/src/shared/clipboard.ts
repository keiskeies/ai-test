// D424③ · 共享剪贴板写入（从 components/PermEmpty.tsx 的谨慎形状抽出，两处调用点共用一套）。
//
// 为什么必须有一层共享件，而不是每页各写一遍：内网 HTTP 部署下（CodeEditor.tsx 记的部署前提）
// `navigator.clipboard` 压根是 undefined——不是「偶尔失败」，是这条能力在部署形态里不存在。
// 每页自己写就早晚有人只写 `navigator.clipboard.writeText(...)`（undefined 上取属性直接 TypeError），
// 或者 catch 都不接（权限被拒时静默吞掉，用户以为复制成功了）。形状收敛在这里：
// 守卫（可选链）→ 成功/被拒/不支持三态如实返回，**话术一律留给调用方**——
// 「复制什么、失败后摊在哪」是页面的事，本模块只回答「复制成功了吗」。
//
// 三态为什么不能塌成布尔：「浏览器不支持」（部署形态，永远不会有剪贴板）与
// 「用户拒绝了权限」（瞬时、可再试）是给用户的两种不同的话；PermEmpty 的两条 fallback
// 话术（钉在 PermEmpty.test.tsx）各自对应其一，塌成布尔就必有一句说谎。

/** `writeClipboard` 的三种诚实结局（见文件头）。 */
export type ClipboardOutcome = "ok" | "rejected" | "unsupported";

/**
 * 把 text 写进系统剪贴板；永不 reject——所有失败模式都折叠进返回值。
 * 守卫必须是 `navigator.clipboard?.writeText`（两层都可能缺：clipboard 整体 undefined，
 * 或非安全上下文下存在但没有 writeText）。
 */
export function writeClipboard(text: string): Promise<ClipboardOutcome> {
  if (!navigator.clipboard?.writeText) return Promise.resolve<ClipboardOutcome>("unsupported");
  return navigator.clipboard.writeText(text).then(
    () => "ok" as const,
    // writeText 的 reject（NotAllowedError 等）——不追异常类型，调用方只需要知道「没成」。
    () => "rejected" as const,
  );
}
