// D141 哨兵：subject_name 的「（…已删除）」假兜底不许回流。
//
// 病因（台账 D141，第四十五轮结案）：`run_record.subject_name` 是 **NOT NULL 快照列**
// （backend/app/modules/execution/models.py:22，注释逐字「对象删除后仍可读」，迁移 0009
// 起从未放宽；报告级两个 Out 也钉成 str（`class ReportListItemOut` = report_services.py:52、
// `class ReportGetOut` = :84，各自点名，不靠「A/B 对 52/84」的位置默契 —— 那种写法一漂就串位）。可 RunOut 曾把它声明成 `str | None`，前端因此必须兜——而兜出的那句在语义上是
// 假的：**名字为空从来不代表对象被删**（对象删了名字恰恰还在，这就是快照列的全部意义）。
// reportDetail 那处更硬：契约是 str，类型上就进不了那个分支，是纯粹的死码。
//
// 裁的是契约侧（收紧成 str + 删兜底），不是把句子改得更准——因为那一格根本不可达，
// 任何句子都是对不存在状态的描述。可达的「查不到」另有其人：run 详情整体取不到时
// adbDevices 的 runFailed / runs 的抽屉不开，那些分支各自有测试。
//
// 本哨兵只扫**非测试源码**（*.ts / *.tsx，排除 *.test.*）：
// - 测试允许出现这两句——反向断言（.not.toContain）与本页自己的用例都要引用旧句作证词；
// - 源码注释也不豁免：注释里写「旧兜底（场景已删除）」会让 grep 分不清「还在用」与
//   「在讲历史」，所以本轮把四处说明性注释统一改成「…已删除」，把字面量留给断言。
// 尺与 emoji 红线（emoji.redline.test.ts）同族：静态扫源码文本，不碰网络不碰 DOM。
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import type { RunRow } from "./api/api";

/** 编译期钉（D3 那条轴）：RunRow["subject_name"] 必须是 string。
 *  删掉兜底后「前端接口回退成可空」在运行时**测不出来**（没有任何行为分支还依赖它），
 *  tsc 对 render 形参又是双变的——只有类型层这一钉会让它红在门禁 ④。
 *  放宽成 string | null ⇒ 这里 false 不能赋给 true ⇒ tsc 直接红。 */
const _subjectNameMustBeString: RunRow["subject_name"] extends string ? true : false = true;
void _subjectNameMustBeString;

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

const FORBIDDEN = ["（对象已删除）", "（场景已删除）"] as const;

/** 豁免表：**逐条**豁免「这个文件里的这句原话」，不是整文件放行。
 *
 * 加一条的门槛（别绕过去）：必须能指出那一格的字段在后端确实是 `str | None`，
 * 而且 null 真的等于「那个对象没了」。本哨兵当年裁掉的那句之所以是假话，是因为
 * `run_record.subject_name` 是 NOT NULL 快照列（execution/models.py:22 注释逐字
 * 「对象删除后仍可读」）—— null 根本不可达，那句是在给死码编一句解说。
 * **快照列上的 null 是死码，回填列上的 null 是事实**，两者不是一回事。
 *
 * 为什么宁可开豁免也不改文案：把这句换成「关联对象已不存在」之类的同义句，
 * grep 就再也扫不到这一族句子了 —— 而本哨兵的全部价值就是「这句还能被搜到」。
 * 同义句换得了一次，换不掉下一次有人把同一句假话写回快照列那一侧。 */
const EXEMPT: Array<{ file: string; phrase: (typeof FORBIDDEN)[number]; why: string }> = [
  {
    file: "src/ui/AutomationLinks.tsx",
    phrase: "（对象已删除）",
    why: "subject_name 是 functional/services.py `functional_case_automation_link_list` 里"
      + " `subject_name=names.get((r.subject_type, r.subject_id))` 现查对象表回填（行号不抄 —— "
      + "本仓记过「并行车道追加代码 ⇒ 行号是流沙」，认函数名 + 那句代码，别认数字），"
      + "契约在 functional/schemas.py 的 `subject_name: str | None = None`。"
      + "查不到就是被关联的接口/场景/UI/ADB 用例真删了 —— 这一格说的是可达状态，与快照列无关。"
      + "关联表只按 **case_id** 随用例彻底删除时清（同文件 `sa_delete(FunctionalCaseAutomationLink)`"
      + " 那一处，且只此一处），**从不按 subject_id 清** ⇒ 被关联对象删了行还在。",
  },
];

/** 递归收 src/ 下的非测试源文件。 */
function sources(dir: string): string[] {
  const out: string[] = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) { out.push(...sources(p)); continue; }
    if (!/\.(ts|tsx)$/.test(ent.name) || /\.test\.(ts|tsx)$/.test(ent.name)) continue;
    out.push(p);
  }
  return out;
}

describe("D141 哨兵：「（对象已删除）」/「（场景已删除）」不许出现在非测试源码", () => {
  it("src 下所有 .ts/.tsx（测试除外）零命中", () => {
    const hits: string[] = [];
    const usedExempt = new Set<string>();
    for (const f of sources(SRC)) {
      const rel = relative(SRC, f).replace(/\\/g, "/");
      const lines = readFileSync(f, "utf-8").split(/\r?\n/);
      lines.forEach((line, i) => {
        for (const phrase of FORBIDDEN) {
          if (!line.includes(phrase)) continue;
          const ex = EXEMPT.find((e) => e.file === rel && e.phrase === phrase);
          if (ex) { usedExempt.add(ex.file + "|" + ex.phrase); continue; }
          hits.push(`${rel}:${i + 1}: ${line.trim()}`);
        }
      });
    }
    // 命中即说明有人重新给不可达的分支续命：先回去读 execution/models.py:22 那句注释，
    // 再判「这真的是可达的查不到」还是「又一次把快照列当可空列」。
    expect(hits).toEqual([]);
    // 豁免不许变成僵尸条目：文件后来删了这句、或整文件没了，豁免就得跟着删掉，
    // 否则它会在「有人把这句假话写回快照列那一侧」之前先把它洗白。
    const stale = EXEMPT.filter((e) => !usedExempt.has(e.file + "|" + e.phrase))
      .map((e) => `${e.file} · ${e.phrase}`);
    expect(stale, "豁免表里有已经不再命中的条目，删掉它").toEqual([]);
  });

  it("快照列的语义反证钉死：后端 RunOut.subject_name 是必填 str", async () => {
    // 哨兵的另一半：句子删了，契约也得真是 str——否则前端删兜底只是把崩溃点挪进渲染。
    // 读后端源码而不是跑服务：便宜、确定性，且 test_execution_core.py 那族已在行为侧跑过。
    const be = join(SRC, "..", "backend", "app", "modules", "execution", "services.py");
    // \r 归一：仓里后端源文件是 CRLF（core.autocrlf），断言行尾字节是给自己埋雷
    const src = readFileSync(be, "utf-8").replace(/\r/g, "");
    const runOut = src.slice(src.indexOf("class RunOut(BaseModel):"));
    const body = runOut.slice(0, runOut.indexOf("\nclass "));
    expect(body).toMatch(/^ {4}subject_name: str$/m);
    expect(body).not.toMatch(/subject_name: str \| None/);
  });
});
