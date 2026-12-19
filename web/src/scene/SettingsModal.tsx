// 场景级设置（D309）：失败即停 / 执行超时 / 可见性。
//
// 这三个字段后端 Scenario 一直有（fail_fast / max_runtime_ms / project_public），store 里
// 也有草稿位与基线位（saveBody 早就在发 fail_fast，max_runtime_set 的声明位也写好了），
// 唯独没有界面入口——于是 max_runtime_ms 永远是建场景时的 null（跟全局默认），
// project_public 永远是 true，「仅自己可见」在场景上不可达。
//
// 与画布同一份草稿：这里只改 store，落库仍靠顶栏「保存」（Ctrl+S）。理由与变量/断言面板
// 一致——一个编辑器两套保存路径，用户永远不知道哪个按钮把哪一半写进去了。
import {
  Button, Form, InputNumber, Select, Switch, Typography,
} from "antd";
import { useSceneStore } from "./store";
import ModalShell from "../ui/ModalShell";

export default function SettingsModal({ open, onClose }: {
  open: boolean;
  onClose: () => void;
}) {
  const readOnly = useSceneStore((s) => s.readOnly);
  const failFast = useSceneStore((s) => s.failFast);
  const setFailFast = useSceneStore((s) => s.setFailFast);
  const maxRuntimeMs = useSceneStore((s) => s.maxRuntimeMs);
  const setMaxRuntimeMs = useSceneStore((s) => s.setMaxRuntimeMs);
  const projectPublic = useSceneStore((s) => s.projectPublic);
  const setProjectPublic = useSceneStore((s) => s.setProjectPublic);
  // 0133：场景级共享 Cookie（对齐 MS 场景编辑器 share cookie 复选框）
  const shareCookie = useSceneStore((s) => s.shareCookie);
  const setShareCookie = useSceneStore((s) => s.setShareCookie);

  return (
    <ModalShell centered open={open} title="场景设置" size="sm" data-testid="scene-settings-modal"
      onCancel={onClose}
      footer={<Button data-testid="scene-settings-close" onClick={onClose}>关闭</Button>}>
      <Form layout="horizontal" labelCol={{ span: 7 }} wrapperCol={{ span: 15 }} colon={false}>
        {/* 失败即停：true 时第一个失败步骤就收尾（引擎逐步骤判），false 跑完全部步骤再汇总 */}
        <Form.Item label="失败即停" style={{ marginBottom: 12 }}>
          <Switch data-testid="scene-settings-failfast" checked={failFast} disabled={readOnly}
            onChange={setFailFast} />
          <Typography.Text type="secondary" className="tp-text-xs" style={{ marginInlineStart: 8 }}>
            {failFast ? "任一步失败立即收尾" : "跑完全部步骤再汇总"}
          </Typography.Text>
        </Form.Item>
        {/* 执行超时：库里存毫秒，界面按秒填。留空 = 跟随全局默认（不是 0 秒）——
            所以 maxRuntimeMs=null 与「填 0」必须能分辨，InputNumber 的空值是 null。 */}
        <Form.Item label="执行超时（秒）" style={{ marginBottom: 12 }}
          extra="留空 = 跟随全局默认超时；到点强制收尾并标超时。">
          <InputNumber data-testid="scene-settings-timeout" min={1} max={86400} precision={0}
            style={{ width: 140 }} disabled={readOnly} placeholder="默认"
            value={maxRuntimeMs === null ? null : Math.round(maxRuntimeMs / 1000)}
            onChange={(v) => setMaxRuntimeMs(v === null || v === undefined ? null : Math.round(v * 1000))} />
        </Form.Item>
        {/* 0133：共享 Cookie（MS share cookie）：跨步骤保留同一份会话 Cookie；
            默认关（旧场景行为不变）。与失败策略同一份草稿，保存才落库。 */}
        <Form.Item label="共享 Cookie" style={{ marginBottom: 12 }}>
          <Switch data-testid="scene-settings-share-cookie" checked={shareCookie} disabled={readOnly}
            onChange={setShareCookie} />
          <Typography.Text type="secondary" className="tp-text-xs" style={{ marginInlineStart: 8 }}>
            {shareCookie ? "同一次运行内各步骤共享 Cookie" : "每一步独立会话（默认）"}
          </Typography.Text>
        </Form.Item>
        {/* 可见性：private 时后端按 shared/visibility 拦行（同 defect/ui_case 的口径） */}
        <Form.Item label="可见性" style={{ marginBottom: 0 }}>
          <Select data-testid="scene-settings-visibility" style={{ width: 180 }} disabled={readOnly}
            value={projectPublic ? "public" : "private"}
            onChange={(v) => setProjectPublic(String(v) === "public")}
            options={[
              { value: "public", label: "项目公开" },
              { value: "private", label: "仅自己可见" },
            ]} />
        </Form.Item>
      </Form>
      <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ margin: "12px 0 0" }}>
        这些是场景级设置：改完点顶栏「保存」才落库（与画布同一份草稿，脏点会亮）。
      </Typography.Paragraph>
    </ModalShell>
  );
}
