// 系统与许可（D311）：GET /system/license 的第一个界面读者。
//
// 后端一直是「社区版：不校验许可证、不因许可证拒绝任何功能」，字段与 note 都是现成的；
// 前端此前零调用——用户看不到自己跑的是哪一版、功能是否受限。这一块只做**如实转述**：
// edition / licensed / enforced / features / note 逐项上屏，不做任何推断（例如
// enforced=false 不能写成「试用版到期」一类自作聪明的话）。
//
// 门：system:info:read。没有就整块不渲染（隐藏不是禁用）——非系统管理员请求恒 403，
// 留一个恒 403 的面只会把「你没有这个权限」演成「系统坏了」。
import { useEffect, useState } from "react";
import { Alert, Card, Space, Tag, Typography } from "antd";
import { platformOpsApi, type LicenseInfo } from "../api/platformOps";
import { ApiErr } from "../api/client";
import { can } from "../auth/perms";

const FEATURE_LABEL: Record<string, string> = {
  mock: "Mock", share: "分享", reviews: "评审", functional_cases: "功能用例",
};

export default function LicenseSection({ perms }: { perms: string[] }) {
  const canRead = can(perms, "system:info:read");
  const [info, setInfo] = useState<LicenseInfo | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!canRead) return;
    void (async () => {
      try {
        setInfo(await platformOpsApi.license());
        setErr(null);
      } catch (e) {
        // 取不到就如实说没取到；不拿「社区版」当兜底文案（那是编的）
        setErr(e instanceof ApiErr ? e.message : "许可信息没取到");
      }
    })();
  }, [canRead]);

  if (!canRead) return null;

  return (
    <Card size="small" title="系统与许可" data-testid="license-section" style={{ marginBottom: 20 }}>
      {err && <Alert type="error" showIcon data-testid="license-error" message={err} />}
      {!err && !info && <Typography.Text type="secondary">读取中…</Typography.Text>}
      {info && (
        <Space direction="vertical" size={6} style={{ width: "100%" }}>
          <Space size={8} wrap>
            <Tag color="blue" data-testid="license-edition">{info.edition}</Tag>
            <Tag color={info.licensed ? "green" : "default"} data-testid="license-licensed">
              {info.licensed ? "已授权" : "未授权"}
            </Tag>
            {/* enforced=false 的准确说法是「不校验、不因许可拒绝功能」——不是「试用中」 */}
            <Tag color={info.enforced ? "orange" : "default"} data-testid="license-enforced">
              {info.enforced ? "按许可限制功能" : "不校验许可、不限功能"}
            </Tag>
            <Typography.Text type="secondary" className="tp-text-sm" data-testid="license-expires">
              到期：{info.expires_at ?? "无（不设到期）"}
            </Typography.Text>
          </Space>
          <Space size={4} wrap data-testid="license-features">
            <Typography.Text type="secondary" className="tp-text-sm">功能：</Typography.Text>
            {Object.entries(info.features).map(([k, on]) => (
              <Tag key={k} color={on ? "green" : "default"}>
                {(FEATURE_LABEL[k] ?? k) + (on ? "可用" : "不可用")}
              </Tag>
            ))}
          </Space>
          <Typography.Text type="secondary" className="tp-text-sm" data-testid="license-note">
            {info.note}
          </Typography.Text>
        </Space>
      )}
    </Card>
  );
}
