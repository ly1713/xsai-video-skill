import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  createExternalSkillRuntime,
  isFatalAuthError,
  isNewerVersion,
  isScopeError,
  parseScopes
} from "../runtime/runtime.mjs";
import { SKILL_VERSION, main as videoMain, normalizeVideoError } from "../scripts/video.mjs";

function makeTempDir(prefix = "xsai-video-auth-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeRuntime(stateDir, overrides = {}) {
  return createExternalSkillRuntime({
    clientId: "xsai-external-skills",
    consumerClientId: "xsai-video-skill",
    cliCommand: "node scripts/video.mjs",
    defaultBaseUrl: "https://api.xsai5.xyz",
    defaultAuthBaseUrl: "https://xsai5.xyz",
    stateEnv: overrides.stateEnv || "XSAI_VIDEO_AUTH_TEST_DIR",
    stateName: "xsai",
    defaultScopes: ["media.list_models", "media.read_capabilities", "media.generate"],
    ...overrides
  });
}

async function withEnv(key, value, fn) {
  const prev = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env[key];
    else process.env[key] = prev;
  }
}

async function captureStdout(fn) {
  const orig = process.stdout.write.bind(process.stdout);
  let captured = "";
  process.stdout.write = (chunk) => {
    captured += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    return true;
  };
  try {
    const res = await fn();
    return { res, stdout: captured };
  } finally {
    process.stdout.write = orig;
  }
}

