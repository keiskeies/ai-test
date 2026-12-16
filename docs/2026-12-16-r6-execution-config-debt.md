# R-6 执行配置层 —— 遗留待办 27 条（deferred Minor 原文 + 收尾时现测的状态）

**为什么单独存这一份**：这些待办原先只活在 `.superpowers/sdd/<plan>/` 那个目录里，
而它被 `.gitignore` 忽略、收尾时整目录删掉。台账里有条待办（下面 `[台账:1383]`）
说的正是这个病本身 —— 「待办住在被忽略的目录里 ⇒ 仓库里找不到这个待办」。
这份文件把它搬进版本库。

- **来源**：`.superpowers/sdd/2026-12-16-r6-execution-config-plan/progress.md`
  里所有带 `Task N: minor (deferred):` 标记的条目行，按台账行号**原文抄出**（脚本抄的，不是我重打的）。
- **条数对账（2026-12-16 收尾时现测）**：ledger 中含该标记的行 **28**，其中 `:1107` 是
  「订正一条读法」的元叙述（谈论那批条目何时写的），不是条目 ⇒ **27 条**。
  分布 **Task 5 = 18、Task 6 = 6、Task 7 = 3**（与终审 triage 清单 v2 §一 的自述一致）。
  裸关键词 `minor (deferred)` 数是 32 行，多出的 4 行同样是谈论抽取器的元叙述。
- **编号不通用**：这里每条前面的 `M-1`…`M-12`、`N-2`… 是 **Task 5 自己复审里的编号**，
  与终审整枝复审的 `M-3` / `M-5` / `I-2` 是**两套不同的号**，同名不同事。别互相引用。
- **状态口径**（只标收尾这一回合**我自己现测**过的）：
  `已清` = 量到已好的证据；`未清` = 量到毛病还在；`未复核` = 没量过（**既不是说已好，也不是说还开着**）；
  `维持不做` / `随工作区消失` = 不该再办。
- **同一件事的裁定与代价在** `2026-12-16-r6-execution-config-rulings.md`（46 条）；
  本文件只列待办，不重复裁定。



## Task 5（18 条）

### [台账:775] 已清

`Task 5: minor (deferred): M-1 textOf 用 getAllByTestId 吞掉重复 testid（test.tsx:99-100）`

> **收尾现测**：现测 `runConfigModal.test.tsx:127` 的 `textOf` 用 `getByTestId`，其上方注释正是以本条为理由写的。

### [台账:776] 已清

`Task 5: minor (deferred): M-2 腿④ 没钉 variant="error" 本身（改成就 error 也绿；文件头 :9 自称钉的是 variant）`

> **收尾现测**：现测腿④（`test:205-216`）除文案外还探针 `.tp-empty-icon` 的 error 落点，钉的是 `variant` 本身。

### [台账:777] 疑似已清（只抽查一处）

`Task 5: minor (deferred): M-3 两处注释把别的门的规则算到自己头上（:196 引 A′ 引错门；:189-194 机制写反）`

> **收尾现测**：现测 `runConfigModal.tsx:193-199` 已重写为 PATCH 门的条件说明，未见「A′」那处错引；但本条说的是**两处**注释，另一处未复核。

### [台账:778] 未复核

`Task 5: minor (deferred): M-4 腿 ③b 正负两条整子句冗余（:149/:150）`

> **收尾现测**：现测 `test:179` 与 `:195` 各含一条 `toContain("还没有可用资源池")`（分属 ③ 与 ③b），是否仍是「整子句冗余」我没判。

### [台账:779] 已清

`Task 5: minor (deferred): M-5 测试头写「十条腿」实有 11 个 it`

> **收尾现测**：现测测试头不再出现「十条腿」三字。

### [台账:780] 已清

`Task 5: minor (deferred): M-7 串行 tooltip 是 worker/--pool=solo 唯一上屏处且零覆盖；测试头 :29-30 描述了不存在的覆盖`

