// 乐观锁冲突的差异弹窗（Review Focus 5）：我的 vs 服务器，左右并排 + 三选。
// 不是「刷新重试」一句话打发——两栏都放真实 JSON 全文，用户看得见差在哪。
// 「用我的」= 带服务器新版本号强推（我知情覆盖）；「用服务器」= 丢弃我方未保存改动；
// 「复制我的到剪贴板」= 谁也不动，自己留着手工合并。默认不覆盖他人（红色是「用我的」，
// 不是默认动作）；点 X 只关窗，等于暂时不裁决（dirty 还在，再保存会再弹）。
import { Alert, Button, Modal, Space, Typography } from "antd";
import { useSceneStore } from "./store";

export default function ConflictModal() {
  const conflict = useSceneStore((s) => s.conflict);
  const takeServer = useSceneStore((s) => s.takeServer);
  const copyMine = useSceneStore((s) => s.copyMine);
  const clearConflict = useSceneStore((s) => s.clearConflict);
  const forceSave = useSceneStore((s) => s.forceSaveWithVersion);
  const saving = useSceneStore((s) => s.saving);

  if (!conflict) return null;
  return (
    <Modal
      open data-testid="scene-conflict-modal" width={960}
      title="保存冲突：场景在你编辑期间被别人改过"
      onCancel={() => clearConflict()}
      closable
      footer={
        <Space>
          <Button data-testid="conflict-copy" onClick={() => { void copyMine(); }}>
            复制我的到剪贴板
          </Button>
          <Button data-testid="conflict-use-server" onClick={() => takeServer()}>
            用服务器（丢弃我的改动）
          </Button>
          <Button danger type="primary" data-testid="conflict-use-mine" loading={saving}
            onClick={() => { void forceSave(conflict.serverVersion); }}>
            用我的（覆盖对方）
          </Button>
        </Space>
      }
    >
      <Alert type="warning" showIcon style={{ marginBottom: 12 }}
        message={"服务器版本 v" + conflict.serverVersion + "（你的编辑基于更早的版本）。默认不覆盖他人。"} />
      <div style={{ display: "flex", gap: 12 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Typography.Text strong>我的（未保存）</Typography.Text>
          <pre data-testid="conflict-mine" style={{
            maxHeight: 360, overflow: "auto", background: "#FBEBEA", padding: 8,
            fontSize: 12, borderRadius: 6, whiteSpace: "pre-wrap",
          }}>{conflict.mine}</pre>
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Typography.Text strong>服务器（当前）</Typography.Text>
          <pre data-testid="conflict-server" style={{
            maxHeight: 360, overflow: "auto", background: "#EDF3FE", padding: 8,
            fontSize: 12, borderRadius: 6, whiteSpace: "pre-wrap",
          }}>{conflict.server}</pre>
        </div>
      </div>
    </Modal>
  );
}
