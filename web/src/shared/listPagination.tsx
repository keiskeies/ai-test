// D47-b · 列表页码分页器（「两制并存」里页码分页那一半的共享件）。
//
// 只做 MeterSphere 式页码列表需要的那点事：「共 N 条」+ 页码跳转 + 档位选择，全受控。
// 下面每一段注释都对应一具被防住的具体谎：
// ① 没有总数（游标式接口）就整块不渲染——防「共 0 条」假象（§13 纪律 1 假门禁令）；
// ② 档位 5/10/20/50 是 MS 实测的候选（MS 默认 10）；后端 schema 的 size 上限是 200
//    （schemas.py `Field(ge=1, le=200)`），档位表里出现 500 就是假选项：选了它请求被后端
//    钳成 200，页数跟着变，没人说得清生效没生效；
// ③ 换档位必须回第 1 页——防「放大档位后落在无关切片」被读成数据丢了；
// ④ 全受控、零 localStorage——D47-a 列设置的教训（ListToolbar.tsx）：一个设置的状态活在
//    两处早晚分叉；持久化是页面的事（URL / 偏好），组件碰了就是第二份真相。
import { Pagination } from "antd";
import { useState } from "react";

/** 档位表（D1790，2026-12-27 实测 MS 列表页脚：默认 10、候选「5条/页,10条/页,20条/页,50条/页」，
 *  服务端 `pageSize` 收 `@Min(5) @Max(500)`）。这里取 5/10/20/50 的理由：
 *  ① 上界 50 在本地各列表接口的 size 上限 `Field(ge=1, le=200)`（schemas.py）之内，
 *  顺序不能反（放个 500 进去就是假选项：选了被后端钳成 200，页数跟着变，没人说得清到底生效没生效）；
 *  ② 默认档位钉 10，与 MS 22px 行高下的首屏行数一致——原先默认 20 是 D47-b 的本地选择，
 *  本轮按业主「对齐 MS」的口径改为 10（页面自己 `useState(10)`，本组件不持有默认值）。
 *  页面带进一个不在表里的当前档位（如历史上的 30）时不必在这里补：rc-pagination 会把
 *  当前 pageSize 自动并进下拉项再数值排序（Options.js 的 getPageSizeOptions），档位选择器
 *  永远显示得下真值；这一条是借用来的行为，测试里钉着，它哪天变了测试会红。 */
export const PAGE_SIZE_PRESETS: number[] = [5, 10, 20, 50];

export interface ListPagerProps {
  /** 1-based，由页面控制（URL 参数 / state），组件不自己记。 */
  current: number;
  pageSize: number;
  /** null/undefined = 这个接口是游标式的，压根不报总数。 */
  total: number | null | undefined;
  onPage: (current: number) => void;
  onPageSize: (size: number) => void;
}

