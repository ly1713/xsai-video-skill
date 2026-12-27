// 这些用例锁住历史回归点与新版实时目录/分档参数约束契约。
// 全部只读或纯离线 mock：不访问公网、不触发扣费、不读取真实授权状态。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import {
  formatCapabilitiesTable,
  mergeMediaCatalog,
  parseApiModelsText,
  parseModelApiReference,
  resolveModelProfile
} from "../runtime/catalog.mjs";
import {
  buildVideoRequest,
  chooseVideoModel,
  main,
  parseVideoArgs,
  readProfiles,
  validateAndNormalizeVideoRequest,
  watchStatuses
} from "../scripts/video.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const SAMPLE_VIDEO_REFERENCE_TXT = `
## 视频模型（5）

### \`minimax-h3\`

Minimax H3 · MiniMax

- 计费：¥5 / 条（时长不影响价格）
- 端点：\`POST /v1/videos\` 创建任务 → \`GET /v1/videos/{id}\` 轮询
- 档位：\`2K\` / \`768P\` / \`标准\` —— **不同档位能力不同**，见下

#### 2K 档

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| \`prompt\` *(必填)* | 文本 | 想生成什么 |
| \`seconds\` | 4 / 5 / 6 / 7 / 8 / 9 / 10 / 11 / 12 / 13 / 14 / 15 | 秒；只接受这些值 |
| \`resolution\` | \`2K\` | 选这一档就传这个值 |
| \`aspect_ratio\` | 16:9 / 9:16 / 1:1 / 4:3 / 3:4 / 21:9 / adaptive | 画幅 |
| \`images\` | URL 数组，最多 9 个 | 参考图 |
| \`videos\` | URL 数组，最多 3 个 | 参考视频 |
| \`audios\` | URL 数组，最多 3 个 | 参考音频 |
| \`first_image_url\` / \`last_image_url\` | 图片 URL | 首尾帧 |
| — | — | 首尾帧与参考素材二选一，不能同时用。 |

#### 768P 档

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| \`prompt\` *(必填)* | 文本 | 想生成什么 |
| \`seconds\` | 4 / 5 / 6 / 7 / 8 / 9 / 10 / 11 / 12 / 13 / 14 / 15 | 秒；只接受这些值 |
| \`resolution\` | \`768P\` | 选这一档就传这个值 |
| \`aspect_ratio\` | 16:9 / 9:16 / 1:1 / 4:3 / 3:4 / 21:9 / adaptive | 画幅 |
| \`images\` | URL 数组，最多 9 个 | 参考图 |
| \`videos\` | URL 数组，最多 3 个 | 参考视频 |
| \`audios\` | URL 数组，最多 3 个 | 参考音频 |
| \`first_image_url\` / \`last_image_url\` | 图片 URL | 首尾帧 |
| — | — | 首尾帧与参考素材二选一，不能同时用。 |

#### 标准 档

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| \`prompt\` *(必填)* | 文本 | 想生成什么 |
| \`seconds\` | 4 / 5 / 6 / 7 / 8 / 9 / 10 / 11 / 12 / 13 / 14 / 15 | 秒；只接受这些值 |
| \`images\` | URL 数组，最多 9 个 | 参考图 |
| \`videos\` | — | 不支持参考视频 |
| \`audios\` | URL 数组，最多 3 个 | 参考音频 |
| \`first_image_url\` / \`last_image_url\` | — | 不支持首尾帧 |

### \`omni\`

Omni 视频 · Google

- 计费：¥2.43 / 条（时长不影响价格）
- 端点：\`POST /v1/videos\` 创建任务 → \`GET /v1/videos/{id}\` 轮询
- 档位：\`1080P\` / \`720p\` —— **不同档位能力不同**，见下

#### 1080P 档

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| \`prompt\` *(必填)* | 文本 | 想生成什么 |
| \`seconds\` | 3 / 4 / 5 / 6 / 7 / 8 / 9 / 10 / 11 / 12 / 13 / 14 / 15 | 秒；只接受这些值 |
| \`resolution\` | \`1080P\` | 选这一档就传这个值 |
| \`aspect_ratio\` | 16:9 / 9:16 / auto | 画幅 |
| \`images\` | URL 数组，最多 10 个 | 参考图 |
| \`videos\` | URL 数组，最多 3 个 | 参考视频 |
| \`audios\` | — | 不支持参考音频 |
| \`first_image_url\` / \`last_image_url\` | 图片 URL | 首尾帧 |
| — | — | 首尾帧与参考素材二选一，不能同时用。 |

#### 720p 档

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| \`prompt\` *(必填)* | 文本 | 想生成什么 |
| \`seconds\` | 3 / 4 / 5 / 6 / 7 / 8 / 9 / 10 / 11 / 12 / 13 / 14 / 15 / 20 / 30 / 40 | 秒；只接受这些值 |
| \`resolution\` | \`720p\` | 选这一档就传这个值 |
| \`aspect_ratio\` | 16:9 / 9:16 / auto | 画幅 |
| \`images\` | URL 数组，最多 10 个 | 参考图 |
| \`videos\` | URL 数组，最多 3 个 | 参考视频 |
| \`audios\` | — | 不支持参考音频 |
| \`first_image_url\` / \`last_image_url\` | 图片 URL | 首尾帧 |
| — | — | 首尾帧与参考素材二选一，不能同时用。 |

### \`seedance-2.0\`

Seedance 2.0 卡脸（9图） · 字节跳动

- 计费：¥8.7 / 条（时长不影响价格）
- 端点：\`POST /v1/videos\` 创建任务 → \`GET /v1/videos/{id}\` 轮询
- 档位：\`1080p\` / \`480p\` / \`720p\` —— **不同档位能力不同**，见下

#### 1080p 档

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| \`prompt\` *(必填)* | 文本 | 想生成什么 |
| \`seconds\` | 4 / 5 / 6 / 7 / 8 / 9 / 10 / 11 / 12 / 13 / 14 / 15 | 秒；只接受这些值 |
| \`resolution\` | \`1080p\` | 选这一档就传这个值 |
| \`aspect_ratio\` | 16:9 / 9:16 / 1:1 / 4:3 / 3:4 / 21:9 | 画幅 |
| \`images\` | URL 数组，最多 5 个 | 参考图 |
| \`videos\` | URL 数组，最多 3 个 | 参考视频 |
| \`audios\` | URL 数组，最多 3 个 | 参考音频 |
| \`first_image_url\` / \`last_image_url\` | — | 不支持首尾帧 |

#### 480p 档

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| \`prompt\` *(必填)* | 文本 | 想生成什么 |
| \`seconds\` | 4 / 5 / 6 / 7 / 8 / 9 / 10 / 11 / 12 / 13 / 14 / 15 | 秒；只接受这些值 |
| \`resolution\` | \`480p\` | 选这一档就传这个值 |
| \`aspect_ratio\` | 16:9 / 9:16 / 1:1 / 4:3 / 3:4 / 21:9 / adaptive | 画幅 |
| \`images\` | URL 数组，最多 9 个 | 参考图 |
| \`videos\` | URL 数组，最多 3 个 | 参考视频 |
| \`audios\` | URL 数组，最多 3 个 | 参考音频 |
| \`first_image_url\` / \`last_image_url\` | 图片 URL | 首尾帧，**必须两个一起给** |
| — | — | 首尾帧与参考素材二选一，不能同时用。 |

#### 720p 档

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| \`prompt\` *(必填)* | 文本 | 想生成什么 |
| \`seconds\` | 4 / 5 / 6 / 7 / 8 / 9 / 10 / 11 / 12 / 13 / 14 / 15 | 秒；只接受这些值 |
| \`resolution\` | \`720p\` | 选这一档就传这个值 |
| \`aspect_ratio\` | 16:9 / 9:16 / 1:1 / 4:3 / 3:4 / 21:9 | 画幅 |
| \`images\` | URL 数组，最多 9 个 | 参考图 |
| \`videos\` | URL 数组，最多 3 个 | 参考视频 |
| \`audios\` | URL 数组，最多 3 个 | 参考音频 |
| \`first_image_url\` / \`last_image_url\` | 图片 URL | 首尾帧 |
| — | — | 首尾帧与参考素材二选一，不能同时用。 |

### \`seedance-2.0-noface\`

Seedance 2.0 不卡脸（9图3音） · 字节跳动

- 计费：¥9.9 / 条（时长不影响价格）
- 端点：\`POST /v1/videos\` 创建任务 → \`GET /v1/videos/{id}\` 轮询
- 档位：\`720p\` / \`1080p\`

#### 720p 档

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| \`prompt\` *(必填)* | 文本 | 想生成什么 |
| \`seconds\` | 4 / 5 / 6 / 7 / 8 / 9 / 10 / 11 / 12 / 13 / 14 / 15 | 秒；只接受这些值 |
| \`resolution\` | \`720p\` | 选这一档就传这个值 |
| \`aspect_ratio\` | 16:9 / 9:16 / 1:1 | 画幅 |
| \`images\` | URL 数组，最多 9 个 | 参考图 |
| \`videos\` | URL 数组，最多 3 个 | 参考视频 |
| \`audios\` | URL 数组，最多 3 个 | 参考音频 |
| \`first_image_url\` / \`last_image_url\` | 图片 URL | 首尾帧 |
| — | — | 首尾帧与参考素材二选一，不能同时用。 |

### \`seedance2.5\`

Seedance 2.5 卡脸（30秒 720p） · 字节跳动

- 计费：¥9 / 条（时长不影响价格）
- 端点：\`POST /v1/videos\` 创建任务 → \`GET /v1/videos/{id}\` 轮询
- 档位：\`720p\` / \`4K\`

#### 720p 档

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| \`prompt\` *(必填)* | 文本 | 想生成什么 |
| \`seconds\` | 4 / 5 / 6 / 7 / 8 / 9 / 10 / 11 / 12 / 13 / 14 / 15 / 16 / 17 / 18 / 19 / 20 / 21 / 22 / 23 / 24 / 25 / 26 / 27 / 28 / 29 / 30 | 秒；只接受这些值 |
| \`resolution\` | \`720p\` | 选这一档就传这个值 |
| \`aspect_ratio\` | 16:9 / 9:16 / 1:1 | 画幅 |
| \`images\` | URL 数组，最多 30 个 | 参考图 |
| \`videos\` | URL 数组，最多 10 个 | 参考视频 |
| \`audios\` | URL 数组，最多 10 个 | 参考音频 |
| \`first_image_url\` / \`last_image_url\` | 图片 URL | 首尾帧 |

#### 4K 档

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| \`prompt\` *(必填)* | 文本 | 想生成什么 |
| \`seconds\` | 4 / 5 / 6 / 7 / 8 / 9 / 10 / 11 / 12 / 13 / 14 / 15 / 16 / 17 / 18 / 19 / 20 / 21 / 22 / 23 / 24 / 25 / 26 / 27 / 28 / 29 / 30 | 秒；只接受这些值 |
| \`resolution\` | \`4K\` | 选这一档就传这个值 |
| \`aspect_ratio\` | 16:9 / 9:16 | 画幅 |
| \`images\` | URL 数组，最多 30 个 | 参考图 |
| \`videos\` | URL 数组，最多 10 个 | 参考视频 |
| \`audios\` | URL 数组，最多 10 个 | 参考音频 |
| \`first_image_url\` / \`last_image_url\` | — | 不支持首尾帧 |

### \`seedance2.5-noface\`

Seedance 2.5 不卡脸（720p 多模态） · 字节跳动

- 计费：¥12 / 条（时长不影响价格）
- 端点：\`POST /v1/videos\` 创建任务 → \`GET /v1/videos/{id}\` 轮询
- 档位：\`720P\`

#### 720P 档

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| \`prompt\` *(必填)* | 文本 | 想生成什么 |
| \`seconds\` | 4 / 5 / 6 / 7 / 8 / 9 / 10 / 11 / 12 / 13 / 14 / 15 / 16 / 17 / 18 / 19 / 20 / 21 / 22 / 23 / 24 / 25 / 26 / 27 / 28 / 29 / 30 | 秒；只接受这些值 |
| \`resolution\` | \`720P\` | 选这一档就传这个值 |
| \`aspect_ratio\` | 16:9 / 9:16 | 画幅 |
| \`images\` | URL 数组，最多 30 个 | 参考图 |
| \`videos\` | URL 数组，最多 10 个 | 参考视频 |
| \`audios\` | URL 数组，最多 10 个 | 参考音频 |
| \`first_image_url\` / \`last_image_url\` | — | 不支持首尾帧 |
`;