> **收尾现测**：串行那格的 tooltip 文案已改人话（`--pool=solo` / `worker` 移进注释当依据），并由 ⑧b 那条腿钉住；见终审 M-7 的修法与本轮 `§5.6` 提交。

### [台账:781] 维持「不做」（终审已裁）

`Task 5: minor (deferred): M-9 resource_pool_set?: boolean 匿名内联（同类哨兵都有名字），别并进 PlanPoolField`

> **收尾现测**：终审裁定维持匿名内联、且**换掉了理由**（原来的「未提交面太大」已不成立；新理由是并进 `PlanScheduleSentinels` 会让类型名字说谎）⇒ 见裁定集第 46 条，别再当漏项去补。

### [台账:782] 已清

`Task 5: minor (deferred): M-10 两枚零引用 testid（plan-run-config-bound / -cancel），由 pnpm audit:debt 记账`

> **收尾现测**：现测两枚 testid 都已被引用：`plan-run-config-bound` 在 `runConfigModal.test.tsx` 3 处，`plan-run-config-cancel` 在 `planDetail.test.tsx` 4 处 + `runConfigModal.test.tsx` 1 处。

### [台账:783] 已清

`Task 5: minor (deferred): M-11 submit() 入口的 !props.open 是死码（destroyOnHidden 下按钮不在 DOM）`

> **收尾现测**：现测 `submit()` 入口只剩 `if (!props.plan) return;`（`:213`），那个死码已删，`:208-212` 留着的是删它的判定过程。

### [台账:784] 未清

`Task 5: minor (deferred): M-12 三处 50×20ms 轮询无依据注释（CLAUDE.md 魔数规矩）`

> **收尾现测**：现测三处轮询（`test:616` / `:631` / `:644`）的 `setTimeout(step, 20)` 与 `n > 50` 上方**仍无依据注释**，违反 CLAUDE.md 的魔数规矩。

### [台账:1370] 未清

N-2 —— `plan-run-config-modal` 这枚锚点没有正向哨兵， 两枚「缺失」断言（`test:304` / `:329`）在它掉出 DOM 时会同时变恒真（今天确实在场，非活缺陷）。

> **收尾现测**：现测 `plan-run-config-modal` 只出现在 `test:323`（数弹窗里的 `.ant-select`）与 `:348`（tooltip 的 `closest`）—— 两条都是「弹窗内某物」的定位，不是「锚点在」的正向哨兵 ⇒ 锚点掉出 DOM 时那两枚「缺失」断言仍会同时恒真。

### [台账:1372] 部分已清

N-3 —— 同段还留 4 个数字靶 + 1 个错路径： `test:156` 引 `shared/linkPicker.tsx:259`（真实 `pages/planDetail/linkPicker.tsx`，行号对、目录错，本轮新引入）、 `:271` 引 `PlatformOpsTab.tsx:277`（I-6 加 import 后漂到 276）、 `:41/:130/:244` 三处把「释义」写成「引文」引 `planReportDetail.tsx:86-91`（口径对，但那句话不在被引的 6 行里）。

> **收尾现测**：现测 `shared/linkPicker` 这个错路径在 `src/pages/planDetail/` 下已零命中；同条剩下的「4 个数字靶」我没逐一复核。

### [台账:1376] 未清

N-4 —— `runConfigModal.tsx:236` `size={12}` 无依据注释 （全仓同形 24 处、无一处带依据 ⇒ 全站惯例，改法应是统一口径而非单点特殊化）。

> **收尾现测**：现测 `runConfigModal.tsx:289` 的 `size={12}` 上下三行内仍无依据注释。

### [台账:1378] 数字已过期，欠账本身未复核

M-5 残留 —— 测试头编号列表只有 19 行（③b 并进第 3 条）， 与 `grep -c "^ it("` = 20 差 1；头部已给可复算 grep，故只算打磨。

> **收尾现测**：现测头部圈号列表 11 行 vs `grep -c '^  it('` = 23 —— 原欠账写的 19/20 都随修复波漂了；「列表该不该等于 it 数」这件事仍未裁。

### [台账:1380] 未复核

