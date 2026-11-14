// §11.6 浅色主题唯一真相：Token 名与 CSS var 一一对应（深色三期只换映射）。
export const tp = {
  primary: {
    50: "#EAF6F1", 100: "#D6ECE2", 200: "#ABD9C7", 300: "#7CC3A6", 400: "#52B391",
    500: "#2BA47D", 600: "#1D7257", 700: "#175A45", 800: "#124636", 900: "#0D3427",
  },
  func: {
    success: "#1D7257", successBg: "#EAF6F1",
    processing: "#4C86E8", processingBg: "#EDF3FE",
    warning: "#D48806", warningBg: "#FDF4E3",
    error: "#D3564F", errorBg: "#FBEBEA",
    skip: "#8B8E94", skipBg: "#F2F3F4",
    notRun: "#C0C6CC",
  },
  domain: { api: "#5B8FF9", ui: "#9270CA", adb: "#47A861", pilot: "#13A8A8" },
  text: { 1: "#1F2833", 2: "#5F6B76", 3: "#8A949E", 4: "#B4BBC2" },
  bg: { layout: "#F6F8F7", container: "#FFFFFF", hover: "#F2F6F4", selected: "#EAF6F1" },
  split: "#EBEEF0", border: "#E2E6E9", borderHover: "#C4CBD1", mask: "rgba(31,40,51,.45)",
  chart: ["#2BA47D", "#5B8FF9", "#9270CA", "#D48806", "#47A861", "#13A8A8", "#D3564F", "#8B8E94"],
  font: "-apple-system, PingFang SC, HarmonyOS Sans SC, Microsoft YaHei, sans-serif",
  mono: "JetBrains Mono, Consolas, monospace",
  shadow: {
    s1: "0 1px 2px rgba(16,24,40,.05)",
    s2: "0 4px 12px rgba(16,24,40,.08)",
    s3: "0 12px 32px rgba(16,24,40,.14)",
  },
} as const;

// AntD5 ConfigProvider theme（14px 基准 / 控件圆角 6 / 卡片 8）
export const antdTheme = {
  token: {
    colorPrimary: tp.primary[600],
    colorInfo: tp.func.processing,
    colorSuccess: tp.func.success,
    colorWarning: tp.func.warning,
    colorError: tp.func.error,
    colorText: tp.text[1],
    colorTextSecondary: tp.text[2],
    colorTextTertiary: tp.text[3],
    colorTextQuaternary: tp.text[4],
    colorBorder: tp.border,
    colorBorderSecondary: tp.split,
    colorBgLayout: tp.bg.layout,
    borderRadius: 6,
    fontSize: 14,
    fontFamily: tp.font,
    controlHeight: 32,
    wireframe: false,
  },
  components: {
    Card: { borderRadiusLG: 8, paddingLG: 20 },
    Layout: { headerBg: tp.bg.container, bodyBg: tp.bg.layout },
    Menu: { itemHeight: 40, itemSelectedBg: tp.primary[50], itemSelectedColor: tp.primary[600] },
    Table: { headerBg: "#FAFBFB", headerColor: tp.text[3], rowHoverBg: tp.bg.hover },
  },
};
