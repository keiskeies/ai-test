// 「添加到公共用例库」选库框（F-2）。列表页新建抽屉与用例详情页共用这一份：
// 两处选的是同一个动作，写成两份就会有一份忘记说「库内存的是快照」这句话。
//
// 为什么不预先判「这条用例是不是已经在库里」，而是等后端回 409 再说：
// 判「已在库」要按 source_case_id 过滤库内条目，而 GET /public-libraries/{id}/items
// （backend/app/modules/publiccase/services.py:284-299）根本没有 source_case_id 这个过滤参数，
// 只能按页把条目拉回前端自己数。item_count 大的库得翻好几页才敢下「不在库里」的结论，
// 翻不完就不能说「未在库」——在按钮上画一个我们自己都不确定的结论（「已在公共库」并禁用），
// 比让人点一下才知道更糟。后端那条重复项护栏落地后回 409 conflict，本节流照它写。
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button, Radio, Typography, message } from "antd";
import ModalShell from "../../ui/ModalShell";
import EmptyState from "../../ui/EmptyState";
import { LoadingBlock } from "../../ui/StateView";
import { ApiErr } from "../../api/client";
import { publicCaseApi, type LibraryRow } from "../../api/publiccase";

// 候选一次取全量。200 不是拍的：本仓「下拉取全量」的既有口径就是 size: 200
// （src/api/publiccase.ts:94 的 projectCases 用 200 取当前项目的功能用例候选）。
// 两处同值才看得出「哪天要真分页」是一件事，而不是两个各写各的数。
const LIBRARY_PAGE_SIZE = 200;

/** 后端错误信封里的 code（不是 HTTP 状态码）：409 的 code 是 conflict、403 的是 forbidden。
 *  判 code 而不写成 `status === 403 || code === "forbidden"`：同一个错误只留一个真相，
 *  两个条件取或等于把「后端换了 code」这种漂移悄悄吞下来。 */
function isConflict(e: unknown): boolean {
  return e instanceof ApiErr && e.code === "conflict";
}

function isForbidden(e: unknown): boolean {
  return e instanceof ApiErr && e.code === "forbidden";
}

export interface PublicLibraryPickerProps {
  open: boolean;
  projectId: string;
  caseId: string;
  /** D554：批量加入。给了就走 batchAddItems（全有或全无）；缺省走单条 addItem。
   *  caseId/caseName 在批量态只进提示文案（「这批 N 条」）。 */
  caseIds?: string[];
  /** 只进提示文案，不进请求体；缺省时文案退化成不带名称的那句。 */
  caseName?: string;
  onClose: () => void;
  onAdded?: (library: LibraryRow) => void;
}

