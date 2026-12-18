// 消息中心（D329，审计 A1）：我的站内信。顶栏铃铛点进来就是这里。
//
// 与 notifyChannels（渠道管理）/ notifySubscriptions（消息设置）的分工：那两页配「怎么出门」，
// 本页是「落到我这里的」。三页共用同一份事件词表（api/notifySubscription.ts），不各自手抄。
//
// 三条口径写在这里：
// ① **不按项目门控，也不做项目过滤**（me.tsx 同族）：收件箱的归属人是登录人，不是项目成员位。
//    用 ProjectGate 包一层会让「退出了项目但历史上有人评论过我订的缺陷」这类消息直接读不到——
//    那是把通知页变成了权限页，而它唯一的边界是 receiver（后端 inbox_services 口径 ①）。
//    后端留了可选的 project_id 过滤参数，界面先不摆：MS v2.10 的消息面板也没有项目筛选
//    （v3 才加的 /un-read/{projectId}），而在本仓它现在唯一的用户是「全部已读要不要限定项目」——
//    为这一个按钮引入一份项目列表数据源，是为一件还没人提过的事先付钱。
// ② **未读数从 store 走**（shared/inboxStore.ts）：本页每次写操作都拿后端回的真数 setUnread，
//    不本地 -1 猜——否则铃铛与本页会出现两个未读数。
// ③ 文案由 messageText() 现拼，深链由 deepLinkFor() 给。**不因为对象可能已删就禁用链接**：
//    后端刻意不级联清行（DELETED 事件是「你的东西被人删了」的唯一站内记录），
//    点进去由详情页第 404 说「不存在」，比在列表里点不动更诚实。
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Card, Input, Modal, Select, Space, Table, Tabs, Tag, Tooltip, Typography, message } from "antd";
import { BellOutlined, ReloadOutlined } from "../ui/icons";
import PageHead from "../ui/PageHead";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";
import { BatchMenuProvider, rowSelBatch } from "../ui/batchMenu";
import { useRowSelect } from "../ui/useRowSelect";
import { announceBatch, runEach } from "../shared/batchRun";
import { fmtTime } from "../shared/timefmt";
import { ApiErr, get } from "../api/client";
import { deepLinkFor, deepLinkMissReason, messageText, notifyInboxApi, type InboxMessage, type InboxStatus } from "../api/notifyInbox";
import { useInbox } from "../shared/inboxStore";

type Row = InboxMessage;

/** 事件筛选选项（7.3）：词表 = 后端 INBOX_EVENTS（五个可订阅事件 + 只进盒子的 REPLY 与
 *  RUN_FINISHED，backend/models.py:159）。REPLY 必须出现在这里——它不进订阅配置面，但盒子里
 *  真有它的行（缺陷/用例评论的回复，D331），筛选词漏了它就永远筛不出回复通知。
 *  RUN_FINISHED 同一条理由（S-7）：计划执行的那条站内信也是「只进盒子」的，筛不出就等于
 *  这功能上线后没人能从消息中心按它筛（后端 _check_event 认它、这里不摆选项 = 一半落地）。
 *  用中性词而不是 eventLabel(obj, ev)：本筛选只按事件码过滤、不分公司对象，
 *  「新建缺陷」这种按对象给的词在这里对别的对象就是假话；消息正文里的对象化文案
 *  仍由 messageText() 现拼，两处不共享是因为**语义不同**（一列 vs 一把全局尺）。 */
const EVENT_FILTER_OPTIONS = [
  { value: "CREATE", label: "新建" },
  { value: "STATUS_CHANGED", label: "状态变化" },
  { value: "DELETED", label: "删除 / 移入回收站" },
  { value: "COMMENT", label: "新增评论" },
  { value: "ASSIGN", label: "指派 / 分配" },
  { value: "REPLY", label: "回复了你的评论" },
  { value: "RUN_FINISHED", label: "执行完成" },
];

