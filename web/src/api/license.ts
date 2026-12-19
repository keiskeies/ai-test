// 授权管理前端镜像（0130，对齐 platform_ops/services.py 的 system_license* 服务）。
// 字段逐字对 LicenseOut / LicenseValidateOut：老字段（edition/licensed/enforced/expires_at/
// features/note）语义不变，0130 只增 status/valid/corporation/.../errors/has_license/updated_*。
// 端点：GET /system/license/detail（system:license:read）、POST /system/license/validate、
// POST /system/license、POST /system/license/reset（system:license:update）——全部仅系统管理员。
import { get, post } from "./client";

export interface LicenseDetail {
  edition: string;
  licensed: boolean;
  enforced: boolean;
  expires_at: string | null;
  features: Record<string, boolean>;
  note: string;
  status?: string | null;
  valid?: boolean | null;
  corporation?: string | null;
  product?: string | null;
  license_version?: string | null;
  serial_no?: string | null;
  count?: number | null;
  remark?: string | null;
  errors?: string[];
  has_license?: boolean;
  updated_at?: string | null;
  updated_by?: string | null;
}

export interface LicenseValidateResult {
  valid: boolean;
  errors: string[];
  edition: string | null;
  corporation: string | null;
  product: string | null;
  license_version: string | null;
  serial_no: string | null;
  expires_at: string | null;
  expired: boolean;
  count: number | null;
  remark: string | null;
  features: Record<string, boolean>;
  status: string;
}

export const licenseApi = {
  detail: () => get<LicenseDetail>("/system/license/detail", { silent: true }),
  validate: (licenseCode: string) =>
    post<LicenseValidateResult>("/system/license/validate", { license_code: licenseCode }),
  save: (licenseCode: string) =>
    post<LicenseDetail>("/system/license", { license_code: licenseCode }),
  reset: () => post<LicenseDetail>("/system/license/reset", {}),
};
