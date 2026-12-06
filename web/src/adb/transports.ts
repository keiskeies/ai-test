// ADB 通路（transport）词表的前端唯一出处（D410/D412-a，计划 §4.1 / §5）。
//
// 为什么单独一个文件：通路这一维要在三个地方出现——添加弹窗的四选、发现清单的「建议通路」、
// 设备卡片的通路标签。抄三份的结局和后端当年「六份手抄词表」那次一样：改一处漏两处，
// 于是下拉里有 wireless_mdns、卡片上却画成「—」。
//
// **顺序有意义**：`TRANSPORT_OPTIONS` 数组顺序 = 添加弹窗里四选从左到右的顺序，
// 按「日常最常用 → 最不常用」排（无线调试存地址是 A11+ 的正路，放第一）。
// 值域与后端 app/modules/adb_test/models.py 的 TRANSPORTS 逐字一致（execution/adb_connect.py
// 的 TRANSPORTS 也是同一份的四格展开）；对不上时后端 422（pattern 由 join 生成），
// 所以这里的类型是 `as const` 的联合，写错值编译期就红。
export type Transport = "wireless_tls" | "wireless_mdns" | "tcpip" | "usb";

export const TRANSPORTS = ["wireless_tls", "wireless_mdns", "tcpip", "usb"] as const;

export interface TransportMeta {
  value: Transport;
  /** 选项/标签用的短名。 */
  label: string;
  /** serial 输入框的占位（§4.1：serial 的取值域跟着通路变，占位必须跟着换）。 */
  serialPlaceholder: string;
  /** serial 必填时的人话——「WiFi 地址必填」在 USB 格是假话。 */
  serialRequired: string;
  /** 这一格实际会发什么动词（§5 矩阵的口语版，让人知道点下去会发生什么）。 */
  verify: string;
}

export const TRANSPORT_META: Record<Transport, TransportMeta> = {
  wireless_tls: {
    value: "wireless_tls",
    label: "无线调试 · 存地址",
    serialPlaceholder: "配对后设备屏幕上「IP 地址与端口」，如 192.168.1.20:38765",
    serialRequired: "无线调试的连接地址必填（ip:port，端口在开发者选项里看）",
    verify: "会发 disconnect + connect + get-state；端口每次重启都会变，漂移后用「刷新地址」。",
  },
  wireless_mdns: {
    value: "wireless_mdns",
    label: "无线调试 · 自动发现",
    serialPlaceholder: "mDNS 实例名，如 Pixel-6:_adb-tls-connect._tcp（从下方发现清单选最稳）",
    serialRequired: "实例名必填（含冒号，形如 设备名:_adb-tls-connect._tcp）",
    verify: "存的是实例名不是 ip:port：设备换端口后 adb 自己跟随，不必回来改档案。",
  },
  tcpip: {
    value: "tcpip",
    // 标签里不带「adb tcpip 5555」：四格等宽（Segmented block）时这串会吃掉 69px，
    // 真浏览器里（1024 与 1280 同）被 ellipsis 成「网络 adb（adb …」。端口动词在 verify 里说全。
    label: "网络 adb tcpip",
    serialPlaceholder: "WiFi 地址 ip:port，如 192.168.1.20:5555",
    serialRequired: "WiFi 地址必填（ip:port）",
    verify: "会发 adb connect + get-state；需要设备先跑过 adb tcpip 5555（Android 11 起不建议走这条）。",
  },
  usb: {
    value: "usb",
    label: "USB 线",
    serialPlaceholder: "设备串号（adb devices 第一列），如 R58N123ABC 或 emulator-5554",
    serialRequired: "设备串号必填（adb devices 第一列，不含冒号的那个）",
    verify: "只发 get-state，**不发 connect**——USB 设备没有可 connect 的地址，发了一定失败。",
  },
};

export const TRANSPORT_OPTIONS: TransportMeta[] = TRANSPORTS.map((t) => TRANSPORT_META[t]);

/** 表外值的兜底标签：后端词表若扩了而这里没跟上，界面要显式说「未知通路」而不是画个空格。 */
export function transportLabel(v: string | null | undefined): string {
  if (!v) return "—";
  return TRANSPORT_META[v as Transport]?.label ?? `未知通路 ${v}`;
}
