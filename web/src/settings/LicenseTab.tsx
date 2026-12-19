// 授权管理（0130，对齐 MS MxLicense / ValidLicense；后端 platform_ops system_license*）。
// 两件事分开说：
//   ① 当前授权状态 = GET /system/license/detail 的如实转述（字段缺省画「—」，不推断）；
//   ② 更新授权 = 粘贴或上传授权文本 → 校验（不落库）→ 保存（后端整批校验，非法 422 不落半截）
//      → 恢复社区版（清除已上传授权，不影响任何功能可用性）。
// 门：读 system:license:read、写 system:license:update（后端还有系统管理员身份门）；
// 没有权限的入口由页面/平台治理不要渲染（见 pages/license.tsx 与 platformEntries.tsx）。
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Alert, Button, Card, Input, Modal, Space, Tag, Typography, Upload, message,
} from "antd";
import { UploadOutlined } from "../ui/icons";
import { ApiErr } from "../api/client";
import { fmtTime } from "../shared/timefmt";
import {
  licenseApi, type LicenseDetail, type LicenseValidateResult,
} from "../api/license";
import { can } from "../auth/perms";

const FEATURE_LABEL: Record<string, string> = {
  mock: "Mock", share: "分享", reviews: "评审", functional_cases: "功能用例",
};

// 后端 status 词表（platform_ops validate_license_code / _community_license / _license_out）：
// community / valid / invalid。查不到原样输出原码，不编中文。
const STATUS_LABEL: Record<string, string> = {
  community: "社区版", valid: "有效", invalid: "无效",
};

const statusLabel = (s: string | null | undefined): string =>
  s == null || s === "" ? "—" : (STATUS_LABEL[s] ?? s);

const TEXT_LIMIT = 200_000; // LicenseValidateIn.license_code max_length=200_000（后端逐字同值）

function Field({ label, testId, children }: {
  label: string; testId: string; children: ReactNode;
}) {
  return (
    <div className="tp-quota-row" style={{ display: "flex", gap: 12, marginBottom: 6 }}>
      <span style={{ width: 110, flex: "0 0 auto", color: "var(--tp-text-3)" }}>{label}</span>
      <span data-testid={testId} style={{ minWidth: 0, wordBreak: "break-all" }}>{children}</span>
    </div>
  );
}