const SAMPLE_VIDEO_API_MODELS_TXT = `
# 星算AI · 当前可调用模型

## Claude Opus 5
- 模型 ID（调用时填这个）：claude-opus-5
- 模型家族：Anthropic
- 能力：文本、流式
- 可用性：可用

## Seedance 2.0 不卡脸（9图3音）
- 模型 ID（调用时填这个）：seedance-2.0-noface
- 模型家族：字节跳动
- 能力：视频生成
- 单次价格：¥9.9 / 次
- 可用性：可用

## Seedance 2.0 迷你
- 模型 ID（调用时填这个）：seedance-2.0-mini
- 模型家族：字节跳动
- 能力：视频生成
- 单次价格：¥2.9 / 次
- 可用性：可用

---
生成时间：2026-12-14T00:00:00.000Z
`;

function runCli(cwd, args) {
  return spawnSync(process.execPath, [path.join(cwd, "scripts", "video.mjs"), ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, XSAI_VIDEO_STATE_DIR: path.join(os.tmpdir(), "xsai-video-test-no-state") }
  });
}

test("含空格和中文的安装路径下 CLI 仍然会执行", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xsai video 技能-"));
  try {
    for (const part of ["scripts", "runtime", "references"]) {
      fs.cpSync(path.join(ROOT, part), path.join(dir, part), { recursive: true });
    }
    const result = runCli(dir, ["help"]);
    assert.equal(result.status, 0, `期望退出码 0，得到 ${result.status}；stderr=${result.stderr}`);
    assert.notEqual(result.stdout.trim(), "", "stdout 为空说明入口守卫没命中，main() 根本没跑");
    assert.match(result.stdout, /xsai-video auth\|models\|capabilities\|create/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("普通路径下 CLI 也要正常输出（防止修复矫枉过正）", () => {
  const result = runCli(ROOT, ["help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /xsai-video auth\|models\|capabilities\|create/);
});

test("--confirm-spend=false / --wait=false / --audio=false 必须真的等于 false", () => {
  assert.equal(parseVideoArgs(["create", "--confirm-spend=false"])["confirm-spend"], false);
  assert.equal(parseVideoArgs(["create", "--confirm-spend=0"])["confirm-spend"], false);
  assert.equal(parseVideoArgs(["create", "--confirm-spend=no"])["confirm-spend"], false);
  assert.equal(parseVideoArgs(["create", "--confirm-spend=off"])["confirm-spend"], false);
  assert.equal(parseVideoArgs(["create", "--audio=false"]).audio, false);
  assert.equal(parseVideoArgs(["--wait=false"]).wait, false);
  assert.equal(parseVideoArgs(["--wait"]).wait, true);
  assert.equal(parseVideoArgs(["--table"]).format, "table");
});

test("--confirm-spend=true 和裸写 --confirm-spend 都是 true", () => {
  assert.equal(parseVideoArgs(["create", "--confirm-spend=true"])["confirm-spend"], true);
  assert.equal(parseVideoArgs(["create", "--confirm-spend"])["confirm-spend"], true);
  assert.equal(parseVideoArgs(["create", "--confirm-spend", "true"])["confirm-spend"], true);
});

test("布尔标志给非布尔值要报错，不能悄悄当 true", () => {
  assert.throws(() => parseVideoArgs(["create", "--confirm-spend=maybe"]), (error) => error.code === "invalid_request");
  assert.throws(() => parseVideoArgs(["create", "--audio=maybe"]), (error) => error.code === "invalid_request");
});

test("--confirm-spend=false 不能绕过长视频费用确认", () => {
  const args = parseVideoArgs(["create", "--prompt", "x", "--duration", "60", "--confirm-spend=false"]);
  assert.throws(() => buildVideoRequest(args, { profiles: [] }), (error) => error.code === "spend_confirmation_required");
});

test("duration 与 seconds 必须是大于 0 的整数秒，且两者冲突时报错", () => {
  for (const value of ["abc", "-5", "0", "8.5", ""]) {
    assert.throws(
      () => buildVideoRequest({ prompt: "x", duration: value, "confirm-spend": true }, { profiles: [] }),
      (error) => error.code === "invalid_request",
      `duration=${JSON.stringify(value)} 应该被本地拒绝`
    );
    assert.throws(
      () => buildVideoRequest({ prompt: "x", seconds: value, "confirm-spend": true }, { profiles: [] }),
      (error) => error.code === "invalid_request"
    );
  }
  assert.throws(
    () => buildVideoRequest({ prompt: "x", seconds: "5", duration: "8" }, { profiles: [] }),
    (error) => error.code === "invalid_request"
  );
});

test("duration / seconds 合法值和缺省值都通过且不污染 prompt", async () => {
  const profiles = await readProfiles();
  const r1 = buildVideoRequest({ prompt: "雪地奔跑", model: "seedance2.5" }, { profiles });
  assert.equal(r1.duration, undefined);
  assert.equal(r1.seconds, 8);
  assert.equal(r1.prompt, "雪地奔跑");
  assert.doesNotMatch(r1.prompt, /模型专用制作约束/);

  const r2 = buildVideoRequest({ prompt: "x", seconds: "15", "confirm-spend": true }, { profiles });
  assert.equal(r2.seconds, 15);
  assert.equal(r2.duration, undefined);
});

test("轮询超时返回 job_id 和 resume_command，方便原任务续查", async () => {
  await assert.rejects(
    watchStatuses({
      jobId: "job_123",
      timeoutMs: 0,
      initialDelayMs: 0,
      fetchStatus: async () => ({ status: "processing" })
    }),
    (error) => {
      assert.equal(error.code, "timeout");
      assert.equal(error.jobId, "job_123");
      assert.equal(error.resumeCommand, "node scripts/video.mjs watch job_123");
      return true;
    }
  );
});

test("轮询命中终态就立刻返回，不再继续查", async () => {
  let polls = 0;
  const status = await watchStatuses({
    jobId: "job_ok",
    timeoutMs: 5_000,
    initialDelayMs: 0,
    sleep: async () => {},
    fetchStatus: async () => { polls += 1; return { status: "succeeded", url: "https://x/y.mp4" }; }
  });
  assert.equal(status.status, "succeeded");
  assert.equal(polls, 1);
});

test("自动档使用真实首选模型，手动档保持指定值", () => {
  const prompt = "fixture";
  assert.equal(buildVideoRequest({ prompt, model: "auto" }).model, buildVideoRequest({ prompt }).model);
  assert.notEqual(buildVideoRequest({ prompt, model: "auto" }).model, "auto");
  assert.equal(buildVideoRequest({ prompt, model: "manual" }).model, "manual");
});

test("主站视频分档解析、过滤聊天模型、家族兜底与实时动态路由", async () => {
  const profiles = await readProfiles();
  const refDoc = parseModelApiReference(SAMPLE_VIDEO_REFERENCE_TXT);
  const apiDoc = parseApiModelsText(SAMPLE_VIDEO_API_MODELS_TXT);

  const catalog = mergeMediaCatalog({
    mediaType: "video",
    relayCapabilities: {
      data: [
        { id: "minimax-h3", available: true },
        { id: "omni", available: true },
        { id: "seedance-2.0", available: true },
        { id: "seedance2.5", available: true },
        { id: "seedance2.5-noface", available: true },
        { id: "seedance-3.0-noface", available: true },
        { id: "brandnew-video-x", available: true }
      ]
    },
    relayModels: {
      data: [
        { id: "claude-opus-5", owned_by: "anthropic" },
        { id: "seedance-2.0-noface", owned_by: "bytedance" },
        { id: "seedance-2.0-mini", owned_by: "bytedance" }
      ]
    },
    apiModelsDoc: apiDoc,
    apiReferenceDoc: refDoc,
    profileDoc: profiles
  });

  const ids = catalog.models.map((m) => m.id);
  assert.ok(!ids.includes("claude-opus-5"), "聊天模型绝不能混入视频目录");
  assert.equal(resolveModelProfile("seedance-3.0-noface", profiles).match, "family_fallback");
  assert.equal(resolveModelProfile("seedance-3.0-noface", profiles).profile.routing_signals.supports_real_human_face, true);
  assert.equal(resolveModelProfile("brandnew-video-x", profiles).match, "live_only");

  // 1. 传音频排除不支持音频的 omni
  const audioPick = chooseVideoModel({
    prompt: "科普动画带配音",
    audioCount: 1,
    availableModels: catalog.models,
    profiles
  });
  assert.notEqual(audioPick.model, "omni");

  // 2. 25 秒长视频自动排除 15s 模型与只支持 20/30/40 的 omni，选中 seedance2.5
  const sec25Pick = chooseVideoModel({
    prompt: "连续长镜头",
    duration: 25,
    availableModels: catalog.models,
    profiles
  });
  assert.equal(sec25Pick.model, "seedance2.5");

  // 3. 40 秒视频命中唯一支持的 omni
  const sec40Pick = chooseVideoModel({
    prompt: "超长延时摄影",
    duration: 40,
    availableModels: catalog.models,
    profiles
  });
  assert.equal(sec40Pick.model, "omni");

  // 4. 带首尾帧排除全档位不支持首尾帧的 seedance2.5-noface
  const flfPick = chooseVideoModel({
    prompt: "真人照片首尾帧过渡",
    imageCount: 0,
    hasFirstLastFrame: true,
    availableModels: catalog.models,
    profiles
  });
  assert.notEqual(flfPick.model, "seedance2.5-noface");
  assert.equal(flfPick.model, "seedance-2.0-noface");

  // 5. 真人参考无首尾帧且超 15 秒选 seedance2.5-noface
  const realFaceLongPick = chooseVideoModel({
    prompt: "真人主播口播长镜头",
    imageCount: 1,
    duration: 20,
    availableModels: catalog.models,
    profiles
  });
  assert.equal(realFaceLongPick.model, "seedance2.5-noface");

  // 6. 对白微表情选 minimax-h3
  const actingPick = chooseVideoModel({
    prompt: "人物近景微表情微笑并说一段对白",
    availableModels: catalog.models,
    profiles
  });
  assert.equal(actingPick.model, "minimax-h3");

  // 7. 低成本草稿优先 omni 或 mini
  const draftPick = chooseVideoModel({
    prompt: "低价草稿试看运镜",
    availableModels: catalog.models,
    profiles
  });
  assert.ok(["omni", "seedance-2.0-mini"].includes(draftPick.model));

  const tableText = formatCapabilitiesTable(catalog);
  assert.match(tableText, /星算实时视频模型与参数接口表/);
  assert.match(tableText, /720P/);
});

test("分档参数前置校验与分辨率大小写自动规范", async () => {
  const profiles = await readProfiles();
  const refDoc = parseModelApiReference(SAMPLE_VIDEO_REFERENCE_TXT);
  const catalog = mergeMediaCatalog({ mediaType: "video", apiReferenceDoc: refDoc, profileDoc: profiles });

  // 1. 720p 自动规范为 seedance2.5-noface 要求的 720P
  const normalizedReq = buildVideoRequest(
    { prompt: "真人展示", model: "seedance2.5-noface", resolution: "720p" },
    { profiles, availableModels: catalog.models }
  );
  assert.equal(normalizedReq.resolution, "720P");

  // 2. omni 1080p -> 1080P；30s 未传 resolution 时自动选 720p
  const omni1080 = buildVideoRequest(
    { prompt: "航拍", model: "omni", resolution: "1080p" },
    { profiles, availableModels: catalog.models }
  );
  assert.equal(omni1080.resolution, "1080P");

  const omni30s = buildVideoRequest(
    { prompt: "航拍", model: "omni", seconds: 30, "confirm-spend": true },
    { profiles, availableModels: catalog.models }
  );
  assert.equal(omni30s.resolution, "720p");

  // 3. seedance2.5-noface 传首尾帧被本地拒绝
  assert.throws(
    () => buildVideoRequest(
      { prompt: "x", model: "seedance2.5-noface", "first-frame": "a.png" },
      { profiles, availableModels: catalog.models }
    ),
    (error) => error.code === "invalid_request"
  );

  // 4. seedance-2.0 1080p 档不支持首尾帧，480p 档单传首帧缺少尾帧被拒绝
  assert.throws(
    () => buildVideoRequest(
      { prompt: "x", model: "seedance-2.0", resolution: "1080p", "first-frame": "a.png", "last-frame": "b.png" },
      { profiles, availableModels: catalog.models }
    ),
    (error) => error.code === "invalid_request"
  );
  assert.throws(
    () => buildVideoRequest(
      { prompt: "x", model: "seedance-2.0", resolution: "480p", "first-frame": "a.png" },
      { profiles, availableModels: catalog.models }
    ),
    (error) => error.code === "invalid_request"
  );

  // 5. omni 传参考音频 audios 被本地拒绝
  assert.throws(
    () => buildVideoRequest(
      { prompt: "x", model: "omni", audios: "voice.wav" },
      { profiles, availableModels: catalog.models }
    ),
    (error) => error.code === "invalid_request"
  );

  // 6. 首尾帧与参考素材互斥被本地拒绝
  assert.throws(
    () => buildVideoRequest(
      { prompt: "x", model: "seedance-2.0", resolution: "720p", "first-frame": "a.png", images: "ref.png" },
      { profiles, availableModels: catalog.models }
    ),
    (error) => error.code === "invalid_request"
  );

  // 7. minimax-h3 省略 resolution 且传首尾帧时自动选兼容的 768P 档
  const minimaxFlf = buildVideoRequest(
    { prompt: "x", model: "minimax-h3", "first-frame": "a.png", "last-frame": "b.png" },
    { profiles, availableModels: catalog.models }
  );
  assert.equal(minimaxFlf.resolution, "768P");
});

test("capabilities --public --format table 无需登录即可渲染分档参数矩阵", async () => {
  const mockFetch = async (url) => {
    const href = String(url);
    if (href.endsWith("/model-api-reference.txt")) return new Response(SAMPLE_VIDEO_REFERENCE_TXT, { status: 200 });
    if (href.endsWith("/api-models.txt")) return new Response(SAMPLE_VIDEO_API_MODELS_TXT, { status: 200 });
    throw new Error(`unexpected url: ${href}`);
  };
  const result = await main(["capabilities", "--public", "--format", "table"], mockFetch);
  assert.equal(typeof result._rawText, "string");
  assert.match(result._rawText, /seedance2\.5-noface/);
  assert.match(result._rawText, /720P/);
});

test("create 自动模式拉取实时能力并提交干净请求与幂等键", async () => {
  const tempStateDir = fs.mkdtempSync(path.join(os.tmpdir(), "xsai-video-mock-state-"));
  const prevEnv = process.env.XSAI_VIDEO_STATE_DIR;
  process.env.XSAI_VIDEO_STATE_DIR = tempStateDir;
  fs.writeFileSync(
    path.join(tempStateDir, "auth.json"),
    JSON.stringify({
      auth_base_url: "https://xsai5.xyz",
      base_url: "https://api.xsai5.xyz",
      refresh_token: "rt_vid_123",
      scopes: ["media.list_models", "media.read_capabilities", "media.generate"]
    })
  );

  const submitted = [];
  const mockFetch = async (url, init = {}) => {
    const href = String(url);
    if (href.endsWith("/api/external/v1/device/token")) {
      return new Response(JSON.stringify({ access_token: "at_vid_123", refresh_token: "rt_vid_456", expires_in: 3600 }), { status: 200 });
    }
    if (href.endsWith("/v1/videos/capabilities")) {
      return new Response(JSON.stringify({ data: [{ id: "minimax-h3", available: true }, { id: "seedance2.5", available: true }] }), { status: 200 });
    }
    if (href.endsWith("/v1/models")) {
      return new Response(JSON.stringify({ data: [{ id: "minimax-h3" }, { id: "seedance2.5" }] }), { status: 200 });
    }
    if (href.endsWith("/model-api-reference.txt")) return new Response(SAMPLE_VIDEO_REFERENCE_TXT, { status: 200 });
    if (href.endsWith("/api-models.txt")) return new Response(SAMPLE_VIDEO_API_MODELS_TXT, { status: 200 });
    if (href.endsWith("/v1/videos")) {
      submitted.push({ headers: init.headers, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ id: "vid_job_999", status: "queued" }), { status: 200 });
    }
    throw new Error(`unexpected url: ${href}`);
  };

  try {
    const res = await main(["create", "--prompt", "人物近景微表情与对白", "--seconds", "6", "--audio=false"], mockFetch);
    assert.equal(res.id, "vid_job_999");
    assert.equal(submitted[0].body.model, "minimax-h3");
    assert.equal(submitted[0].body.seconds, 6);
    assert.equal(submitted[0].body.generate_audio, false);
    assert.equal(submitted[0].body.audio, undefined);
    assert.equal(submitted[0].body.duration, undefined);
    assert.equal(submitted[0].body.prompt, "人物近景微表情与对白");
    assert.doesNotMatch(submitted[0].body.prompt, /模型专用制作约束/);
    assert.equal(submitted[0].headers["x-xsai-media-routing"], "auto");
    assert.ok(submitted[0].headers["Idempotency-Key"]);
  } finally {
    if (prevEnv === undefined) delete process.env.XSAI_VIDEO_STATE_DIR;
    else process.env.XSAI_VIDEO_STATE_DIR = prevEnv;
    fs.rmSync(tempStateDir, { recursive: true, force: true });
  }
});

test("plugin-catalog.json 安装文件清单完整且包含 catalog.mjs、model-profiles.json 与 prompt-playbook.md", () => {
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "plugin-catalog.json"), "utf8"));
  const files = catalog?.install_payload?.files || [];
  assert.ok(files.includes("runtime/catalog.mjs"), "install_payload.files 必须包含 runtime/catalog.mjs");
  assert.ok(files.includes("references/model-profiles.json"));
  assert.ok(files.includes("references/prompt-playbook.md"));
  for (const rel of files) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `清单文件缺失: ${rel}`);
  }
});
