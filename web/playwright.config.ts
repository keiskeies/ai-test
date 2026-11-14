import { defineConfig } from "@playwright/test";

const BACKEND = "http://127.0.0.1:8321";
const FRONT = "http://127.0.0.1:5173";

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: FRONT,
    viewport: { width: 1440, height: 900 },
  },
  webServer: [
    {
      command: "D:\\item\\ai-test\\backend\\.venv\\Scripts\\python.exe -m uvicorn app.server:app --port 8321",
      cwd: "D:\\item\\ai-test\\backend",
      env: {
        TP_ENV: "e2e",
        TP_DB_URL: "mysql+asyncmy://root:pojienimasiquanjia@192.168.1.5:3306/testpilot_e2e?charset=utf8mb4",
        TP_REDIS_URL: "redis://:123456@192.168.1.5:16379/6",
        TP_SECRET_KEY: "e2e-secret-key-0123456789abcdef0123456789",
        TP_BOOTSTRAP_ACCOUNT: "admin",
        TP_BOOTSTRAP_PASSWORD: "E2e@Pass123",
        TP_MODEL_SEED_BASE_URL: "fake://basic_two_tools",
        TP_MODEL_SEED_NAME: "fake-basic",
      },
      url: BACKEND + "/api/v1/healthz",
      timeout: 120_000,
      reuseExistingServer: true,
      stdout: "pipe",
      stderr: "pipe",
    },
    {
      command: "npx vite preview --host 127.0.0.1 --port 5173 --strictPort",
      cwd: "D:\\item\\ai-test\\web",
      env: { TP_BACKEND: BACKEND },
      url: FRONT,
      timeout: 120_000,
      reuseExistingServer: true,
      stdout: "pipe",
      stderr: "pipe",
    },
  ],
});