test("login 复用失败遇失效令牌一遍自愈，跨环境不泄密", async () => {
  const dir = makeTempDir();
  const rt = makeRuntime(dir);
  await withEnv("XSAI_VIDEO_AUTH_TEST_DIR", dir, async () => {
    await rt.writeState({
      auth_base_url: "https://xsai5.xyz",
      base_url: "https://api.xsai5.xyz",
      refresh_token: "rt_expired",
      scopes: ["media.list_models", "media.read_capabilities", "media.generate"]
    });
    const mockFetch = async (url, init = {}) => {
      const href = String(url);
      if (href.endsWith("/device/token") && String(init.body).includes("grant_type=refresh_token")) {
        return new Response(JSON.stringify({ error: "expired_token" }), { status: 401 });
      }
      if (href.endsWith("/device/authorize")) {
        return new Response(JSON.stringify({ device_code: "d_vid", verification_uri: "https://xsai5.xyz/d", user_code: "V-1", interval: 1 }), { status: 200 });
      }
      if (href.endsWith("/device/token") && String(init.body).includes("device_code=d_vid")) {
        return new Response(JSON.stringify({ access_token: "at_v", refresh_token: "rt_v", scope: "media.list_models media.read_capabilities media.generate", expires_in: 3600 }), { status: 200 });
      }
      throw new Error(`unexpected: ${href}`);
    };
    const { res, stdout } = await captureStdout(() => rt.login({}, mockFetch, { sleep: async () => {} }));
    assert.equal(res.status, "authorized");
    assert.match(stdout, /V-1/);
  });

  const devRt = makeRuntime(dir, { defaultAuthBaseUrl: "http://192.168.2.7:3080", defaultBaseUrl: "http://192.168.2.7:3080" });
  await withEnv("XSAI_VIDEO_AUTH_TEST_DIR", dir, async () => {
    assert.equal((await devRt.getAuthStatus()).status, "env_mismatch");
  });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("video download 只刷一次令牌，401 authentication_error 归一化，僵尸锁与 refresh_in_flight 截断", async () => {
  const dir = makeTempDir();
  await withEnv("XSAI_VIDEO_STATE_DIR", dir, async () => {
    await assert.rejects(() => videoMain(["auth"]), (err) => err.code === "invalid_request");

    fs.writeFileSync(path.join(dir, "auth.json"), JSON.stringify({
      auth_base_url: "https://xsai5.xyz",
      base_url: "https://api.xsai5.xyz",
      refresh_token: "rt_v1",
      refresh_in_flight: { started_at: new Date().toISOString() },
      scopes: ["media.jobs.read", "media.files.download"]
    }));
    const status = await withEnv("XSAI_DISABLE_UPDATE_CHECK", "1", () => videoMain(["auth", "status"]));
    assert.equal(status.status, "auth_recovery_required");
    assert.equal(status.reason, "interrupted_refresh");

    fs.writeFileSync(path.join(dir, "auth.json"), JSON.stringify({
      auth_base_url: "https://xsai5.xyz",
      base_url: "https://api.xsai5.xyz",
      refresh_token: "rt_v1",
      scopes: ["media.jobs.read", "media.files.download"]
    }));

    let refreshCount = 0;
    const dlFetch = async (url) => {
      const href = String(url);
      if (href.endsWith("/api/external/v1/device/token")) {
        refreshCount += 1;
        return new Response(JSON.stringify({ access_token: "at_v", refresh_token: "rt_v2", expires_in: 3600 }), { status: 200 });
      }
      if (href.endsWith("/v1/videos/vid_1")) {
        return new Response(JSON.stringify({ data: [{ url: "https://api-hk.xsai5.xyz/v1/media/clip.mp4" }] }), { status: 200 });
      }
      if (href === "https://api-hk.xsai5.xyz/v1/media/clip.mp4") {
        return new Response("mp4bytes", { status: 200 });
      }
      throw new Error(`unexpected: ${href}`);
    };
    const dlRes = await videoMain(["download", "vid_1", "--output", path.join(dir, "clip.mp4")], dlFetch);
    assert.equal(dlRes.job_id, "vid_1");
    assert.equal(refreshCount, 1);

    const fail401Fetch = async (url) => {
      if (String(url).endsWith("/device/token")) {
        return new Response(JSON.stringify({ access_token: "at_v", refresh_token: "rt_v3", expires_in: 3600 }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: { code: null, message: "缺少 API 密钥", type: "authentication_error" } }), { status: 401 });
    };
    await assert.rejects(
      () => videoMain(["status", "vid_1"], fail401Fetch),
      (err) => {
        assert.equal(isFatalAuthError(err), true);
        const norm = normalizeVideoError(err);
        assert.equal(norm.code, "auth_recovery_required");
        assert.match(norm.message, /node scripts\/video\.mjs auth login/);
        return true;
      }
    );
  });

  // 独立测试 parseScopes 与 isScopeError 在 video runtime 中可用
  assert.deepEqual(parseScopes("a, b a"), ["a", "b"]);
  assert.equal(isScopeError({ status: 403, code: "waf_blocked", message: "forbidden" }), false);
  assert.equal(isScopeError({ status: 403, code: "permission_error", message: "missing scope" }), true);

  fs.rmSync(dir, { recursive: true, force: true });
});

test("video 命令行 24 小时无感版本提醒与版本对齐", async () => {
  const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
  const catalog = JSON.parse(fs.readFileSync(path.join(rootDir, "plugin-catalog.json"), "utf8"));
  assert.equal(SKILL_VERSION, pkg.version);
  assert.equal(catalog.version, pkg.version);
  assert.equal(catalog.runtime_version, "0.8.0");
  assert.equal(isNewerVersion("1.7.0", SKILL_VERSION), true);
  assert.equal(isNewerVersion(SKILL_VERSION, SKILL_VERSION), false);

  const dir = makeTempDir("xsai-vid-update-");
  let clock = 1_700_000_000_000;
  const rt = createExternalSkillRuntime({
    clientId: "xsai-external-skills",
    consumerClientId: "xsai-video-skill",
    skillId: "xsai-video-skill",
    skillVersion: SKILL_VERSION,
    skillRepository: "ly1713/xsai-video-skill",
    updateCheckTtlMs: 24 * 60 * 60 * 1000,
    updateCheckTimeoutMs: 120,
    defaultBaseUrl: "https://api.xsai5.xyz",
    defaultAuthBaseUrl: "https://xsai5.xyz",
    stateEnv: "XSAI_VIDEO_UPDATE_TEST_DIR",
    stateName: "xsai",
    now: () => clock
  });
  await withEnv("XSAI_VIDEO_UPDATE_TEST_DIR", dir, async () => {
    await withEnv("XSAI_DISABLE_UPDATE_CHECK", undefined, async () => {
      const jsonOut = await rt.attachUpdateNotice({ media_type: "video", models: [] }, {
        force: true,
        fetchImpl: async () => new Response(JSON.stringify({
          updates: [{ plugin_id: "xsai-video-skill", current_version: SKILL_VERSION, latest_version: "1.7.0" }]
        }), { status: 200 })
      });
      assert.equal(jsonOut.update_notice.latest_version, "1.7.0");

      const cachedNotice = await rt.checkForUpdate({
        fetchImpl: async () => { throw new Error("cached"); }
      });
      assert.equal(cachedNotice.latest_version, "1.7.0");

      const attachedText = await rt.attachUpdateNotice({ _rawText: "table\n" }, {
        force: true,
        fetchImpl: async () => new Response(JSON.stringify({
          updates: [{ plugin_id: "xsai-video-skill", current_version: SKILL_VERSION, latest_version: "1.7.0" }]
        }), { status: 200 })
      });
      assert.match(attachedText._rawText, /xsai-video-skill 有新版本 v1\.7\.0/);

      assert.equal(typeof rt.checkUpdateStatus, "function");
      assert.equal(typeof rt.upgradeSkill, "function");
      const checkRes = await rt.checkUpdateStatus({
        fetchImpl: async () => new Response(JSON.stringify({
          updates: [{ plugin_id: "xsai-video-skill", current_version: SKILL_VERSION, latest_version: "1.7.0" }]
        }), { status: 200 })
      });
      assert.equal(checkRes.status, "update_available");
      assert.equal(checkRes.upgrade_command, "xsai-skill upgrade");

      clock += 24 * 60 * 60 * 1000 + 5;
      const errSilent = await rt.checkForUpdate({ force: true, fetchImpl: () => new Promise(() => {}) });
      assert.equal(errSilent, null);
    });
  });
  fs.rmSync(dir, { recursive: true, force: true });
});