export function ListPager(props: ListPagerProps) {
  const { current, pageSize, total, onPage, onPageSize } = props;
  // D1831：MS 实测（2026-12-28 1440 视口 ui/element、ui/automation、ui/report 三页页脚）
  // 页码条统一是「共 N 条 | 10条/页 | 页码 | 前往 [ 1 ] 页」，且**只有 1 页时也显示**跳页框
  // （ui/automation 共 5 条 / ui/report 共 6 条均如此）。antd 自带的 showQuickJumper 在
  // rc-pagination 里被 `total > pageSize` 挡掉（1 页不画），默认文案又是「跳至」而非 MS 的
  // 「前往」——两条都与实测不符，所以跳页框自己画，复用同一份受控 onPage，不在组件里记页码。
  const [jump, setJump] = useState("");

  // ① 假按钮禁令（§13 纪律 1）：没有总数就画分页器，AntD 会把缺省 total 当 0——
  //    每个游标式页面都将挂一条假「共 0 条」和一排假页码，用户读到的是「这页没数据」，
  //    而事实是「这页不按总数说话」，后者界面上没有任何地方说得出来。
  //    必须是 `== null`（null 与 undefined 都算「没有总数」），且**不能写成 !total**：
  //    total=0 是真·查无数据，该把「共 0 条」大方说出来、和 null 分支区分得开
  //    （测试文件拿 total=0 钉这一条，防整个文件假绿）。
  if (total == null) return null;
  // 总页数按同一把尺子算：ceil(total/pageSize)，至少 1 页（total=0 时 MS 仍画「1」与「前往」）。
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const goJump = (): void => {
    // 空串/非数字不发请求（与只接受 1..pageCount 的钳位一起：越界输入落回最近合法页）。
    const n = Number(jump.trim());
    if (!Number.isFinite(n) || jump.trim() === "") return;
    const target = Math.min(pageCount, Math.max(1, Math.trunc(n)));
    setJump("");
    // 同一页不重复 reported：翻到当前页没有新数据，重复发会让「恰好一条请求」的绊线变红。
    if (target !== current) onPage(target);
  };

  return (
    // D1831：roo 节点改 inline-flex 单行——跳页框接在页码条右侧（MS 实测同排，页脚高 32/36），
    // 不设 flex 时内联 span 会在窄列下折到第二行（1440 量到页脚 32→60）。
    <div data-testid="list-pager" style={{ display: "inline-flex", alignItems: "center", flexWrap: "nowrap" }}>
      <Pagination
        current={current}
        pageSize={pageSize}
        total={total}
        // 显式打开。默认值不是 true：rc-pagination 只在 total>50 时才显示档位选择器
        // （totalBoundaryShowSizeChanger=50）。档位是功能不是数据——筛出 30 条时它不该消失、
        // 变回 60 条又冒出来，功能随筛选结果忽隐忽现会被读成界面坏了。
        showSizeChanger
        pageSizeOptions={PAGE_SIZE_PRESETS}
        // 就渲染「共 N 条」五个字符外加一个数：不渲染「第 1-20 条」那种区间，那是控件自己
        // 按页做的算术（第 5 条约定），页面口径一变这份算术就漂，而它从不报错、只说谎。
        showTotal={(t) => `共 ${t} 条`}
        onChange={(page, size) => {
          // AntD 把「翻页」和「换档位」挤在同一个 onChange 里：size 和当前 pageSize 不一致
          // 的那次就是换档位（选同一个值 Select 根本不触发 onChange，不会误判）。
          if (size !== pageSize) {
            // ③ 换档位必须回第 1 页：20 条/页停在第 7 页，换成 100 条/页还停在第 7 页，
            //    落的是完全无关的切片、甚至越过末尾——总数明明真实，表格却是空的，
            //    读起来就是「改个档位把我的数据改丢了」。
            //    AntD 自己会钳一个页码换档位那次也带过来（上面那例钳成第 3 页），**不转发它**：
            //    「第几页才算数」是页面的业务，不是控件的算术。测试用 current=7 钉死这一点。
            onPageSize(size);
            onPage(1);
            return;
          }
          // ④ 只回报、不记状态：页面不改 props，屏幕就不动——受控性的可测之处全在这行。
          onPage(page);
        }}
      />
      {/* D1831：MS 跳页框实测 100×28px、13px 字、位于页码条最右（ui/automation 页脚 x≈1303）；
          「前往 [input] 页」连写，input min=1 max=页数，回车或失焦提交（MS el-input 的 Enter 行为）。 */}
      <span data-testid="list-pager-jump" style={{ display: "inline-flex", alignItems: "center",
        gap: 4, fontSize: 14, color: "var(--tp-text-2)", marginLeft: 8 }}>
        前往
        <input aria-label="前往页" data-testid="list-pager-jump-input" type="number"
          min={1} max={pageCount} value={jump}
          onChange={(e) => setJump(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") goJump(); }}
          onBlur={goJump}
          style={{ width: 100, height: 28, fontSize: 13, textAlign: "center",
            border: "1px solid var(--tp-border)", borderRadius: 4, color: "var(--tp-text-1)",
            background: "var(--tp-bg-container)", padding: "0 8px" }} />
        页
      </span>
    </div>
  );
}