export default function NotifyInboxPage() {
  const nav = useNavigate();
  const setUnread = useInbox((s) => s.setUnread);
  const [tab, setTab] = useState<InboxStatus | "ALL">("UNREAD");
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // D-6（2026-12-12 计划 §13.0）：403 与「没取到」是两句话。收件箱没有项目级权限位可门
  // （后端 inbox_services 是 perm="auth:self" + dynamic_perm，归属人只按 receiver 行过滤），
  // 所以缺位不是本页的常态；403 可达的成因是登录态失效/被停用这类会话级拒绝。
  // 届时画 locked（并诚实说是会话级），不再给「重试」这种点了不变的假把手；
  // 网络/5xx 仍走 err + 重试，两条句子不许互演。
  const [denied, setDenied] = useState(false);
  // 快捷搜索：对象名 / 操作人。打字只动 kwDraft，提交才进 load 依赖（同接口页口径），
  // 否则「登录缺陷」四个字会打出四条请求。
  const [kwDraft, setKwDraft] = useState("");
  const [kw, setKw] = useState("");
  // 事件筛选（7.3）：与 status/project/keyword 一样是服务端参数。计数一致性由后端保证：
  // 列表的 total 与未读数都从 inbox_services._base_conds 同一份谓词起手，未读数本来也
  // 不跟筛选走（口径 ②）——这里的筛选只影响列表自己那一屏。
  const [event, setEvent] = useState<string | undefined>();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      // 列表请求在本页拼 URL 而不是走 notifyInboxApi.list：api/notifyInbox.ts 不归本轮改动
      // （只 import 不改），而它还没有 event 参数。形状逐字对齐它的实现（silent、同名参数、
      // 空值不拼），日后那边补了 event 参数就换回去。
      const sp = new URLSearchParams();
      if (tab !== "ALL") sp.set("status", tab);
      if (event) sp.set("event", event);
      if (kw.trim()) sp.set("keyword", kw.trim());
      sp.set("page", String(page));
      sp.set("size", String(size));
      const r = await get<{ items: InboxMessage[]; total: number; page: number; size: number }>(
        `/notify-inbox?${sp.toString()}`, { silent: true });
      setRows(r.items);
      setTotal(r.total);
      setErr(null);
      setDenied(false);
    } catch (e) {
      // 失败要说出来：列表空了不说，用户以为「没有消息」，而真原因是请求没成。
      if (e instanceof ApiErr && e.status === 403) {
        // 会话级拒绝单独一条道：重试不改结论，句子也不许冒充「加载失败」。
        setDenied(true);
        setErr(null);
      } else {
        setErr(e instanceof ApiErr ? e.message : "消息读取失败");
      }
      setRows([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [tab, event, page, size, kw]);

  useEffect(() => { void load(); }, [load]);
  // 换页签 / 换关键词 / 换事件都回第一页：停在第 3 页再收紧条件，用户得到的是一个空列表。
  useEffect(() => { setPage(1); }, [tab, kw, event]);

  // 空态分叉用的「有没有条件在场」：event 与关键词任一非空都算筛过。两处（variant/title/desc
  // 与把手）必须同源于这一个变量，否则「标题说是筛选、把手却不出来」这类半句话会自己长出来。
  const filterActive = Boolean(event) || Boolean(kw.trim());

  const afterWrite = useCallback((count: number) => {
    setUnread(count);       // 铃铛当场掉数
    void load();            // 本页重拉：已读的行在「未读」页签下本就该消失
  }, [load, setUnread]);

  const onRead = useCallback(async (row: Row) => {
    try {
      const r = await notifyInboxApi.read(row.id);
      afterWrite(r.count);
    } catch (e) {
      message.error(e instanceof ApiErr ? e.message : "标为已读失败");
    }
  }, [afterWrite]);

  const onOpen = useCallback(async (row: Row) => {
    if (row.status === "UNREAD") {
      try {
        const r = await notifyInboxApi.read(row.id);
        setUnread(r.count);
      } catch { /* 打不开深链之外的事不该拦住跳转：未读顶多多留一次 */ }
    }
    const to = deepLinkFor(row);
    if (to) { nav(to); return; }
    // 落空分两种说（D615，lead 裁定 2）：「取到对象但还没有页面」与「压根取不到对象」是
    // 两句实话，不许都甩一句「点不动」让用户猜。reason 由 deepLinkMissReason 给（纯函数，
    // 在 api 层有测试钉着），这里只负责把它翻成用户话。
    const miss = deepLinkMissReason(row);
    if (miss === "no_route") message.info("这类消息还没有对应的详情页面");
    else if (miss === "unknown_type") message.info("这类消息暂不支持跳转");
    else message.info("这条消息没有可跳转的对象");
  }, [nav, setUnread]);

  const onRemove = useCallback(async (row: Row) => {
    try {
      const r = await notifyInboxApi.remove(row.id);
      afterWrite(r.count);
      message.success("已删除这条消息");
    } catch (e) {
      message.error(e instanceof ApiErr ? e.message : "删除失败");
    }
  }, [afterWrite]);

  const onReadAll = useCallback(async () => {
    try {
      const r = await notifyInboxApi.readAll();
      setUnread(r.count);
      void load();
      message.success("全部消息已标为已读");
    } catch (e) {
      message.error(e instanceof ApiErr ? e.message : "全部已读失败");
    }
  }, [load, setUnread]);

  // 勾选列全站统一（ui/useRowSelect.tsx）。本页没有额外的权限位：看得见的行就是能操作的行，
  // 两个批量动作都走真接口，不给假按钮。resetKey 只用筛选状态，不含页码——翻页不该把选择清掉。
  const sel = useRowSelect<Row>({
    rows, getId: (r) => r.id, total, testIdPrefix: "inbox",
    resetKey: tab + "|" + (event ?? "") + "|" + kw,
  });
  const [batchBusy, setBatchBusy] = useState(false);

  // 批量动作：后端只有单行入口，逐条串行并逐条记账（shared/batchRun.ts）。未读数取最后一条
  // 成功的真数、整批只重拉一次列表——逐条调 afterWrite 会把 N 次列表请求叠在同一张表上。
  async function runBatch(targets: Row[], run: (row: Row) => Promise<number>, doneVerb: string): Promise<void> {
    setBatchBusy(true);
    const counts: number[] = [];
    try {
      const res = await runEach(targets, async (r) => { counts.push(await run(r)); },
        (r) => r.id, (r) => messageText(r));
      announceBatch(res, doneVerb);
      sel.clear();
      const last = counts[counts.length - 1];
      if (last === undefined) void load();
      else afterWrite(last);
    } finally { setBatchBusy(false); }
  }

  function batchRead(): void {
    const targets = rows.filter((r) => sel.selected.includes(r.id) && r.status === "UNREAD");
    if (!targets.length) return;
    void runBatch(targets, (r) => notifyInboxApi.read(r.id).then((x) => x.count), "已标为已读");
  }

  function batchRemove(): void {
    const targets = rows.filter((r) => sel.selected.includes(r.id));
    if (!targets.length) return;
    Modal.confirm({
      centered: true,
      title: "删除选中的 " + targets.length + " 条消息？",
      content: "删除后不可恢复；「未读」页签下这些行会正常消失。",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: () => runBatch(targets, (r) => notifyInboxApi.remove(r.id).then((x) => x.count), "已删除"),
    });
  }

  // 批量入口（2026-12-11）：收进行首竖排 ⋮ 的菜单，不再在卡里插一条横条。
  // 只选到已读行时不出「批量标记已读」：点了什么都不会变的按钮就是假按钮。
  const inboxBatchMenu = rowSelBatch(sel.bulk, [
    ...(rows.some((r) => sel.selected.includes(r.id) && r.status === "UNREAD")
      ? [{ key: "read", label: "批量标记已读", testId: "inbox-batch-read", onClick: batchRead }]
      : []),
    { key: "delete", label: "批量删除", danger: true, testId: "inbox-batch-delete", onClick: batchRemove },
  ], "inbox-batch-bar", batchBusy);

  if (denied) {
    // 整页 locked：不再摆表格，也不给重试假把手（apiHome / CaseList 403 同族口径）。
    return (
      <div className="tp-fill-stack" data-testid="inbox-denied">
        <PageHead title="消息中心"
          desc="站内信只发给解得出的人：项目消息设置里订了什么事件，这里就有什么；回复你的评论不看订阅，也会到这里。" />
        <EmptyState variant="locked" testId="inbox-denied-body"
          title="登录状态不被接受，消息中心不可见"
          desc={"收件箱只装发给你的那几封：后端按登录人逐行过滤，不存在「项目权限没给到」这一说；"
            + "被拒多半是会话已失效或账号被停用，重新登录前刷新不会改变结论。"} />
      </div>
    );
  }

  return (
    <div className="tp-fill-stack" data-testid="page-inbox">
      {/* desc 的诚实口径（2026-12-10 勘）：原先写「订了什么事件，这里就有什么」，把盒子说成
          只有订阅一个入口。后端有两条投递面（inbox_hooks.py 头注）：订阅顺带落一份盒子，
          REPLY 一行订阅都不读、直接进盒子。少说后者，没订任何事件的人收到回复提醒时
          会以为系统在乱发。 */}
      <PageHead title="消息中心"
        desc="站内信只发给解得出的人：项目消息设置里订了什么事件，这里就有什么；回复你的评论不看订阅，也会到这里。" />
      {err && <Alert data-testid="inbox-error" type="error" showIcon style={{ marginBottom: 12 }}
        message={err} action={<Button data-testid="inbox-retry" size="small" onClick={() => void load()}>重试</Button>} />}
      {/* 2026-12-04 模块分隔审计：此前搜索条、页签、表格三段都裸画在页面底上——
          同站别的列表页（运行记录/报告中心）是「一张卡里 工具条 + 表 + 页脚」，
          只有这一页没有壳，于是它在页面底上"浮着"，切页时像另一个产品。
          这里按同一骨架收进一张卡：卡头一行（页签 + 右动作），卡体是表。 */}
      <div className="tp-fill-body" style={{ flex: "1 1 auto" }}>
      <Card size="small" className="tp-listpanel tp-inbox" styles={{ body: { padding: 0 } }}>
        <div className="tp-inbox-head">
          <Tabs
            data-testid="inbox-tabs"
            activeKey={tab}
            onChange={(k) => setTab(k as InboxStatus | "ALL")}
            items={[
              { key: "UNREAD", label: "未读" },
              { key: "READ", label: "已读" },
              { key: "ALL", label: "全部" },
            ]} />
          <Space wrap size={8}>
            {/* 事件筛选（7.3）：词表含 REPLY（只进盒子不进订阅面，见 EVENT_FILTER_OPTIONS 注释）。 */}
            <Select allowClear placeholder="按事件筛选" style={{ width: 168 }} value={event}
              data-testid="inbox-event-filter" onChange={(v) => setEvent(v)}
              options={EVENT_FILTER_OPTIONS} />
            <Input.Search data-testid="inbox-search" allowClear style={{ width: 220 }}
              placeholder="搜索对象名 / 操作人" value={kwDraft}
              onChange={(e) => {
                setKwDraft(e.target.value);
                // 清空即撤条件：框空了列表还筛着，是假控件
                if (e.target.value === "" && kw) setKw("");
              }}
              onSearch={(v) => setKw(v.trim())} />
            <Button data-testid="inbox-read-all" icon={<BellOutlined />} onClick={() => void onReadAll()}>
              全部已读
            </Button>
            <Tooltip title="刷新"><Button data-testid="inbox-reload" icon={<ReloadOutlined />}
              aria-label="刷新" onClick={() => void load()} /></Tooltip>
          </Space>
        </div>
      <BatchMenuProvider value={inboxBatchMenu}>
      <Table<Row>
        className="tp-tablecard"
        data-testid="inbox-table" rowKey="id" loading={loading} dataSource={rows}
        rowSelection={sel.rowSelection}
        locale={{ emptyText: (
          // 被条件筛空时不许说「这里还没有消息」（notifyChannels D417 同尺）：有消息但被条件
          // 挡着 ≠ 一条没有。原先这一支只看 event，打了关键词筛空照样念「这里还没有消息」——
          // 同一个屏上搜索框里还写着四个字，空态却说一条都没有，是假话。
          // 把手也一并清两个条件：只清 event 的话关键词还留在框里，点完仍是空列表（假把手）。
          // testid 仍是 inbox-empty-clear-event（测试锚点冻结，不随口径改名），但它现在清的是两个条件。
          <EmptyState testId="inbox-empty"
            variant={err ? "error" : filterActive ? "filtered" : "first"}
            title={err ? "消息没取到，以上方提示为准"
              : filterActive ? "当前筛选条件下没有消息" : "这里还没有消息"}
            desc={err ? undefined
              : filterActive
                ? (event && kw.trim() ? "清掉「按事件筛选」与关键词搜索即可看到全部消息。"
                  : event ? "清掉「按事件筛选」即可看到全部消息。"
                    : "清掉关键词搜索即可看到全部消息。")
                : "项目消息设置里订了什么事件，触发后就会出现在这里；回复你的评论不看订阅。"}
            primary={filterActive && !err ? (
              <Button size="small" data-testid="inbox-empty-clear-event"
                onClick={() => { setEvent(undefined); setKwDraft(""); setKw(""); }}>清除筛选</Button>
            ) : undefined} />
        ) }}
        pagination={{
          current: page, pageSize: size, total, showSizeChanger: true,
          showTotal: (t) => `共 ${t} 条`,
          onChange: (p, s) => { setPage(p); setSize(s); },
        }}
        columns={[
          {
            title: "消息", dataIndex: "id",
            render: (_, row) => (
              <Space direction="vertical" size={0}>
                {/* 文案里带未读态：只有颜色差一个点的话，色弱用户看不出哪条没读过。 */}
                <Typography.Link data-testid={`inbox-open-${row.id}`}
                  onClick={() => void onOpen(row)} strong={row.status === "UNREAD"}>
                  {messageText(row)}
                </Typography.Link>
                <Typography.Text className="tp-text-sm" type="secondary">
                  {fmtTime(row.created_at) ?? "—"}
                </Typography.Text>
              </Space>
            ),
          },
          {
            title: "状态", dataIndex: "status", width: 90,
            render: (v: string) => (v === "UNREAD"
              ? <Tag color="processing" data-testid={`inbox-status-${v}`}>未读</Tag>
              : <Tag data-testid={`inbox-status-${v}`}>已读</Tag>),
          },
          {
            title: "", key: "ops", width: 96, fixed: "right",
            render: (_, row) => (
              <RowActions testId="inbox-row-actions"
                primary={row.status === "UNREAD"
                  ? { label: "已读", testId: `inbox-read-${row.id}`, onClick: () => void onRead(row) }
                  : undefined}
                items={[{ key: "del", label: "删除", danger: true, separatorBefore: true,
                  testId: `inbox-del-${row.id}`, onClick: () => void onRemove(row) }]} />
            ),
          },
        ]} />
      </BatchMenuProvider>
      </Card>
      </div>
    </div>
  );
}
