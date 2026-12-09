// 路由触达分母尺：app.tsx 里注册的每条页面路由，e2e 是否真到过。
// 来历：§L39 报过「34/68 未触达」但脚本没落盘，导致那组数字无法复算；§L40 重新校准。
// 用法：node web/scripts/audit-route-touch.mjs（AUDIT_EVIDENCE=1 逐路由打印命中形状）。
//
// 分母口径（自证：去注释后的 path 字面量数 + index 数 == element 数，不成立就死）：
// 壳路由（path 为 "/"）与 catch-all `*` 不算页面路由；**参数路由不折叠**（plans 与
// plans/:id 是两条不同的可达 URL）。
//
// "触达" = e2e 目录任一 spec 源码里出现下列形状之一（prefix = 完整 path，参数路由截到
// 冒号前的静态段；"边界" = 下一个字符不能是字母数字或连字符，否则 /#/api 会把
// /#/api-home 也算成 api 的触达——2026-12-09 校准实测到的子串虚高）：
//   ①导航字面量 `"/#/<prefix>` 或 `#/<prefix>`（nav.spec 有省前导 / 的 goto("#/settings/mcp")）
//     ——静态路由要求 prefix 后是边界；参数路由要求紧跟 `/`（`#/plans` 是列表页，不算详情）。
//   ②URL 断言里的转义形状 `#\/<prefix>`——nav.spec 点侧边栏后 toHaveURL(/#\/defects/) 认落点；
//   ③`toContain("/<prefix>/`——planChain 用 page.url()).toContain("/plan-reports/"+id) 认跳对页；
//   ④导航实参 `("/<prefix>`——page.goto("/login")。锚在左括号上：裸 `"/x"` 子串把
//     API 端点拼接串（…+ sid + "/messages"）算成了 messages 页触达（实测虚高，方向同 §L39）。
//   ⑤转义正则段 `\/<prefix>\/`（仅参数路由）——toMatch(/\/reviews\//) 这类；
//   ⑥引号包住的页面根 testid `"page-<prefix 的 / 换 - >"`（仅静态路由）——popup reaching：
//     scene-preview 是 window.open 出来的独立页面，spec 里从不出现它的 URL 文本，只断言
//     page-scene-preview。动态路由不享受⑥：页组件 testid（page-plan-detail）与前缀父页
//     （page-projects）不是一回事，用父前缀会把列表页误算成 detail 触达（实测虚高）。
// 已知盲区（误差方向都写死）：只在运行时拼出来、源码里从不完整出现的 URL 文本会漏判
// （漏判 ⇒ 偏保守，把到过的页说成没到过，不会虚增覆盖率）。2026-12-09 三轮返工的教训：
// 裸 "/defects" 子串把 helpers BASE 的 "/api/v1" 数成触达 api（虚高，危险方向）；只认
// "/#/" 又把②③④⑤四种真形状说成没到过（虚低）；带子串的版本让 api 靠 api-home 的
// 导航串蹭分。API 路径不是浏览器导航，页面前缀不能替子路由作证——三种错都不可接受。
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
// 去掉整行注释再数：§L39 的差 1 就是 app.tsx:99 注释里的 {path:"*"} 被正则捞进分母。
const app = readFileSync(path.join(root, "web/src/app.tsx"), "utf8")
  .split("\n").filter((l) => !/^\s*(\/\/|\*)/.test(l)).join("\n");
const raw = [...app.matchAll(/path:\s*"([^"]*)"/g)].map((m) => m[1]).filter((p) => p !== "");
const selfProof = {
  pathLiterals: raw.length,
  indexRoutes: (app.match(/index:\s*true/g) ?? []).length,
  elements: (app.match(/element:/g) ?? []).length,
};
if (selfProof.pathLiterals + selfProof.indexRoutes !== selfProof.elements) {
  throw new Error(`分母自证不成立：path ${selfProof.pathLiterals} + index `
    + `${selfProof.indexRoutes} != element ${selfProof.elements}（数漏了或数重了）`);
}
const pageRoutes = [...new Set(raw.filter((p) => p !== "*" && p !== "/").map((p) => p.replace(/^\//, "")))];

const e2eDir = path.join(root, "web/e2e");
const specs = readdirSync(e2eDir).filter((f) => f.endsWith(".spec.mjs"));
const blob = specs.map((f) => readFileSync(path.join(e2eDir, f), "utf8")).join("\n");

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// 边界：下一个字符不能是词字符或连字符（api ≠ api-home），但允许引号、/、\、空白。
const B = String.raw`(?![\w-])`;

const touched = [];
const untouched = [];
const evidence = {};
for (const r of pageRoutes) {
  const prefix = r.includes(":") ? r.slice(0, r.indexOf(":")).replace(/\/$/, "") : r;
  const dynamic = r.includes(":");
  const p = esc(prefix);
  const shapes = [
    { name: "nav", re: new RegExp(`["'\`]/?#/${p}${dynamic ? "/" : B}`) },
    { name: "url-assert", re: new RegExp(`#\\\\/${p}${dynamic ? "" : B}`) },
    { name: "toContain", re: new RegExp(`toContain\\("/${p}/`) },
    { name: "goto-arg", re: new RegExp(`\\("/${p}${dynamic ? "" : B}`) },
    ...(dynamic ? [{ name: "re-seg", re: new RegExp(`\\\\/${p}\\\\/`) }] : []),
    ...(dynamic ? [] : [{ name: "page-testid", re: new RegExp(`"page-${p.replaceAll("/", "-")}"`) }]),
  ];
  const hit = shapes.filter((s) => s.re.test(blob)).map((s) => s.name);
  if (hit.length) {
    touched.push(r);
    evidence[r] = hit;
  } else {
    untouched.push(r);
  }
}
console.log(JSON.stringify({
  selfProof, routeCount: pageRoutes.length,
  touched: touched.length, untouched: untouched.length,
  untouchedList: untouched.sort(),
}, null, 1));
if (process.env.AUDIT_EVIDENCE) {
  for (const [r, hits] of Object.entries(evidence)) console.log(`  ${r}  <=  ${hits.join(" | ")}`);
}
