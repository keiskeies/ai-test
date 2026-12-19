// 0134：性能用例「创建/编辑内联定时配置」。
//
// 为什么做内联而不是再开一层抽屉：编辑/新建用例时顺手把定时一起配好，省掉「先保存 →
// 去定时任务页 → 新建一条 → 选主体」三步。可写字段只做定时真实拥有的那几个：
// cron / enabled / notify_channel_ids（通知渠道 = 接收人）。通知「事件」（执行失败/成功等
// 细粒度事件）在当前 schedule 模型里没有字段承载，这里不编假控件，只把渠道选择做实。
//
// 纪律照抄 ui/ScheduleTaskDrawer.tsx：
// ① cron 合法性唯一裁判是后端（POST /schedule-tasks/next-5 与保存 422 原话上屏），前端零校验；
// ② 渠道候选 GET /notify-channels；失败只降级提示，不把 id 编成名字；
// ③ 读取既有任务走 GET /schedule-tasks?filter=subject_type=perf_case，再按 subject_id 客户端
//    匹配（subject_id 不在高级搜索字段表里，这是既有后端口径）。
import { forwardRef, useEffect, useImperativeHandle, useState } from "react";
import { Alert, Button, Input, Select, Space, Switch, Typography } from "antd";
import { get, patch, post, ApiErr } from "../../api/client";
import { listTasks } from "../../api/schedule";
import type { Page } from "../../api/api";
import type { TaskRow } from "../../ui/ScheduleTaskDrawer";
import { fmtTime } from "../../shared/timefmt";

export interface InlineScheduleHandle {
  /** 在用例保存成功后调用：按当前内联表单创建或更新这条用例的定时任务。 */
  commit: (caseId: string, caseName: string) => Promise<{ ok: boolean; error?: string }>;
}

export interface InlineScheduleProps {
  projectId: string;
  /** 编辑时传用例 id（会读取既有定时任务）；新建时传 null（只提供草稿，提交由 commit 落）。 */
  subjectId: string | null;
  canRead: boolean;
  canCreate: boolean;
  canUpdate: boolean;
  testIdPrefix?: string;
  /** 新建形态：默认不勾选「同时配置定时任务」；编辑且已有任务时自动展开。 */
  defaultMode?: boolean;
}

const enc = encodeURIComponent;

function errText(e: unknown, fallback: string): string {
  return e instanceof ApiErr ? e.message : fallback;
}