export default function LicenseTab({ perms }: { perms: string[] }) {
  const canRead = can(perms, "system:license:read");
  const canUpdate = can(perms, "system:license:update");
  const [detail, setDetail] = useState<LicenseDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [code, setCode] = useState("");
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<LicenseValidateResult | null>(null);
  const [checkErr, setCheckErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const alive = useRef(true);

  const load = useCallback(async (): Promise<void> => {
    if (!canRead) return;
    setLoading(true);
    try {
      const d = await licenseApi.detail();
      if (!alive.current) return;
      setDetail(d);
      setErr(null);
    } catch (e) {
      if (!alive.current) return;
      // 取不到就如实说没取到，不拿社区版当兜底文案
      setErr(e instanceof ApiErr ? e.message : "授权信息没取到");
    } finally {
      if (alive.current) setLoading(false);
    }
  }, [canRead]);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => { alive.current = false; };
  }, [load]);

  if (!canRead) return null;

  const validate = async (): Promise<void> => {
    const raw = code.trim();
    if (!raw) { message.warning("先粘贴或上传授权文本"); return; }
    setChecking(true);
    setCheckErr(null);
    try {
      const r = await licenseApi.validate(raw);
      if (alive.current) setCheckResult(r);
    } catch (e) {
      if (alive.current) {
        setCheckResult(null);
        setCheckErr(e instanceof ApiErr ? e.message : "校验请求没成功");
      }
    } finally {
      if (alive.current) setChecking(false);
    }
  };

  const save = async (): Promise<void> => {
    const raw = code.trim();
    if (!raw) { message.warning("先粘贴或上传授权文本"); return; }
    setSaving(true);
    try {
      const d = await licenseApi.save(raw);
      if (!alive.current) return;
      setDetail(d);
      setErr(null);
      setCode("");
      setCheckResult(null);
      message.success("授权已保存");
    } catch { /* client 已 toast 后端中文 message（非法 422 原话） */ }
    finally { if (alive.current) setSaving(false); }
  };

  const reset = (): void => {
    Modal.confirm({
      centered: true,
      title: "恢复社区版授权？",
      content: "将清除已上传的授权文本，按社区版默认口径运行；本版本不因许可拦截任何功能，不影响现有数据。",
      okText: "重置", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setResetting(true);
        try {
          const d = await licenseApi.reset();
          if (!alive.current) return;
          setDetail(d);
          setErr(null);
          message.success("已恢复社区版授权");
        } catch { /* client 已 toast */ }
        finally { if (alive.current) setResetting(false); }
      },
    });
  };

  const onPickFile = (file: File): void => {
    if (file.size > TEXT_LIMIT) {
      message.error("授权文本不能超过 200000 字符");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setCode(String(reader.result ?? ""));
      setCheckResult(null);
      setCheckErr(null);
    };
    reader.onerror = () => message.error("文件读取失败，可直接粘贴授权文本");
    reader.readAsText(file);
  };

  return (
    <div data-testid="tab-license" className="tp-fill-tab">
      {err && <Alert type="error" showIcon data-testid="license-error" style={{ marginBottom: 12 }}
        message={err} action={<Button size="small" onClick={() => void load()}>重试</Button>} />}
      {!err && !detail && (
        <Typography.Text type="secondary" data-testid="license-loading">
          {loading ? "读取中…" : "—"}
        </Typography.Text>
      )}
      {detail && (
        <Card size="small" title="当前授权" style={{ marginBottom: 16 }} data-testid="license-detail">
          <Space size={8} wrap style={{ marginBottom: 10 }}>
            <Tag color="blue" data-testid="license-edition">{detail.edition}</Tag>
            <Tag color={detail.licensed ? "green" : "default"} data-testid="license-licensed">
              {detail.licensed ? "已授权" : "未授权"}
            </Tag>
            <Tag color={detail.has_license ? "geekblue" : "default"} data-testid="license-has">
              {detail.has_license ? "已上传授权" : "未上传授权"}
            </Tag>
            {/* enforced=false 的准确说法是「不校验、不因许可拒绝功能」——不是「试用中」 */}
            <Tag color={detail.enforced ? "orange" : "default"} data-testid="license-enforced">
              {detail.enforced ? "按许可限制功能" : "不校验许可、不限功能"}
            </Tag>
          </Space>
          <Field label="状态" testId="license-field-status">{statusLabel(detail.status)}</Field>
          <Field label="校验结果" testId="license-field-valid">
            {detail.valid == null ? "—" : (detail.valid ? "有效" : "无效")}
          </Field>
          <Field label="授权主体" testId="license-field-corporation">{detail.corporation || "—"}</Field>
          <Field label="产品" testId="license-field-product">{detail.product || "—"}</Field>
          <Field label="授权版本" testId="license-field-license-version">{detail.license_version || "—"}</Field>
          <Field label="序列号" testId="license-field-serial-no">{detail.serial_no || "—"}</Field>
          <Field label="授权数量" testId="license-field-count">
            {detail.count == null ? "—" : String(detail.count)}
          </Field>
          <Field label="到期时间" testId="license-field-expires">
            {detail.expires_at ?? "无（不设到期）"}
          </Field>
          <Field label="备注" testId="license-field-remark">{detail.remark || "—"}</Field>
          <Field label="更新时间" testId="license-field-updated">
            {fmtTime(detail.updated_at) ?? "—"}
          </Field>
          <Field label="功能" testId="license-features">
            {Object.entries(detail.features ?? {}).length === 0 ? "—" : (
              <Space size={4} wrap>
                {Object.entries(detail.features).map(([k, on]) => (
                  <Tag key={k} color={on ? "green" : "default"}>
                    {(FEATURE_LABEL[k] ?? k) + (on ? "可用" : "不可用")}
                  </Tag>
                ))}
              </Space>
            )}
          </Field>
          {(detail.errors ?? []).length > 0 && (
            <Alert type="warning" showIcon style={{ marginTop: 8 }} data-testid="license-detail-errors"
              message="授权校验提示" description={(detail.errors ?? []).join("；")} />
          )}
          <Typography.Text type="secondary" className="tp-text-sm" data-testid="license-note"
            style={{ display: "block", marginTop: 8 }}>
            {detail.note}
          </Typography.Text>
        </Card>
      )}

      {canUpdate ? (
        <Card size="small" title="更新授权" data-testid="license-editor">
          <Typography.Paragraph type="secondary" className="tp-text-sm">
            粘贴授权文本（原始 JSON 或 Base64(JSON)），或上传文件。校验只检查结构与有效期、不落库；
            保存由后端整批校验，非法时整批拒绝。
          </Typography.Paragraph>
          <Input.TextArea
            data-testid="license-input"
            placeholder="粘贴授权码文本（JSON 或 Base64）"
            value={code}
            onChange={(e) => { setCode(e.target.value); setCheckResult(null); setCheckErr(null); }}
            autoSize={{ minRows: 4, maxRows: 12 }}
            maxLength={TEXT_LIMIT}
            showCount
          />
          <Space style={{ marginTop: 12 }} wrap>
            <Upload accept=".lic,.json,.txt" maxCount={1} showUploadList={false}
              beforeUpload={(file) => { onPickFile(file as unknown as File); return false; }}>
              <Button icon={<UploadOutlined />} data-testid="license-upload">上传文件</Button>
            </Upload>
            <Button loading={checking} data-testid="license-validate"
              onClick={() => void validate()}>校验</Button>
            <Button type="primary" loading={saving} data-testid="license-save"
              onClick={() => void save()}>保存授权</Button>
            <Button danger loading={resetting} data-testid="license-reset"
              onClick={reset}>恢复社区版</Button>
          </Space>
          {checkErr && <Alert type="error" showIcon style={{ marginTop: 12 }}
            data-testid="license-validate-error" message={checkErr} />}
          {checkResult && (
            <Alert
              style={{ marginTop: 12 }}
              type={checkResult.valid ? "success" : "error"}
              showIcon
              data-testid="license-validate-result"
              message={checkResult.valid
                ? "授权码校验通过（尚未保存）"
                : "授权码校验未通过"}
              description={(
                <div>
                  {checkResult.errors.length > 0 && (
                    <div data-testid="license-validate-errors">{checkResult.errors.join("；")}</div>
                  )}
                  <div>
                    版本：{checkResult.edition ?? "—"} · 主体：{checkResult.corporation ?? "—"}
                    {" "}· 到期：{checkResult.expires_at ?? "无（不设到期）"}
                    {checkResult.expired ? "（已过期）" : ""}
                  </div>
                </div>
              )}
            />
          )}
        </Card>
      ) : (
        <Typography.Text type="secondary" className="tp-text-sm" data-testid="license-readonly">
          当前账号只读：更新授权需要 system:license:update 权限。
        </Typography.Text>
      )}
    </div>
  );
}
