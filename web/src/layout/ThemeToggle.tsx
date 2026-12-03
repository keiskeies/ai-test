// 主题开关（2026-12-04 业主裁定）：**只有日间/夜间两挡**，点击直接互切，不再有「跟随系统」这一挡。
//
// 两件事要说清：
// · 「没点过时按 prefers-color-scheme 落深浅」仍然保留——但那是**默认值**，不是一个可选挡位；
//   点过一次就是显式覆盖（口径在 ui/themeMode.ts 与 index.html 的内联脚本，两处必须同步）。
// · hover tip 一并去掉：这个按钮只有一个动作，图标本身就是当前状态，再弹一句
//   「主题：深色（点击切到浅色）」只是把已经看见的东西念一遍。
//
// Pilot 全幅工作台自带顶栏，也要有同一个开关——全站只许有一份「深浅怎么切」的实现。
import { MoonOutlined, SunOutlined } from "../ui/icons";
import { useTheme } from "../ui/themeMode";

export default function ThemeToggle() {
  const { mode, setPref } = useTheme();
  const next = mode === "dark" ? "light" : "dark";
  return (
    <button type="button" className="tp-iconbtn" data-testid="theme-toggle"
      aria-label={mode === "dark" ? "切换到日间" : "切换到夜间"}
      onClick={() => setPref(next)}>
      {mode === "dark" ? <MoonOutlined size={17} /> : <SunOutlined size={17} />}
    </button>
  );
}