(a) R-6-I2b 依赖「clear 不关面板」这个没钉的前提（本轮修复里顺手补一句/补一枚断言）。

> **收尾现测**：本轮没读 `R-6-I2b` 那组断言，故不知「clear 不关面板」这个前提钉上没有。

### [台账:1381] 未清（措辞仍在）

(b) 文件头把 `closest(...) === null` 说成钉住了「门户在 `document.body`」， 实际只钉住「弹窗子树里查不到」这有用的一半 —— 措辞超卖，判定不受影响。

> **收尾现测**：现测文件头 `:54` 仍写「这条由 ⑧b 里的 `closest(...modal) === null` 断言…」，而 `:348` 那句钉的是「弹层不在弹窗子树里」；原条说它被讲成「门户在 `document.body`」—— 头注 :50-56 全文我没逐字读，故只标措辞未改。

### [台账:1383] 由本文件解决

P-1 那条指针住在 `.superpowers/`（已被 `.gitignore:13` 忽略）⇒ 仓库里找不到这个待办； `:60` / `:279` 还把**证据**放在同一目录，比引 `docs/` 在册文档弱一档。同类先例：`api/references.ts:5`、 `ui/assetColumns.tsx:4`。**已结：见下文「P-1 裁定 + 就地修掉（commit c0a8894）」** —— 两处证据指针 已改指 `app/modules/iam/roles.py` 与 runConfigModal.test.tsx 腿 ③/③b，仓库里自足，不再依赖工作区目录。

> **收尾现测**：本条说的是「这条待办住在 `.superpowers/`（`.gitignore:13`）⇒ 仓库里找不到待办」。你此刻在读的这份文件就在版本库里，那个病到此为止。

### [台账:1387] 随工作区消失，无需再办

coverage 表 P-1 行文略悲观（持新建位的人登记一个新池 ⇒ 清单非空 ⇒ 下拉回来 ⇒ 可改绑， 这条出路存在且 `staleBoundNote` 已涵盖）—— 是行文 understatement，不是代码问题。

> **收尾现测**：说的是 `.superpowers/…/task-5-fix-coverage.md` 那张表的行文偏悲观，那张表不在版本库里、也不该在；本条不再有待办对象。


## Task 6（6 条）

### [台账:1620] 未复核（疑似已改写）

⑳h 的 `onClose=\{([^}]*)\}` 在 `onClose` 之后还有别的键值时只抠到第一枚 `}` —— 当前键序（onClose 紧邻末位）恰好抠得对，属「换键序就红在门里」的已知脆弱。

> **收尾现测**：现测 `planDetail.test.tsx` 里 grep 不到 `onClose=\{([^}]*)\}` 这个正则写法，可能已被改写；我没确认新写法是否仍有「只抠到第一枚 `}`」的毛病。

### [台账:1622] 未复核

⑳b 依赖 antd Select 下拉时序，对 `loading` 态没显式守门 （若将来弹窗在池清单未回时放行 ok钮，⑳b 会在 `posts()==0` 处红，方向是对的）。

> **收尾现测**：本轮没测 antd Select 的 `loading` 态守门。

### [台账:1624] 未复核

⑳f 第三档把「后端拒」与「前端不自己演失败」合成一条断，粒度略粗 （`mockBackend` 的 `poolPatchStatus` 把 403/503 都做成永不成功所致）。

> **收尾现测**：本轮没测 ⑳f 第三档的断言粒度。

### [台账:1745] 未复核

⑳i 注释「不发新请求」只覆盖 plan GET 一路，没对称钉「无第二次 GET 池清单」 —— 措辞比断言宽；池清单重取是弹窗打开沿的既有设计、且池清单不是撒谎面，故只记账。（M-13）

> **收尾现测**：本轮没测「无第二次 GET 池清单」这条对称断言。

### [台账:1747] 未复核

⑳i 关窗后重开命中**旧 DOM 节点**（rc-motion 不卸载），腿钉的是显示值不是节点数 —— 注释自己声明了这一点；antd 将来真卸载重挂该腿语义不变、仍绿。仅记录。（M-14）