export default function PublicLibraryPicker({
  open, projectId, caseId, caseIds, caseName, onClose, onAdded,
}: PublicLibraryPickerProps) {
  const nav = useNavigate();
  const [loading, setLoading] = useState(false);
  const [libs, setLibs] = useState<LibraryRow[]>([]);
  // 只存「这次没取回来」这件事，不存原话：底层那条 fetch 已经自己 toast 过服务端原话
  // （api/client.ts:108），这里再搬一份就是同一句在屏幕上念两遍。
  const [loadFailed, setLoadFailed] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [addErr, setAddErr] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const r = await publicCaseApi.listLibraries({
        project_id: projectId, current: 1, size: LIBRARY_PAGE_SIZE,
      });
      setLibs(r.items);
    } catch {
      setLibs([]);
      setLoadFailed(true);
    } finally { setLoading(false); }
  }, [projectId]);

  // 每次打开重新取一遍：公共库是别人随时会建、会移交的东西，缓存一份候选等于让人对着
  // 一个已经不归他写的库点确认。
  useEffect(() => {
    if (!open) return;
    setPicked(null);
    setAddErr(null);
    void load();
  }, [open, load]);

  // 只画 can_write 的库。后端除了 publiccase:item:add 还要 _assert_owner
  // （backend/app/modules/publiccase/services.py:72-76）：visibility=public 的库对别的项目
  // 只是**可读**，跨项目写一律 403。把「看得见但必然 403」的库摆成能点的候选是假门，
  // 所以整条从列表里拿掉，只留一句「另有 K 个加不进去」的存在性提示——存在性是真话，
  // 而把名字画出来等于邀请一次必然失败的点击。
  const writable = libs.filter((l) => l.can_write);
  const blockedCount = libs.length - writable.length;
  const blockedHint = blockedCount > 0
    ? `另有 ${blockedCount} 个库你不是所属项目成员，加不进去`
    : "";
  const pickedLib = writable.find((l) => l.id === picked) ?? null;

  async function confirmAdd(): Promise<void> {
    if (!pickedLib) return;
    setBusy(true);
    setAddErr(null);
    try {
      // D554：批量态走 batchAddItems（全有或全无），单条态保持原 addItem。
      const many = (caseIds?.length ?? 0) > 1;
      if (many) {
        await publicCaseApi.batchAddItems(pickedLib.id, {
          project_id: projectId, library_id: pickedLib.id, case_ids: caseIds ?? [],
        });
      } else {
        await publicCaseApi.addItem(pickedLib.id, {
          project_id: projectId, library_id: pickedLib.id, case_id: caseId,
        });
      }
      // 必须说「快照」：库里存的是当时的内容拷贝（services.py:302-331 逐字段复制行），
      // 之后改用例不会同步过去。让人以为加了个引用，是这条动作最贵的一种误解。
      const n = many ? (caseIds?.length ?? 0) : 1;
      message.success(`已加入 ${n} 条到「${pickedLib.name}」，库内存的是当时的内容快照，之后改用例不会同步过去`);
      onAdded?.(pickedLib);
      onClose();
    } catch (e) {
      if (isConflict(e)) setAddErr(many ? "这批里有用例已经在这个库里了" : "这条用例已经在这个库里了");
      else if (isForbidden(e)) {
        // 不是死代码，只有一种到达方式：候选列表拿回来之后、按下确认之前，这个库被移交给了
        // 别的项目。can_write 是「取列表那一刻」的结论，确认那一刻的真相在后端手里。
        setAddErr("这个库现在写不进去了——它在候选取回之后改归别的项目，重新取一次候选看看");
      } else if (e instanceof ApiErr) setAddErr(e.message);
    } finally { setBusy(false); }
  }

  const many = (caseIds?.length ?? 0) > 1;
  const nameHint = many ? `这批 ${caseIds?.length ?? 0} 条用例` : (caseName ? `「${caseName}」` : "这条用例");

  return (
    <ModalShell open={open} size="md" title="添加到公共用例库"
      data-testid="plp-modal"
      onCancel={onClose}
      footer={<>
        <Button data-testid="plp-cancel" onClick={onClose}>取消</Button>
        <Button type="primary" data-testid="plp-ok" loading={busy} disabled={picked === null}
          onClick={() => void confirmAdd()}>
          确认加入
        </Button>
      </>}>
      {loading ? (
        <LoadingBlock label="公共用例库候选加载中" rows={3} />
      ) : loadFailed ? (
        // 三态之一：没取到。话术先否定「没有」，再给重试——「加载失败」与「没权限」
        // 与「真没有」是三句不同的话（CLAUDE.md 口径纪律）。
        <EmptyState variant="error" testId="plp-load-error"
          title="公共用例库列表没取到"
          desc={`不代表库里没有能加的库，是这一次没取回来。${nameHint}还没加入任何库。`}
          primary={<Button data-testid="plp-retry" onClick={() => void load()}>重试</Button>} />
      ) : writable.length === 0 ? (
        // 三态之二：取到了，但一个能写的都没有（含 total === 0）。这句要说清去哪儿建库。
        <EmptyState variant="first" testId="plp-empty"
          title="没有你能加入的公共用例库"
          desc={`公共用例库存的是按项目共享的用例快照，需要先在「公共用例库」建库，再由库所属项目的成员把用例加进去。${blockedHint}`}
          primary={<Button type="primary" data-testid="plp-goto-libraries"
            onClick={() => { onClose(); nav("/public-cases"); }}>去公共用例库</Button>} />
      ) : (
        <div data-testid="plp-list">
          <Typography.Paragraph type="secondary" className="tp-text-sm">
            {nameHint}会以<strong>当时的内容快照</strong>加入所选库：之后修改这条用例，库里的内容不会跟着变。
          </Typography.Paragraph>
          <Radio.Group data-testid="plp-radio-group" style={{ width: "100%" }}
            value={picked ?? undefined}
            onChange={(e) => setPicked(String(e.target.value))}>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {writable.map((l) => (
                // data-testid 挂在 label 而不是 input：测试断言的是「这一行的名字画出来了」，
                // 那是 label 的内容，input 上只有 value。
                <label key={l.id} data-testid={`plp-lib-${l.id}`}
                  style={{ display: "flex", alignItems: "baseline", gap: 4 }}>
                  <Radio value={l.id} />
                  <span>{l.name}</span>
                  <Typography.Text type="secondary" className="tp-text-sm">
                    {`已收 ${l.item_count} 条快照`}
                  </Typography.Text>
                </label>
              ))}
            </div>
          </Radio.Group>
          {blockedCount > 0 && (
            <div data-testid="plp-blocked-hint" style={{ marginTop: 10 }}>
              <Typography.Text type="secondary" className="tp-text-sm">{blockedHint}</Typography.Text>
            </div>
          )}
        </div>
      )}
      {addErr && (
        <Typography.Paragraph type="danger" data-testid="plp-error" style={{ marginTop: 12 }}>
          {addErr}
        </Typography.Paragraph>
      )}
    </ModalShell>
  );
}
