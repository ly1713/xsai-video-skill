#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createExternalSkillRuntime } from "../runtime/runtime.mjs";

const CLIENT_ID = "xsai-external-skills";
const CONSUMER_CLIENT_ID = "xsai-video-skill";
const BASE_URL = process.env.XSAI_VIDEO_BASE_URL || "https://api.xsai5.xyz";
const AUTH_BASE_URL = process.env.XSAI_VIDEO_AUTH_BASE_URL || "https://xsai5.xyz";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROFILE_PATH = path.join(ROOT, "references", "model-profiles.json");
const DEFAULT_SCOPES = ["media.list_models", "media.read_capabilities"];
// 该技能真正要用到的全部权限(见 SKILL.md 的 auth login 示例),不带 --scope 时按这个申请。
const EXECUTION_SCOPES = ["media.generate", "media.jobs.read", "media.jobs.cancel", "media.files.upload", "media.files.download"];
const FULL_SCOPES = [...DEFAULT_SCOPES, ...EXECUTION_SCOPES];
const runtime = createExternalSkillRuntime({
  clientId: CLIENT_ID,
  consumerClientId: CONSUMER_CLIENT_ID,
  defaultBaseUrl: BASE_URL,
  defaultAuthBaseUrl: AUTH_BASE_URL,
  // 安装器写下的「客户端当时连的那对地址」就在技能根目录里。授权状态目录按这对
  // 地址命名，缺了它，开发实例里客户端写进的授权技能永远找不到。
  configDir: ROOT,
  stateEnv: "XSAI_VIDEO_STATE_DIR",
  stateName: "xsai",
  defaultScopes: FULL_SCOPES
});
const { readState, removeState, tokenFromRefresh, apiRequest, authorizedRequest, downloadFile, login } = runtime;
const MAX_REFERENCE_BYTES = Object.freeze({ image: 20 * 1024 * 1024, video: 200 * 1024 * 1024, audio: 50 * 1024 * 1024 });
const MIME_BY_EXTENSION = Object.freeze({
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
  ".aac": "audio/aac", ".m4a": "audio/x-m4a", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav"
});
const BOOLEAN_FLAGS = new Set(["confirm-spend", "wait"]);
// `--confirm-spend=false` 必须真的等于 false。以前这一支被 `--x=y` 的通用分支吃掉，
// 存进 args 的是字符串 "false" —— 在 JS 里是真值，于是「关掉费用确认」的写法反而
// 绕过了确认，`--wait=false` 也会反过来触发 --wait。布尔标志只认这几种写法。
const FALSE_LITERALS = new Set(["false", "0", "no", "off"]);
const TRUE_LITERALS = new Set(["true", "1", "yes", "on"]);
function booleanValue(raw, flag) {
  const text = String(raw).trim().toLowerCase();
  if (TRUE_LITERALS.has(text)) return true;
  if (FALSE_LITERALS.has(text)) return false;
  throw Object.assign(new Error(`--${flag} 只接受 true/false，收到 ${JSON.stringify(raw)}`), { code: "invalid_request" });
}
function parseVideoArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = String(argv[i]);
    if (!token.startsWith("--")) { args._.push(token); continue; }
    const body = token.slice(2); const equal = body.indexOf("=");
    const name = equal >= 0 ? body.slice(0, equal) : body;
    if (BOOLEAN_FLAGS.has(name)) {
      if (equal >= 0) { args[name] = booleanValue(body.slice(equal + 1), name); continue; }
      const next = argv[i + 1] === undefined ? undefined : String(argv[i + 1]).trim().toLowerCase();
      if (next !== undefined && (TRUE_LITERALS.has(next) || FALSE_LITERALS.has(next))) {
        args[name] = booleanValue(argv[++i], name); continue;
      }
      args[name] = true; continue;
    }
    if (equal >= 0) { args[name] = body.slice(equal + 1); continue; }
    args[name] = argv[i + 1] && !String(argv[i + 1]).startsWith("--") ? argv[++i] : true;
  }
  args.command = args._[0] || "help"; args.subcommand = args._[1] || ""; return args;
}
function chooseVideoModel({ prompt = "", model = "" } = {}) {
  if (model && model !== "auto") return { model: String(model), reason: "用户指定模型" };
  const text = String(prompt);
  if (/(首帧|尾帧|分镜|转场|storyboard|first.?frame|last.?frame)/i.test(text)) return { model: "seedance-2.0", reason: "任务强调分镜或首尾帧" };
  if (/(对白|台词|环境声|音效|dialogue|sound|voice)/i.test(text)) return { model: "minimax-h3", reason: "任务强调对白或声音" };
  return { model: "seedance2.5", reason: "任务适合时间线和镜头节奏控制" };
}
function profileFor(profiles, model) { return profiles.find((item) => item.model_id === model) || null; }
function buildVideoRequest(args, { profiles = [] } = {}) {
  const prompt = String(args.prompt || "").trim(); if (!prompt) throw Object.assign(new Error("缺少 --prompt"), { code: "invalid_request" });
  if (["api-key", "api_key", "provider-id", "channel-id", "group-id"].some((key) => Object.hasOwn(args, key))) throw Object.assign(new Error("外部 Skill 不接受内部凭据或路由参数"), { code: "unsupported_option" });
  // duration 以前只做 Math.max(1, Number(...))：传 "abc" 得到 NaN 并被 JSON 序列化成
  // null（服务端看到的是「没填时长」），传 8.5 原样发出去，传 -5 被悄悄夹成 1 ——
  // 三种都该在本地就报错，而不是让用户以为设置生效了。
  const rawDuration = args.duration === undefined || args.duration === true ? 8 : args.duration;
  const duration = Number(rawDuration);
  if (!Number.isFinite(duration) || !Number.isInteger(duration) || duration < 1) {
    throw Object.assign(new Error(`--duration 必须是大于 0 的整数秒，收到 ${JSON.stringify(args.duration)}`), { code: "invalid_request" });
  }
  if (duration > 8 && !args["confirm-spend"]) throw Object.assign(new Error("长视频需要明确费用确认"), { code: "spend_confirmation_required" });
  const choice = chooseVideoModel({ prompt, model: args.model }); const profile = profileFor(profiles, choice.model);
  const strategy = profile?.prompt_strategy ? `\n\n模型专用制作约束：${profile.prompt_strategy}` : "";
  const body = { model: choice.model, prompt: `${prompt}${strategy}`, duration };
  for (const key of ["aspect_ratio", "resolution", "audio", "first_frame_url", "last_frame_url", "images", "videos", "audios"]) if (args[key] !== undefined) body[key] = args[key];
  return { ...body, _meta: { choice, profile: profile ? { model_id: profile.model_id, prompt_strategy: profile.prompt_strategy } : null } };
}
function normalizeVideoError(error) {
  const code = String(error?.code || "video_request_failed").replace(/[^a-z0-9_\-]/gi, "_").slice(0, 64);
  const fatalAuthCodes = new Set(["invalid_grant", "invalid_client", "access_denied", "expired_token", "unauthorized", "auth_recovery_required"]);
  const result = code === "auth_required"
    ? { code, message: "未登录星算账户。请运行 node scripts/video.mjs auth login 完成设备授权后重试" }
    : fatalAuthCodes.has(code)
      ? { code: "auth_recovery_required", message: "星算授权已失效，请运行 node scripts/video.mjs auth login 重新授权" }
      : { code, message: "视频服务暂时不可用，请稍后重试。" };
  if (result.code !== "auth_required" && result.code !== "auth_recovery_required") {
    const known = new Set(["auth_busy", "authorization_pending", "invalid_request", "invalid_scope", "scope_required", "spend_confirmation_required", "unsupported_option", "model_unavailable", "not_found", "timeout"]);
    result.message = known.has(code) ? String(error.message || "请求失败") : result.message;
  }
  if (error?.jobId) result.job_id = String(error.jobId);
  if (error?.resumeCommand) result.resume_command = String(error.resumeCommand);
  return result;
}
async function readProfiles() { try { return Object.entries(JSON.parse(await fs.readFile(PROFILE_PATH, "utf8"))).map(([model_id, value]) => ({ model_id, ...value })); } catch { return []; } }
function listReferenceValues(value) {
  if (value === undefined || value === null || value === "") return [];
  if (Array.isArray(value)) return value.flatMap((item) => listReferenceValues(item));
  const raw = String(value).trim();
  if (raw.startsWith("[")) {
    try { return listReferenceValues(JSON.parse(raw)); } catch { throw Object.assign(new Error("素材参数必须是逗号分隔路径或 JSON 数组"), { code: "invalid_request" }); }
  }
  return raw.split(",").map((item) => item.trim()).filter(Boolean);
}
function isRelayFileId(value) { return /^file_[a-z0-9_-]{8,80}$/i.test(String(value || "")); }
async function uploadReference(value, family, token, fetchImpl = globalThis.fetch) {
  if (isRelayFileId(value)) return value;
  if (/^https?:\/\//i.test(String(value || ""))) throw Object.assign(new Error("素材只支持本地文件或 relay file_id"), { code: "invalid_request" });
  const filePath = path.resolve(String(value || ""));
  let stat;
  try { stat = await fs.stat(filePath); } catch { throw Object.assign(new Error("素材文件不可读取"), { code: "invalid_request" }); }
  if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_REFERENCE_BYTES[family]) throw Object.assign(new Error("素材类型或大小不符合要求"), { code: "invalid_request" });
  const extension = path.extname(filePath).toLowerCase(); const mimeType = MIME_BY_EXTENSION[extension];
  if (!mimeType || !mimeType.startsWith(`${family}/`)) throw Object.assign(new Error("素材类型或大小不符合要求"), { code: "invalid_request" });
  const form = new FormData(); form.set("purpose", "video_reference"); form.set("file", new Blob([await fs.readFile(filePath)], { type: mimeType }), path.basename(filePath));
  const response = await apiRequest("/v1/files", { method: "POST", token, body: form, fetchImpl });
  const fileId = String(response?.id || response?.file_id || "").trim();
  if (!isRelayFileId(fileId)) throw Object.assign(new Error("素材上传返回无效 file_id"), { code: "invalid_request" });
  return fileId;
}
async function prepareVideoReferences(args, token, fetchImpl = globalThis.fetch) {
  const request = {};
  const arrayFields = [["images", "image"], ["videos", "video"], ["audios", "audio"]];
  for (const [field, family] of arrayFields) {
    const values = listReferenceValues(args[field] ?? args[family]);
    if (values.length) request[field] = await Promise.all(values.map((value) => uploadReference(value, family, token, fetchImpl)));
  }
  for (const [argName, field] of [["first-frame", "first_image_url"], ["last-frame", "last_image_url"]]) {
    if (args[argName] !== undefined) request[field] = await uploadReference(args[argName], "image", token, fetchImpl);
  }
  return request;
}
async function watchStatuses({ jobId, fetchStatus, timeoutMs = 900_000, initialDelayMs = 30_000, intervalMs = 8_000, maxPolls = 120, maxRetries = 2, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = Date.now, onProgress = () => {} } = {}) {
  const started = now(); let polls = 0; let lastStatus = null;
  const remaining = () => Math.max(0, timeoutMs - (now() - started));
  if (initialDelayMs > 0) {
    const waitMs = Math.min(initialDelayMs, remaining());
    onProgress({ job_id: jobId, status: "waiting", next_poll_seconds: Math.round(waitMs / 1000), polls });
    if (waitMs < initialDelayMs) throw Object.assign(new Error("视频任务轮询超时"), { code: "timeout", jobId, resumeCommand: jobId ? `node scripts/video.mjs watch ${jobId}` : undefined });
    await sleep(waitMs);
  }
  while (remaining() > 0 && polls < maxPolls) {
    let status;
    for (let retry = 0; retry <= maxRetries; retry += 1) {
      try {
        status = await fetchStatus();
        break;
      } catch (error) {
        const transient = Number(error?.status) >= 500 || ["fetch_failed", "network_error", "timeout", "http_408", "http_429", "http_502", "http_503", "http_504"].includes(String(error?.code || ""));
        if (!transient || retry === maxRetries) {
          if (transient) Object.assign(error, { jobId, resumeCommand: jobId ? `node scripts/video.mjs watch ${jobId}` : undefined });
          throw error;
        }
        const retryAfter = Number(error?.retryAfterMs || error?.retry_after_ms || 0);
        const retryWait = Math.min(60_000, Math.max(1_000, retryAfter || 1_000 * (2 ** retry)));
        if (remaining() < retryWait) throw Object.assign(new Error("视频任务轮询超时"), { code: "timeout", jobId, lastStatus, resumeCommand: jobId ? `node scripts/video.mjs watch ${jobId}` : undefined });
        await sleep(retryWait);
      }
    }
    polls += 1;
    lastStatus = status;
    onProgress({ job_id: jobId, status: status?.status || "processing", polls, next_poll_seconds: Math.round((Number(status?.poll_after_seconds || status?.retry_after_seconds || status?.next_poll_after_seconds) || intervalMs / 1000)) });
    if (["succeeded", "failed", "cancelled", "timeout", "submission_unknown"].includes(String(status?.status || "").toLowerCase())) return status;
    const suggested = Number(status?.poll_after_seconds || status?.retry_after_seconds || status?.next_poll_after_seconds);
    const nextDelay = Number.isFinite(suggested) && suggested > 0 ? Math.min(60_000, Math.max(2_000, suggested * 1000)) : intervalMs;
    if (remaining() <= 0) break;
    await sleep(Math.min(nextDelay, remaining()));
  }
  throw Object.assign(new Error("视频任务轮询超时"), { code: "timeout", jobId, lastStatus, resumeCommand: jobId ? `node scripts/video.mjs watch ${jobId}` : undefined });
}
async function downloadJob(jobId, output, fetchImpl = globalThis.fetch) {
  const token = await tokenFromRefresh(await readState(), fetchImpl); const job = await apiRequest(`/v1/videos/${encodeURIComponent(jobId)}`, { token, fetchImpl }); const item = job?.data?.[0];
  if (!item?.url) throw Object.assign(new Error("任务尚未产生可下载结果"), { code: "not_found" });
  const target = await downloadFile(item.url, path.resolve(output || `video-${jobId}.mp4`), { fetchImpl });
  return { job_id: jobId, output: target };
}
async function main(argv = process.argv.slice(2), fetchImpl = globalThis.fetch, watchOptions = {}) {
  const args = parseVideoArgs(argv); if (args.command === "help") return { usage: "xsai-video auth|models|create|status|watch|cancel|download" };
  if (args.command === "auth" && args.subcommand === "login") return login(args, fetchImpl);
  if (args.command === "auth" && args.subcommand === "status") { const state = await readState(); const scopes = Array.isArray(state?.scopes) ? state.scopes : String(state?.scopes || "").split(/\s+/).filter(Boolean); return state ? { status: "configured", scopes, base_url: state.base_url || runtime.baseUrl() } : { status: "signed_out" }; }
  if (args.command === "auth" && args.subcommand === "logout") { await removeState(); return { status: "signed_out" }; }
  const token = await tokenFromRefresh(await readState(), fetchImpl); if (args.command === "models") return apiRequest("/v1/models", { token, fetchImpl });
  if (["status", "job"].includes(args.command)) return apiRequest(`/v1/videos/${encodeURIComponent(args._[1] || "")}`, { token, fetchImpl });
  if (args.command === "cancel") return apiRequest(`/v1/videos/${encodeURIComponent(args._[1] || "")}/cancel`, { method: "POST", token, body: {}, fetchImpl });
  if (args.command === "download") return downloadJob(args._[1], args.output, fetchImpl);
  const profiles = await readProfiles();
  const headers = !args.model || args.model === "auto" ? { "x-xsai-media-routing": "auto" } : {};
  if (args.command === "create") {
    const request = buildVideoRequest(args, { profiles }); delete request._meta;
    Object.assign(request, await prepareVideoReferences(args, token, fetchImpl));
    const capability = await apiRequest(`/v1/videos/capabilities?model=${encodeURIComponent(request.model)}`, { token, fetchImpl });
    if (!Array.isArray(capability?.data) || !capability.data.some((item) => String(item?.id || "") === request.model && item.available !== false)) throw Object.assign(new Error("当前授权下模型不可用"), { code: "model_unavailable" });
    headers["Idempotency-Key"] = crypto.randomUUID();
    const created = await apiRequest("/v1/videos", { method: "POST", token, headers, body: request, fetchImpl });
    if (!args.wait) return created;
    const jobId = created?.id || created?.job_id || created?.request_id;
    if (!jobId) throw Object.assign(new Error("视频任务缺少任务 ID，无法等待"), { code: "submission_unknown" });
    const watched = await watchStatuses({ ...watchOptions, jobId, timeoutMs: Math.max(1, Number(args.timeout || 900)) * 1000, initialDelayMs: Math.max(0, Number(args["initial-delay"] ?? 30)) * 1000, fetchStatus: () => authorizedRequest(`/v1/videos/${encodeURIComponent(jobId)}`, { fetchImpl }) });
    return { ...watched, job_id: jobId };
  }
  if (args.command === "watch") { const jobId = args._[1]; return watchStatuses({ ...watchOptions, jobId, timeoutMs: Math.max(1, Number(args.timeout || 900)) * 1000, initialDelayMs: Math.max(0, Number(args["initial-delay"] ?? 30)) * 1000, fetchStatus: () => authorizedRequest(`/v1/videos/${encodeURIComponent(jobId)}`, { fetchImpl }) }); }
  throw Object.assign(new Error("未知命令"), { code: "invalid_request" });
}
export { buildVideoRequest, chooseVideoModel, main, normalizeVideoError, parseVideoArgs, prepareVideoReferences, uploadReference, watchStatuses, isDirectRun };
// 入口判断必须走 pathToFileURL：`file://${process.argv[1]}` 只在「纯 ASCII、无空格、
// POSIX 绝对路径」下才碰巧成立。含空格或中文时 import.meta.url 是百分号编码的
// (%20)，Windows 上 argv[1] 是 C:\... 而 import.meta.url 是 file:///C:/... ——
// 两种情况都不相等，main() 一行不执行、退出码还是 0，技能表现为「静默失效」。
function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  try { return import.meta.url === pathToFileURL(entry).href; } catch { return false; }
}
if (isDirectRun()) main().then((result) => process.stdout.write(`${JSON.stringify(result)}\n`)).catch((error) => { process.stderr.write(`${JSON.stringify(normalizeVideoError(error))}\n`); process.exitCode = 1; });