const InlineSchedule = forwardRef<InlineScheduleHandle, InlineScheduleProps>(function InlineSchedule(
  { projectId, subjectId, canRead, canCreate, canUpdate, testIdPrefix = "perf-inline", defaultMode = false },
  ref,
) {
  const [mode, setMode] = useState(defaultMode);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [cron, setCron] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [channelIds, setChannelIds] = useState<string[]>([]);
  const [channels, setChannels] = useState<{ id: string; name: string }[] | null>(null);
  const [channelErr, setChannelErr] = useState<string | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [previewTimes, setPreviewTimes] = useState<string[] | null>(null);
  const [previewErr, setPreviewErr] = useState<string | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);

  // 编辑：读该用例已有定时任务（多条只认第一条，其余去定时任务页管理）。
  useEffect(() => {
    setTaskId(null); setMode(defaultMode); setCron(""); setEnabled(true); setChannelIds([]);
    setLoadErr(null); setPreviewTimes(null); setPreviewErr(null);
    if (!subjectId || !canRead) return;
    let alive = true;
    void (async () => {
      try {
        const flt = JSON.stringify({ search_mode: "AND",
          conditions: [{ field: "subject_type", operator: "EQUALS", value: "perf_case" }] });
        const page = await listTasks({ project_id: projectId, size: 200, filter: flt });
        if (!alive) return;
        const found = (page.items ?? []).find((r) => r.subject_id === subjectId && r.subject_type === "perf_case");
        if (found) {
          setTaskId(found.id);
          setMode(true);
          setCron(found.cron);
          setEnabled(found.enabled === 1);
          setChannelIds(found.notify_channel_ids ?? []);
        }
      } catch (e) {
        if (alive) setLoadErr(errText(e, "定时任务读取失败"));
      }
    })();
    return () => { alive = false; };
  }, [projectId, subjectId, canRead, defaultMode]);

  // 渠道候选：首次展开时拉一次。
  useEffect(() => {
    if (!mode || channels !== null || !canRead) return;
    let alive = true;
    void (async () => {
      try {
        const r = await get<Page<{ id: string; name: string }>>("/notify-channels?size=200", { silent: true });
        if (alive) { setChannels(r.items ?? []); setChannelErr(null); }
      } catch (e) {
        if (alive) { setChannels([]); setChannelErr(errText(e, "通知渠道加载失败")); }
      }
    })();
    return () => { alive = false; };
  }, [mode, channels, canRead]);

  useImperativeHandle(ref, () => ({
    commit: async (caseId: string, caseName: string) => {
      if (!mode) return { ok: true };
      const c = cron.trim();
      if (!c) return { ok: false, error: "已勾选定时配置但 cron 为空——请填写 cron 或关闭「配置定时任务」" };
      if (taskId) {
        if (!canUpdate) return { ok: false, error: "缺少 schedule:task:update 权限，定时配置未保存" };
        try {
          await patch<TaskRow>("/schedule-tasks/" + enc(taskId), {
            project_id: projectId, cron: c, enabled: enabled ? 1 : 0,
            notify_channel_ids: channelIds,
          });
          return { ok: true };
        } catch (e) { return { ok: false, error: errText(e, "定时任务保存失败") }; }
      }
      if (!canCreate) return { ok: false, error: "缺少 schedule:task:create 权限，定时任务未创建" };
      try {
        const base = (caseName || "性能用例").slice(0, 190);
        const row = await post<TaskRow>("/schedule-tasks", {
          project_id: projectId, name: base + " 定时", subject_type: "perf_case",
          subject_id: caseId, cron: c, env_id: null, enabled: enabled ? 1 : 0,
          notify_channel_ids: channelIds,
        });
        setTaskId(row.id);
        return { ok: true };
      } catch (e) { return { ok: false, error: errText(e, "定时任务创建失败") }; }
    },
  }));

  async function previewNext5(): Promise<void> {
    const c = cron.trim();
    setPreviewTimes(null); setPreviewErr(null);
    if (!c) { setPreviewErr("cron 为空，未发起预览——合法性由后端裁定"); return; }
    setPreviewBusy(true);
    try {
      const out = await post<{ cron: string; times: string[] }>("/schedule-tasks/next-5",
        { project_id: projectId, cron: c }, { silent: true });
      setPreviewTimes(out.times ?? []);
    } catch (e) {
      setPreviewErr(errText(e, "预览请求失败"));
    } finally { setPreviewBusy(false); }
  }

  const canWriteAny = canCreate || canUpdate;
  return (
    <div data-testid={testIdPrefix + "-schedule"}>
      <Space size={8} style={{ marginBottom: 8 }}>
        <Switch size="small" checked={mode} disabled={!canWriteAny}
          data-testid={testIdPrefix + "-schedule-mode"}
          onChange={(v) => { setMode(v); setPreviewTimes(null); setPreviewErr(null); }} />
        <Typography.Text>配置定时任务</Typography.Text>
        {taskId && <Typography.Text type="secondary" className="tp-text-sm" data-testid={testIdPrefix + "-schedule-existing"}>
          已绑定定时任务
        </Typography.Text>}
      </Space>
      {!canWriteAny && (
        <Typography.Text type="secondary" className="tp-text-sm" data-testid={testIdPrefix + "-schedule-no-perm"}>
          缺少 schedule:task:create / schedule:task:update 权限，定时配置不可编辑。
        </Typography.Text>
      )}
      {loadErr && (
        <Alert type="warning" showIcon style={{ marginBottom: 8 }}
          data-testid={testIdPrefix + "-schedule-load-err"} message={loadErr} />
      )}
      {mode && (
        <div style={{ display: "grid", gap: 8 }}>
          <Space size={12} wrap>
            <span>
              <Typography.Text className="tp-text-sm">cron（5 段式）</Typography.Text>
              <Input size="small" style={{ width: 180 }} value={cron}
                data-testid={testIdPrefix + "-schedule-cron"}
                placeholder="0 2 * * *"
                onChange={(e) => { setCron(e.target.value); setPreviewTimes(null); setPreviewErr(null); }} />
            </span>
            <span>
              <Typography.Text className="tp-text-sm">启用</Typography.Text>
              <Switch size="small" style={{ marginLeft: 8 }} checked={enabled}
                data-testid={testIdPrefix + "-schedule-enabled"}
                onChange={setEnabled} />
            </span>
            <Button size="small" loading={previewBusy}
              data-testid={testIdPrefix + "-schedule-preview"}
              onClick={() => void previewNext5()}>预览未来 5 次</Button>
          </Space>
          <span>
            <Typography.Text className="tp-text-sm">通知渠道（执行结果推送）</Typography.Text>
            <Select mode="multiple" style={{ width: "100%", marginTop: 4 }}
              data-testid={testIdPrefix + "-schedule-channels"}
              placeholder={channelErr ? "渠道列表加载失败" : "选择通知渠道"}
              value={channelIds} onChange={setChannelIds}
              loading={channels === null}
              options={(channels ?? []).map((c) => ({ value: c.id, label: c.name }))}
              notFoundContent={channelErr ? "渠道列表加载失败：" + channelErr : "还没有通知渠道"} />
          </span>
          {channelErr && (
            <Typography.Text type="warning" className="tp-text-sm"
              data-testid={testIdPrefix + "-schedule-channels-err"}>{channelErr}</Typography.Text>
          )}
          {previewTimes && previewTimes.length > 0 && (
            <div data-testid={testIdPrefix + "-schedule-times"}>
              <Typography.Text className="tp-text-sm">未来 5 次触发：</Typography.Text>
              <div className="tp-text-sm" style={{ color: "var(--tp-text-secondary)" }}>
                {previewTimes.map((t) => fmtTime(t) ?? t).join(" · ")}
              </div>
            </div>
          )}
          {previewErr && (
            <Typography.Text type="danger" className="tp-text-sm"
              data-testid={testIdPrefix + "-schedule-preview-err"}>{previewErr}</Typography.Text>
          )}
          <Typography.Text type="secondary" className="tp-text-sm"
            data-testid={testIdPrefix + "-schedule-note"}>
            定时任务与用例一起保存：填了 cron 但保存失败时，用例本身已保存，页面会提示定时未保存。
          </Typography.Text>
        </div>
      )}
    </div>
  );
});

export default InlineSchedule;