> **收尾现测**：本轮没测关窗后重开的节点数问题（rc-motion 不卸载）。

### [台账:1749] 未清（歧义仍在）

planDetail.test.tsx:1770 ⑳h 注释仍写「POST body 两键」而断言实为三键 （project_id, plan_id + plan.id 实参）—— 修复前的既有措辞，非本轮引入。（M-15）

> **收尾现测**：现测 `planDetail.test.tsx:1747` 的 `it` 名仍写「POST body 两键」、`:1775` 注释仍写「两个键都不许多」，而 `:1778` 的断言是 `plan.id,{project_id:projectId,plan_id:plan.id}` —— 「两键」数的是对象字面量，上线的 body 是 `plan_id` + `project_id` 两键加一枚位参 ⇒ 原条说的歧义确实还在。


## Task 7（3 条）

### [台账:1814] 未复核

审稿文件 `:35` 称「整理前 `POOL_HV` 的 declared-but-never-read 真告警存在」—— 实测整理前 `:83` 就读着 `POOL_HV`，那是 IDE 的 stale 诊断不是真告警；只在审稿文件里，不在代码里，不动。

> **收尾现测**：本轮没去复原「整理前 `POOL_HV` 的 declared-but-never-read 告警」存在与否。

### [台账:1815] 已清

「计划编辑别的字段不会顺手清掉资源池」这件事**前端零断言** —— 实测 `plans.tsx` 的 PATCH body 只带 stage / planned_start / planned_end / actual_start / actual_end / owner 六枚 `*_set`（`:211-217`），从不带 `resource_pool*`；`grep resource_pool web/src/pages/plans.test.tsx web/src/pages/plans.d424.test.tsx` = 0 命中 ⇒ 这条口径今天**只有后端 F2 腿在守**（`tests/test_r6_plan_exec_config.py`）。审稿 M-3 独立指到同一处，它给的判据比我的强：F2 是后端契约腿，**哪天后端放宽成「不带这键 = 不动这格」，F2 会绿着让前端静默退化**，而前端没有第二道门。⇒ 进终审 triage 清单（修法：在 `plans.test.tsx` 断一次 PATCH body 里不含 `resource_pool_set`，一枚断言即可）。

> **收尾现测**：终审 M-5 裁定直接补断言并已落地：现测 `plans.test.tsx` 含 `resource_pool` 7 处。

### [台账:1827] 未复核

`planReportDetail.test.tsx:576` 那行**新增的注释**说「投递时选定的资源池」是「故意塞的变异词」—— 实测这句话**在 HEAD 上已经不成立**：全测试文件 `grep -n 投递` 只命中 `:39`（describe 头，讲后端盖快照的机制，措辞不同）与 `:576` 自己，「投递时选定的资源池」这一短语**没有任何断言或夹具含它**（F-1 把渲染串和锚点一起换掉后，这个变异词就消失了）。⇒ 注释描述的是一个已消失的状态，读起来像「这条断言还在守某个机制词」，恰是本轮想消除的假线索。**裁定：不进本轮修复轮**（一行注释，重开一轮 + 复评的代价与它不成比例；控制器直接改代码又跳过复审），**归 deferred Minor 交终审那一轮修复波**（修法已定：把 `:576` 改指真正的变异词 `not.toContain("事后")` / `not.toContain("未派发")`，`:588`/`:589`，这两枚才是这一腿现在真咬得住的东西）。

> **收尾现测**：现测 `planReportDetail.test.tsx:575-577` 那条注释仍在（写的是两条负向断言），但它是否还「把故意塞的词说成别的」我没读完判定。


---

## 状态汇总

- 未复核：9 条
- 已清：7 条
- 未清：5 条
- 疑似已清：1 条
- 维持「不做」：1 条
- 部分已清：1 条
- 数字已过期，欠账本身未复核：1 条
- 由本文件解决：1 条
- 随工作区消失，无需再办：1 条

合计 27 条。**`未复核` 是这份清单的诚实部分** —— 它意味着下一个人接手时不能假定这些已被看过。
