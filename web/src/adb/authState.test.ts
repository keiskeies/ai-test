// 六档授权态的**跨语言漂移门** + 纯逻辑腿（§8 卡片着色的判据都在这）。
//
// 跑在 node 环境（vitest.config.ts:18 只把 *.test.tsx 丢进 jsdom）——故意用 .ts：
// 本文件要 readFileSync 读后端源码，jsdom 那边也能读，但纯逻辑没有一样依赖排版，
// 留在 node 更便宜，而且和 theme.drift.test.ts 是同一类「读盘比值」的契约。
//
// 为什么值得跨语言比一次：前端词表是手抄的第二份 `AUTH_STATES`（本窗口不跑 gen:api，
// 生成物里没这个枚举）。后端加一档而前端没跟上时，症状不是崩，是**新档永远画成灰色**
// ——一台正在进新状态的设备被显示成「离线」，比编译报错难发现得多，e2e 也不会看色值。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AUTH_DOT_COLOR, AUTH_GUIDE_SOURCES, AUTH_GUIDE_STEPS, AUTH_LABELS, AUTH_STATES, AUTH_TAG_COLOR,
  authActionable, authGuideOpen, authLabel, authRowText, authStateOf,
} from "./authState";

// 层级数别再手数：src/adb →（1）src →（2）web →（3）仓库根，三级 dirname 才落到 backend/。
// 数错一次的后果是 ENOENT 抛错（好的情形），更坏的是有人把它改成 skip——跳过的门等于没有门。
const BACKEND_ADB_STATE = join(
  dirname(fileURLToPath(import.meta.url)), "..", "..", "..",
  "backend", "app", "modules", "execution", "adb_state.py");

/** 从后端源码里抠 AUTH_STATES 的字面量元组，而不是比对「我记得的六个词」。 */
function backendAuthStates(): string[] {
  const src = readFileSync(BACKEND_ADB_STATE, "utf8");
  const m = /AUTH_STATES\s*=\s*\(([^)]*)\)/.exec(src);
  if (!m) throw new Error(`读不到 backend 的 AUTH_STATES 定义（文件挪了？${BACKEND_ADB_STATE}）`);
  const words = [...m[1].matchAll(/"([a-z_]+)"/g)].map((x) => x[1]);
  // 阳性对照：正则没命中时 words 会是空数组，而「两边都空」在下面等值断言里是绿的。
  if (words.length < 6) throw new Error(`从 backend 只抠出 ${words.length} 个 AUTH_STATES 值：${JSON.stringify(words)}`);
  return words;
}

describe("词表与后端同集合（漂移门）", () => {
  it("前端 AUTH_STATES 与 backend adb_state.AUTH_STATES 逐字同集合", () => {
    expect([...AUTH_STATES].sort()).toEqual(backendAuthStates().sort());
  });

  it("每张表都覆盖全部档位：色表 / 标签色 / 引导步骤 / 出处，一个都不许漏档", () => {
    // 漏一档的后果各不同但都静默：色表缺 → background: undefined（点变透明）；
    // 引导缺 → 点开弹窗白屏。Record<AuthState, …> 只挡「编译期漏写」，挡不住运行时
    // 从表外取键，所以四张表都实测键集合。
    const keys = (o: object) => Object.keys(o).sort();
    const want = [...AUTH_STATES].sort();
    expect(keys(AUTH_DOT_COLOR)).toEqual(want);
    expect(keys(AUTH_TAG_COLOR)).toEqual(want);
    expect(keys(AUTH_GUIDE_STEPS)).toEqual(want);
    expect(keys(AUTH_GUIDE_SOURCES)).toEqual(want);
  });

  it("引导正文每档都有至少两条可照做的步骤 + 一句出处，且步骤里没有空串", () => {
    for (const s of AUTH_STATES) {
      expect(AUTH_GUIDE_STEPS[s].length, s).toBeGreaterThanOrEqual(2);
      for (const line of AUTH_GUIDE_STEPS[s]) expect(line.trim().length, `${s}/${line}`).toBeGreaterThan(4);
      expect(AUTH_GUIDE_SOURCES[s].trim().length, s).toBeGreaterThan(4);
    }
  });

  // C-2 新增的第五张表：授权态中文。键集合必须与 AUTH_STATES 相等 —— 后端加一档而这里没跟上时，
  // `Record<AuthState, string>` 只在**编译期**挡（表外取键要有人显式写），运行时从后端帧读到的
  // 新档走 authStateOf 降 unknown，所以这条腿钉的是「前端这张表自己全不全」。
  it("AUTH_LABELS 的键集合 === AUTH_STATES，且每档中文非空、互不相同", () => {
    const keys = Object.keys(AUTH_LABELS).sort();
    expect(keys).toEqual([...AUTH_STATES].sort());
    const seen = new Map<string, string>();
    for (const s of AUTH_STATES) {
      const label = AUTH_LABELS[s];
      expect(label.trim().length, s).toBeGreaterThan(0);
      // 两档共用一个词 = 那一列分不清是哪一档（画对了颜色也说错话）
      expect(seen.has(label), `${s} 与 ${seen.get(label)} 共用「${label}」`).toBe(false);
      seen.set(label, s);
    }
  });
});

