// 这些用例锁住三个曾经真实踩过的坑。全部只读：不发网络请求、不触发扣费、
// 不读取真实授权状态（需要 state 的调用一律注入假的 fetch 或干脆不调）。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import {
  buildVideoRequest,
  parseVideoArgs,
  watchStatuses
} from "../scripts/video.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function runCli(cwd, args) {
  return spawnSync(process.execPath, [path.join(cwd, "scripts", "video.mjs"), ...args], {
    cwd,
    encoding: "utf8",
    // 指向一个不存在的状态目录，确保用例永远不会碰到真实凭据。
    env: { ...process.env, XSAI_VIDEO_STATE_DIR: path.join(os.tmpdir(), "xsai-video-test-no-state") }
  });
}

// ---------------------------------------------------------------------------
// 坑 1：入口判断写成 `file://${process.argv[1]}`
//
// 含空格或中文的路径下 import.meta.url 是百分号编码的，永远不等于裸路径；
// Windows 上更是 `file:///C:/...` vs `C:\...`。症状是 main() 一行不执行、
// 退出码仍然是 0 —— 技能「静默失效」，最难查的一类 bug。
// ---------------------------------------------------------------------------
test("含空格和中文的安装路径下 CLI 仍然会执行", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xsai video 技能-"));
  try {
    for (const part of ["scripts", "runtime", "references"]) {
      fs.cpSync(path.join(ROOT, part), path.join(dir, part), { recursive: true });
    }
    const result = runCli(dir, ["help"]);
    assert.equal(result.status, 0, `期望退出码 0，得到 ${result.status}；stderr=${result.stderr}`);
    assert.notEqual(result.stdout.trim(), "", "stdout 为空说明入口守卫没命中，main() 根本没跑");
    assert.match(result.stdout, /xsai-video auth\|models\|create/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("普通路径下 CLI 也要正常输出（防止修复矫枉过正）", () => {
  const result = runCli(ROOT, ["help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /xsai-video auth\|models\|create/);
});

// ---------------------------------------------------------------------------
// 坑 2：`--confirm-spend=false` 被当成真值
//
// 旧实现里 `--x=y` 走通用分支，存进去的是字符串 "false"，在 JS 里是真值。
// 结果是「显式关掉费用确认」反而绕过了确认，`--wait=false` 也反过来触发等待。
// ---------------------------------------------------------------------------
test("--confirm-spend=false 必须真的等于 false", () => {
  assert.equal(parseVideoArgs(["create", "--confirm-spend=false"])["confirm-spend"], false);
  assert.equal(parseVideoArgs(["create", "--confirm-spend=0"])["confirm-spend"], false);
  assert.equal(parseVideoArgs(["create", "--confirm-spend=no"])["confirm-spend"], false);
  assert.equal(parseVideoArgs(["create", "--confirm-spend=off"])["confirm-spend"], false);
});

test("--confirm-spend=true 和裸写 --confirm-spend 都是 true", () => {
  assert.equal(parseVideoArgs(["create", "--confirm-spend=true"])["confirm-spend"], true);
  assert.equal(parseVideoArgs(["create", "--confirm-spend"])["confirm-spend"], true);
  assert.equal(parseVideoArgs(["create", "--confirm-spend", "true"])["confirm-spend"], true);
});

test("布尔标志给非布尔值要报错，不能悄悄当 true", () => {
  assert.throws(() => parseVideoArgs(["create", "--confirm-spend=maybe"]), (error) => error.code === "invalid_request");
});

test("--confirm-spend=false 不能绕过长视频费用确认", () => {
  const args = parseVideoArgs(["create", "--prompt", "x", "--duration", "60", "--confirm-spend=false"]);
  assert.throws(() => buildVideoRequest(args, { profiles: [] }), (error) => error.code === "spend_confirmation_required");
});

test("--wait=false 不能让 create 反而进入等待", () => {
  assert.equal(parseVideoArgs(["--wait=false"]).wait, false);
  assert.equal(parseVideoArgs(["--wait"]).wait, true);
});

// ---------------------------------------------------------------------------
// 坑 3：duration / n 缺少整数校验，NaN 会被 JSON 序列化成 null
//
// 服务端收到 null 等于「没填时长」，用户以为自己设了值。张数还直接关系到扣费。
// ---------------------------------------------------------------------------
test("duration 必须是大于 0 的整数秒", () => {
  for (const value of ["abc", "-5", "0", "8.5", ""]) {
    assert.throws(
      () => buildVideoRequest({ prompt: "x", duration: value, "confirm-spend": true }, { profiles: [] }),
      (error) => error.code === "invalid_request",
      `duration=${JSON.stringify(value)} 应该被本地拒绝`
    );
  }
});

test("duration 合法值和缺省值都照常通过", () => {
  assert.equal(buildVideoRequest({ prompt: "x" }, { profiles: [] }).duration, 8);
  assert.equal(buildVideoRequest({ prompt: "x", duration: "8" }, { profiles: [] }).duration, 8);
  assert.equal(buildVideoRequest({ prompt: "x", duration: 60, "confirm-spend": true }, { profiles: [] }).duration, 60);
});

// ---------------------------------------------------------------------------
// 顺带锁住轮询契约：超时不能丢 job_id，必须给出可恢复命令。
// 这是 SKILL.md 明确承诺的行为，也是最容易被后续重构改坏的地方。
// ---------------------------------------------------------------------------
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