// 授权态中文的**口径**腿（C-2）。色早就有表（AUTH_TAG_COLOR），中文此前没有，所以
// adbDiscover 那列一直直出 `unauthorized`。这三条钉的是新词表不许犯的三种错。
describe("authLabel：授权态出中文，未知档不许假装认识", () => {
  it("七档各出一个非空中文；页面传来的原始 auth_state 串走同一条路", () => {
    // authLabel 的入参联合里有 string，AuthState 是它的子集 —— 两路是同一份实现，
    // 这里钉的是「页面直接喂 r.auth_state（string，未归一）也得到同一个词」，
    // 不重复钉两遍同一个调用（AuthState 与 string 之间没有可分的运行时分支）。
    for (const s of AUTH_STATES) expect(authLabel(s), s).toBe(AUTH_LABELS[s]);
    // 表外的词（后端将来加档）→ 走 unknown 那句，而不是空白 / 崩溃 / 假中文
    expect(authLabel("device")).toBe(AUTH_LABELS.unknown);
    expect(authLabel(null)).toBe(AUTH_LABELS.unknown);
    expect(authLabel(undefined)).toBe(AUTH_LABELS.unknown);
    expect(authLabel("  ")).toBe(AUTH_LABELS.unknown);
  });

  // 本文件的纪律是「未知就不解释」（AUTH_GUIDE_SOURCES.unknown:124）。标签一样：
  // unknown 那句必须承认「我们没读到状态词」，而不是挑一个具体态顶上。
  it("unknown 的中文承认未知，且不等于任何一档已知态的说法", () => {
    expect(AUTH_LABELS.unknown).toContain("未知");
    for (const s of AUTH_STATES.filter((x) => x !== "unknown")) {
      expect(AUTH_LABELS.unknown, "unknown 不许冒充 " + s).not.toBe(AUTH_LABELS[s]);
    }
  });

  // 授权维 ≠ 占用维（authState.ts:47-49 那句冻结口径「空闲/占用/离线/占用未知」说的是
  // occupation，adbDevices.tsx:72）。这两维在设备卡片上并排各说各的（:1174-1178），
  // 授权态标签里出现「空闲/占用」就是把「能不能派活」说成「主机认不认这台」。
  // 只钉这四个词里的三个：`离线` 两域确实同字（adb 的 state 列原文就叫 offline），
  // 那一列的列头「授权态」负责消歧，不是从占用词表抄的。
  it("授权态的词不借用占用态的说法（两维各说各的）", () => {
    const OCCUPATION_ONLY = ["空闲", "占用", "占用未知"];
    const values = Object.values(AUTH_LABELS);
    for (const w of OCCUPATION_ONLY) {
      expect(values, "授权态标签里出现了占用维的词「" + w + "」").not.toContain(w);
    }
  });
});

describe("authStateOf：认得的照收，认不出的降 unknown", () => {
  it("七档原样返回", () => {
    for (const s of AUTH_STATES) expect(authStateOf({ auth_state: s })).toBe(s);
  });
  it("表外的词 / 非字符串 / 整帧缺失 → unknown（不抛、不当 ready）", () => {
    expect(authStateOf({ auth_state: "device" })).toBe("unknown"); // 后端存的是归一值，raw 才是 device
    expect(authStateOf({ auth_state: null })).toBe("unknown");
    expect(authStateOf({ auth_state: 7 })).toBe("unknown");
    expect(authStateOf({})).toBe("unknown");
    expect(authStateOf(null)).toBe("unknown");
    expect(authStateOf(undefined)).toBe("unknown");
  });
});

describe("六档着色：只有 ready 是绿的", () => {
  it("五档非 ready 的都不许用主色（绿）", () => {
    const green = AUTH_DOT_COLOR.ready;
    expect(green).toContain("--tp-primary-500");
    for (const s of AUTH_STATES.filter((x) => x !== "ready")) {
      // 判别句：这一档的颜色如果被扫读成「一切正常」，人就会在它身上跳过。
      expect(AUTH_DOT_COLOR[s], s).not.toBe(green);
      expect(AUTH_DOT_COLOR[s], s).not.toContain("--tp-primary");
    }
  });

  it("色值一律 CSS var（深浅两套自动跟随，静态 hex 在深色下会偏暗）", () => {
    for (const s of AUTH_STATES) expect(AUTH_DOT_COLOR[s], s).toMatch(/^var\(--tp-[a-z0-9-]+\)$/);
  });

  it("unauthorized 用红、error 用琥珀：能点一下好的抢注意力，要换路径的标异常", () => {
    expect(AUTH_DOT_COLOR.unauthorized).toContain("--tp-func-error");
    expect(AUTH_DOT_COLOR.error).toContain("--tp-func-warning");
    expect(AUTH_DOT_COLOR.authorizing).toContain("--tp-func-processing");
    expect(AUTH_DOT_COLOR.connecting).toContain("--tp-func-processing");
    expect(AUTH_DOT_COLOR.offline).toContain("--tp-text-4");
  });
});

describe("卡片那句「能照着做的话」：优先后端原话，补不出就留白", () => {
  it("后端给了 auth_hint 就一字不改照用（前端不另抄一份同话）", () => {
    const hint = "设备未授权：点亮屏幕，在「允许 USB 调试」上点允许";
    expect(authRowText({ auth_state: "unauthorized", auth_hint: hint })).toBe(hint);
  });
  it("ready / unknown 后端没有 hint ⇒ 返回 null：不编一句「一切正常」占行", () => {
    expect(authRowText({ auth_state: "ready", auth_hint: null })).toBeNull();
    expect(authRowText({ auth_state: "unknown" })).toBeNull();
  });
  it("error 后端也没 hint ⇒ 补的是不同源的信息（adb 原词），且原词缺失时如实说没拿到", () => {
    const t = authRowText({ auth_state: "error", raw_state: "bootloader" });
    expect(t).toContain("bootloader");
    expect(t).toContain("adb 原词");
    expect(authRowText({ auth_state: "error" })).toContain("没拿到 adb 的原词");
  });
  it("hint 是空白串不算「有原话」（否则会渲染一行空文本）", () => {
    expect(authRowText({ auth_state: "offline", auth_hint: "   " })).toBeNull();
  });
});

describe("主操作与灰卡：谁抢主操作，谁不许灰", () => {
  it("引导入口全页只有 unauthorized 一档（authorizing/connecting 的正确处置是「等」）", () => {
    expect(authGuideOpen({ auth_state: "unauthorized" })).toBe(true);
    for (const s of AUTH_STATES.filter((x) => x !== "unauthorized")) {
      expect(authGuideOpen({ auth_state: s }), s).toBe(false);
    }
  });
  it("transport 还在的三档不许压成灰卡；offline/error/unknown 该灰就灰", () => {
    for (const s of ["unauthorized", "authorizing", "connecting"]) {
      expect(authActionable({ auth_state: s }), s).toBe(true);
    }
    for (const s of ["ready", "offline", "error", "unknown"]) {
      expect(authActionable({ auth_state: s }), s).toBe(false);
    }
  });
});
