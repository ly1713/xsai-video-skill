#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  PUBLIC_API_MODELS_PATH,
  PUBLIC_MODEL_API_REFERENCE_PATH,
  fetchPublicText,
  formatCapabilitiesTable,
  mergeMediaCatalog,
  parseApiModelsText,
  parseModelApiReference,
  resolveModelProfile
} from "../runtime/catalog.mjs";
import { createExternalSkillRuntime, sanitizeErrorMessage } from "../runtime/runtime.mjs";

const CLIENT_ID = "xsai-external-skills";
const CONSUMER_CLIENT_ID = "xsai-video-skill";
const SKILL_VERSION = "1.6.0";
const SKILL_REPOSITORY = "ly1713/xsai-video-skill";
const BASE_URL = process.env.XSAI_VIDEO_BASE_URL || "https://api.xsai5.xyz";
const AUTH_BASE_URL = process.env.XSAI_VIDEO_AUTH_BASE_URL || "https://xsai5.xyz";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROFILE_PATH = path.join(ROOT, "references", "model-profiles.json");
const DEFAULT_SCOPES = ["media.list_models", "media.read_capabilities"];
const EXECUTION_SCOPES = ["media.generate", "media.jobs.read", "media.jobs.cancel", "media.files.upload", "media.files.download"];
const FULL_SCOPES = [...DEFAULT_SCOPES, ...EXECUTION_SCOPES];
const UPLOAD_TIMEOUT_MS = 120_000;
const CREATE_VIDEO_TIMEOUT_MS = 60_000;

const runtime = createExternalSkillRuntime({
  clientId: CLIENT_ID,
  consumerClientId: CONSUMER_CLIENT_ID,
  cliCommand: "node scripts/video.mjs",
  skillId: "xsai-video-skill",
  skillVersion: SKILL_VERSION,
  skillRepository: SKILL_REPOSITORY,
  defaultBaseUrl: BASE_URL,
  defaultAuthBaseUrl: AUTH_BASE_URL,
  configDir: ROOT,
  stateEnv: "XSAI_VIDEO_STATE_DIR",
  stateName: "xsai",
  defaultScopes: FULL_SCOPES
});
const { readState, tokenFromRefresh, apiRequest, authorizedRequest, downloadFile } = runtime;
const MAX_REFERENCE_BYTES = Object.freeze({ image: 20 * 1024 * 1024, video: 200 * 1024 * 1024, audio: 50 * 1024 * 1024 });
const MIME_BY_EXTENSION = Object.freeze({
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
  ".aac": "audio/aac", ".m4a": "audio/x-m4a", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav"
});
const BOOLEAN_FLAGS = new Set([
  "confirm-spend", "wait", "audio", "generate-audio", "public", "refresh", "table",
  "mute-voice", "prompt-extend", "watermark", "force"
]);
const REPEATED_ARRAY_FLAGS = new Set(["images", "image", "videos", "video", "audios", "extra-param", "extra_param"]);
const FORBIDDEN_OPTION_KEYS = new Set([
  "api-key", "api_key", "provider-id", "provider_id", "channel-id", "channel_id",
  "group-id", "group_id", "__proto__", "prototype", "constructor"
]);

const SAFE_VIDEO_ERROR_CODES = new Set([
  "invalid_request",
  "spend_confirmation_required",
  "unsupported_option",
  "model_unavailable",
  "not_found",
  "timeout",
  "rate_limited",
  "rate_limit_error",
  "insufficient_quota",
  "key_quota_exhausted",
  "moderation_rejected",
  "no_route_available",
  "capacity_unavailable",
  "resolution_unsupported",
  "duration_unsupported",
  "duration_fixed",
  "aspect_ratio_unsupported",
  "reference_kinds_exclusive",
  "reference_over_limit",
  "frames_must_pair",
  "frames_mutex_with_refs",
  "frames_unsupported",
  "frames_last_only_unsupported",
  "last_frame_unsupported",
  "source_video_required",
  "video_control_unsupported",
  "audio_requires_visual",
  "audio_requires_video",
  "route_cost_exceeded",
  "model_not_found",
  "model_not_allowed_for_key",
  "video_reference_count_exceeded",
  "video_reference_combination_conflict",
  "video_fixed_parameter_conflict",
  "video_duration_out_of_range",
  "idempotency_conflict",
  "submission_unknown",
  "invalid_request_error"
]);

const FALSE_LITERALS = new Set(["false", "0", "no", "off"]);
const TRUE_LITERALS = new Set(["true", "1", "yes", "on"]);

function booleanValue(raw, flag) {
  const text = String(raw).trim().toLowerCase();
  if (TRUE_LITERALS.has(text)) return true;
  if (FALSE_LITERALS.has(text)) return false;
  throw Object.assign(new Error(`--${flag} 只接受 true/false，收到 ${JSON.stringify(raw)}`), { code: "invalid_request" });
}

function pushArgValue(args, name, value) {
  if (!REPEATED_ARRAY_FLAGS.has(name) || args[name] === undefined) {
    args[name] = value;
    return;
  }
  if (Array.isArray(args[name])) args[name].push(value);
  else args[name] = [args[name], value];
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
    if (equal >= 0) { pushArgValue(args, name, body.slice(equal + 1)); continue; }
    const value = argv[i + 1] && !String(argv[i + 1]).startsWith("--") ? argv[++i] : true;
    pushArgValue(args, name, value);
  }
  args.command = args._[0] || "help"; args.subcommand = args._[1] || "";
  if (args.table === true && !args.format) args.format = "table";
  return args;
}

function parseExtraParamValue(raw) {
  const text = String(raw ?? "").trim();
  const lower = text.toLowerCase();
  if (lower === "true") return true;
  if (lower === "false") return false;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text)) {
    const num = Number(text);
    if (Number.isFinite(num)) return num;
  }
  if ((text.startsWith("[") && text.endsWith("]")) || (text.startsWith("{") && text.endsWith("}"))) {
    try { return JSON.parse(text); } catch { /* keep string */ }
  }
  return text;
}

function parseExtraParams(rawInput) {
  if (rawInput === undefined || rawInput === null || rawInput === false || rawInput === "") return {};
  const list = Array.isArray(rawInput) ? rawInput : [rawInput];
  const out = {};
  for (const item of list) {
    if (item === true || typeof item !== "string") {
      throw Object.assign(new Error("--extra-param 格式必须是 key=value"), { code: "invalid_request" });
    }
    const eq = item.indexOf("=");
    if (eq <= 0) {
      throw Object.assign(new Error(`--extra-param 格式必须是 key=value，收到 ${JSON.stringify(item)}`), { code: "invalid_request" });
    }
    const key = item.slice(0, eq).trim();
    const val = item.slice(eq + 1);
    if (!key || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(key)) {
      throw Object.assign(new Error(`--extra-param 字段名不合法：${JSON.stringify(key)}`), { code: "invalid_request" });
    }
    if (FORBIDDEN_OPTION_KEYS.has(key.toLowerCase())) {
      throw Object.assign(new Error("外部 Skill 不接受内部凭据或路由参数"), { code: "unsupported_option" });
    }
    out[key] = parseExtraParamValue(val);
  }
  return out;
}

function isPrivateOrLoopbackHost(hostname) {
  const host = String(hostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host === "::1" || host === "0.0.0.0") return true;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return true;
  const m172 = host.match(/^172\.(\d+)\./);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  return false;
}

function parsePreviousVideoUrl(raw) {
  if (raw === undefined || raw === null || raw === false || raw === "") return "";
  if (raw === true) {
    throw Object.assign(new Error("--previous-video 需要提供公网 https:// 视频地址"), { code: "invalid_request", param: "previous_video" });
  }
  let parsed;
  try {
    parsed = new URL(String(raw).trim());
  } catch {
    throw Object.assign(new Error("--previous-video 必须是有效的公网 https:// URL"), { code: "invalid_request", param: "previous_video" });
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || isPrivateOrLoopbackHost(parsed.hostname)) {
    throw Object.assign(new Error("--previous-video 仅允许公网 https:// 地址（拒绝内网/回环/凭据）"), { code: "invalid_request", param: "previous_video" });
  }
  return parsed.href;
}

function resolveProfileCompat(profiles, modelId) {
  if (!modelId || !profiles) return { match: "live_only", profile: null };
  if (Array.isArray(profiles)) {
    const found = profiles.find((item) => item?.model_id === modelId) || null;
    return { match: found ? "exact" : "live_only", profile: found };
  }
  return resolveModelProfile(modelId, profiles);
}

function listReferenceValues(value) {
  if (value === undefined || value === null || value === "" || value === true) return [];
  if (Array.isArray(value)) return value.flatMap((item) => listReferenceValues(item));
  const raw = String(value).trim();
  if (!raw) return [];
  if (raw.startsWith("[")) {
    try { return listReferenceValues(JSON.parse(raw)); } catch { throw Object.assign(new Error("素材参数必须是逗号分隔路径或 JSON 数组"), { code: "invalid_request" }); }
  }
  return raw.split(",").map((item) => item.trim()).filter(Boolean);
}

function extractReferenceSummary(args = {}) {
  const images = listReferenceValues(args.images ?? args.image);
  const videos = listReferenceValues(args.videos ?? args.video);
  const audios = listReferenceValues(args.audios);
  const firstFrameRaw = args["first-frame"] ?? args.first_frame ?? args.first_image_url;
  const lastFrameRaw = args["last-frame"] ?? args.last_frame ?? args.last_image_url;
  const firstFrame = firstFrameRaw !== undefined && firstFrameRaw !== false && firstFrameRaw !== true ? String(firstFrameRaw).trim() : "";
  const lastFrame = lastFrameRaw !== undefined && lastFrameRaw !== false && lastFrameRaw !== true ? String(lastFrameRaw).trim() : "";
  if (firstFrameRaw === true || lastFrameRaw === true) {
    throw Object.assign(new Error("--first-frame / --last-frame 需要提供本地文件路径或 relay file_id"), { code: "invalid_request" });
  }
  return {
    images,
    videos,
    audios,
    firstFrame,
    lastFrame,
    imageCount: images.length,
    videoCount: videos.length,
    audioCount: audios.length,
    hasFirstFrame: Boolean(firstFrame),
    hasLastFrame: Boolean(lastFrame),
    hasFirstLastFrame: Boolean(firstFrame || lastFrame)
  };
}

function parseSecondsAndDuration(args = {}) {
  const hasSeconds = args.seconds !== undefined && args.seconds !== true;
  const hasDuration = args.duration !== undefined && args.duration !== true;
  const parsePositiveInt = (raw, flagName) => {
    if (raw === "" || raw === null) {
      throw Object.assign(new Error(`--${flagName} 必须是大于 0 的整数秒，收到 ${JSON.stringify(raw)}`), { code: "invalid_request" });
    }
    const num = Number(raw);
    if (!Number.isFinite(num) || !Number.isInteger(num) || num < 1) {
      throw Object.assign(new Error(`--${flagName} 必须是大于 0 的整数秒，收到 ${JSON.stringify(raw)}`), { code: "invalid_request" });
    }
    return num;
  };
  const secVal = hasSeconds ? parsePositiveInt(args.seconds, "seconds") : null;
  const durVal = hasDuration ? parsePositiveInt(args.duration, "duration") : null;
  if (secVal !== null && durVal !== null && secVal !== durVal) {
    throw Object.assign(new Error(`--seconds (${secVal}) 与 --duration (${durVal}) 数值冲突，请只传一个或保持一致`), { code: "invalid_request" });
  }
  if (secVal === null && durVal === null) {
    return { seconds: null, explicit: false };
  }
  return { seconds: secVal ?? durVal, explicit: true };
}

function extractVideoControls(args = {}, extraParams = {}) {
  const controls = {};
  const hasGenerateAudio = typeof args["generate-audio"] === "boolean" || typeof args.generate_audio === "boolean";
  if (hasGenerateAudio) {
    controls.generate_audio = typeof args["generate-audio"] === "boolean" ? args["generate-audio"] : args.generate_audio;
  } else if (typeof args.audio === "boolean") {
    controls.generate_audio = args.audio;
  }

  for (const flag of ["mute-voice", "prompt-extend", "watermark"]) {
    const field = flag.replace(/-/g, "_");
    const val = args[flag] ?? args[field];
    if (typeof val === "boolean") controls[field] = val;
  }

  const seedRaw = args.seed;
  if (seedRaw !== undefined && seedRaw !== false && seedRaw !== true && seedRaw !== "") {
    const seed = Number(seedRaw);
    if (!Number.isSafeInteger(seed)) {
      throw Object.assign(new Error(`--seed 必须是整数，收到 ${JSON.stringify(seedRaw)}`), { code: "invalid_request", param: "seed" });
    }
    controls.seed = seed;
  }

  for (const [flag, field] of [
    ["negative-prompt", "negative_prompt"],
    ["camera-movement", "camera_movement"],
    ["style", "style"],
    ["style-preset", "style_preset"],
    ["custom-style", "custom_style"],
    ["skill-preset", "skill_preset"],
    ["custom-skill", "custom_skill"]
  ]) {
    const raw = args[flag] ?? args[field];
    if (raw !== undefined && raw !== false && raw !== true && String(raw).trim() !== "") {
      controls[field] = String(raw).trim();
    }
  }

  const previousVideo = parsePreviousVideoUrl(args["previous-video"] ?? args.previous_video);
  if (previousVideo) controls.previous_video = previousVideo;

  for (const [key, value] of Object.entries(extraParams)) {
    controls[key] = value;
  }

  return controls;
}

function normalizeResolutionKey(value) {
  return String(value || "").trim().toLowerCase();
}

function inputProfileMatches(profile, {
  duration,
  explicitDuration = false,
  aspectRatio = "",
  hasFirstFrame = false,
  hasLastFrame = false,
  imageCount = 0,
  videoCount = 0,
  audioCount = 0,
  requestedControls = []
}) {
  const hasAnyFrame = hasFirstFrame || hasLastFrame;
  const hasRefs = imageCount > 0 || videoCount > 0 || audioCount > 0;
  if (explicitDuration && duration != null && Array.isArray(profile.seconds) && profile.seconds.length && !profile.seconds.includes(duration)) {
    return { ok: false, reason: `该组合不支持 ${duration} 秒，允许值：${profile.seconds.join("/")}` };
  }
  if (aspectRatio && Array.isArray(profile.aspectRatio) && profile.aspectRatio.length
      && !profile.aspectRatio.some((r) => normalizeResolutionKey(r) === normalizeResolutionKey(aspectRatio))) {
    return { ok: false, reason: `该组合不支持画幅 ${aspectRatio}，允许值：${profile.aspectRatio.join("/")}` };
  }
  if (typeof profile.images === "number" && imageCount > profile.images) {
    return { ok: false, reason: `参考图片最多 ${profile.images} 张，当前传入 ${imageCount} 张` };
  }
  if (typeof profile.videos === "number" && videoCount > profile.videos) {
    return { ok: false, reason: `参考视频最多 ${profile.videos} 个，当前传入 ${videoCount} 个` };
  }
  if (typeof profile.audios === "number" && audioCount > profile.audios) {
    return { ok: false, reason: `参考音频最多 ${profile.audios} 个，当前传入 ${audioCount} 个` };
  }
  if (Number(profile.totalItemsMax) > 0 && (imageCount + videoCount + audioCount) > Number(profile.totalItemsMax)) {
    return { ok: false, reason: `参考素材总数最多 ${profile.totalItemsMax} 个，当前传入 ${imageCount + videoCount + audioCount} 个` };
  }
  if (profile.frames === "none" && hasAnyFrame) {
    return { ok: false, reason: "该组合不支持首尾帧" };
  }
  if (profile.frames === "first" && hasLastFrame) {
    return { ok: false, reason: "该组合仅支持首帧，不能传尾帧" };
  }
  if (profile.frames === "pair" && hasAnyFrame && !(hasFirstFrame && hasLastFrame)) {
    return { ok: false, reason: "该组合首尾帧必须成对同时提供（--first-frame 和 --last-frame）" };
  }
  if (profile.mutexWithReferences && hasAnyFrame && hasRefs) {
    return { ok: false, reason: "该组合首尾帧与参考素材（images/videos/audios）二选一，不能同时使用" };
  }
  if (profile.audioRequiresVideo && audioCount > 0 && videoCount === 0) {
    return { ok: false, reason: "该组合使用参考音频时须同时提供至少一段参考视频" };
  }
  if (profile.audioRequiresVisual && audioCount > 0 && imageCount === 0 && videoCount === 0) {
    return { ok: false, reason: "该组合使用参考音频时须同时提供至少一张参考图或一段参考视频" };
  }
  if (Array.isArray(profile.optionalControls) && requestedControls.length) {
    const missing = requestedControls.find((ctrl) => !profile.optionalControls.includes(ctrl));
    if (missing) {
      return { ok: false, reason: `该组合不支持控制参数 ${missing}` };
    }
  }
  return { ok: true };
}

function tierMatchesConstraints(tier, reqCtx) {
  const {
    duration,
    explicitDuration = false,
    resolution,
    aspectRatio = "",
    hasFirstLastFrame,
    hasFirstFrame,
    hasLastFrame,
    imageCount,
    videoCount,
    audioCount,
    requestedControls = []
  } = reqCtx;
  if (resolution && normalizeResolutionKey(tier.resolution || tier.tier) !== normalizeResolutionKey(resolution)) {
    return false;
  }
  if (tier.duration_fixed && explicitDuration) {
    return false;
  }
  if (Array.isArray(tier.input_profiles) && tier.input_profiles.length > 0) {
    return tier.input_profiles.some((p) => inputProfileMatches(p, {
      duration,
      explicitDuration,
      aspectRatio,
      hasFirstFrame: hasFirstFrame || (hasFirstLastFrame && !hasLastFrame),
      hasLastFrame,
      imageCount,
      videoCount,
      audioCount,
      requestedControls
    }).ok);
  }
  if (duration && Array.isArray(tier.allowed_seconds) && tier.allowed_seconds.length && !tier.allowed_seconds.includes(duration)) {
    return false;
  }
  if (aspectRatio && Array.isArray(tier.aspect_ratios) && tier.aspect_ratios.length
      && !tier.aspect_ratios.some((r) => normalizeResolutionKey(r) === normalizeResolutionKey(aspectRatio))) {
    return false;
  }
  const hasRefs = imageCount > 0 || videoCount > 0 || audioCount > 0;
  if (hasFirstLastFrame) {
    if (tier.supports_first_last_frame === false) return false;
    if (tier.first_last_frame_pair_required && !(hasFirstFrame && hasLastFrame)) return false;
    if (hasRefs && tier.mutually_exclusive_with_references) return false;
  }
  if (imageCount > 0 && tier.max_images !== null && imageCount > tier.max_images) return false;
  if (videoCount > 0 && tier.max_videos !== null && videoCount > tier.max_videos) return false;
  if (audioCount > 0 && tier.max_audios !== null && audioCount > tier.max_audios) return false;
  return true;
}

function modelSupportsRequest(candidate, reqCtx) {
  const tiers = Array.isArray(candidate.tiers) ? candidate.tiers : [];
  if (tiers.length > 0) {
    return tiers.some((tier) => tierMatchesConstraints(tier, reqCtx));
  }
  const signals = candidate.profile?.routing_signals || {};
  if (reqCtx.audioCount > 0) {
    if (candidate.supports_audio_reference === false || signals.supports_audio_reference === false) return false;
    if (signals.max_audios !== undefined && reqCtx.audioCount > signals.max_audios) return false;
  }
  if (reqCtx.hasFirstLastFrame) {
    if (candidate.supports_first_last_frame === false || signals.supports_first_last_frame === false) return false;
  }
  if (reqCtx.duration && signals.max_seconds && reqCtx.duration > signals.max_seconds) return false;
  if (reqCtx.imageCount > 0 && signals.max_images !== undefined && reqCtx.imageCount > signals.max_images) return false;
  if (reqCtx.videoCount > 0 && signals.max_videos !== undefined && reqCtx.videoCount > signals.max_videos) return false;
  if (reqCtx.requestedControls?.length && Array.isArray(candidate.optional_controls) && candidate.optional_controls.length) {
    if (reqCtx.requestedControls.some((ctrl) => !candidate.optional_controls.includes(ctrl))) return false;
  }
  return true;
}

function chooseVideoModel({
  prompt = "",
  model = "",
  availableModels = null,
  profiles = null,
  duration = null,
  explicitDuration = false,
  resolution = "",
  aspectRatio = "",
  hasFirstLastFrame = false,
  hasFirstFrame = false,
  hasLastFrame = false,
  imageCount = 0,
  videoCount = 0,
  audioCount = 0,
  requestedControls = []
} = {}) {
  if (model && model !== "auto") return { model: String(model), reason: "用户指定模型" };
  const text = String(prompt || "");
  const lower = text.toLowerCase();

  const wantsNoFace =
    /(不卡脸|真人|人像|人脸|自拍|主播|口播|代言人|肖像|noface|real.?face|real.?person|human.?portrait|selfie)/i.test(lower) &&
    (imageCount > 0 || videoCount > 0 || /(不卡脸|真人|人像|人脸|主播|代言人|noface)/i.test(lower));
  const wantsDraft = /(草稿|测试|试片|预览|低价|便宜|省钱|抽卡|预算|draft|test|preview|cheap|budget|fast)/i.test(lower);
  const wantsDialogueActing = /(对白|台词|口型|演技|微表情|眼神|微笑|环境声|音效|配音|立体声|商品质感|电商|dialogue|speech|lip.?sync|expression|acting|sound|voice)/i.test(lower);
  const wantsKnowledgeOmni = /(科普|教育|物理|科学|实验|40秒|低价4k|改片|换光影|science|explainer|educational|40s)/i.test(lower);
  const wantsStoryboard = hasFirstLastFrame || /(首帧|尾帧|分镜|转场|长镜头|一镜到底|30秒|连续剧情|多角色|storyboard|first.?frame|last.?frame)/i.test(lower);
  const wantsMuseStyle = requestedControls.some((c) => ["camera_movement", "style", "style_preset", "custom_style", "skill_preset", "custom_skill", "mute_voice", "previous_video"].includes(c))
    || (duration && duration > 45);
  const wantsHappyWan = (duration && duration > 30 && duration <= 45) || imageCount > 30;

  if (Array.isArray(availableModels) && availableModels.length > 0) {
    let pool = availableModels
      .map((item) => {
        const id = String(item?.id || item?.model || item?.model_id || "").trim();
        if (!id) return null;
        const resolved = item?.profile ? { match: item.profile_match || "exact", profile: item.profile } : resolveProfileCompat(profiles, id);
        return { ...item, id, profile: resolved.profile, profile_match: resolved.match };
      })
      .filter((item) => item && item.available !== false);

    if (!pool.length) {
      return { model: null, reason: "当前授权下没有可用视频模型" };
    }

    const reqCtx = {
      duration: duration ? Number(duration) : null,
      explicitDuration,
      resolution,
      aspectRatio,
      hasFirstLastFrame,
      hasFirstFrame: hasFirstFrame || (hasFirstLastFrame && !hasLastFrame),
      hasLastFrame,
      imageCount,
      videoCount,
      audioCount,
      requestedControls
    };

    const strictMatches = pool.filter((candidate) => modelSupportsRequest(candidate, reqCtx));
    if (strictMatches.length > 0) {
      pool = strictMatches;
    } else {
      if (audioCount > 0) {
        const audioPool = pool.filter((m) => m.supports_audio_reference !== false && m.profile?.routing_signals?.supports_audio_reference !== false);
        if (audioPool.length) pool = audioPool;
      }
      if (hasFirstLastFrame) {
        const flfPool = pool.filter((m) => m.supports_first_last_frame !== false && m.profile?.routing_signals?.supports_first_last_frame !== false);
        if (flfPool.length) pool = flfPool;
      }
    }

    let best = pool[0];
    let bestScore = -Infinity;
    let bestReason = `从当前实时可用模型中选择 ${best.id}`;

    for (const candidate of pool) {
      const id = candidate.id;
      const signals = candidate.profile?.routing_signals || {};
      let score = Number(signals.tier_rank ?? 50);
      let reason = `从当前实时可用模型中按综合能力选择 ${id}`;

      if (Array.isArray(candidate.tiers) && candidate.tiers.length > 0 && modelSupportsRequest(candidate, reqCtx)) {
        score += 35;
        if (reqCtx.duration && reqCtx.duration > 15 && candidate.tiers.some((t) => Array.isArray(t.allowed_seconds) && t.allowed_seconds.includes(reqCtx.duration))) {
          score += 25;
        }
      }

      if (wantsMuseStyle && /^muse-video/i.test(id)) {
        score += 75;
        reason = `任务使用运镜/风格/续写控制或超长时长，从实时可用模型中选择 ${id}`;
      } else if (wantsHappyWan && /^happywan/i.test(id)) {
        score += 70;
        reason = `任务需要 31–45s 长时长或超多参考图，从实时可用模型中选择 ${id}`;
      } else if (wantsNoFace) {
        if (signals.supports_real_human_face || /noface/i.test(id)) score += 60;
        if (signals.avoid_real_human_face) score -= 40;
        if (hasFirstLastFrame && /seedance[-_]?2\.0[-_]?noface/i.test(id)) score += 25;
        if (!hasFirstLastFrame && duration && duration > 15 && /seedance2\.5[-_]?noface/i.test(id)) score += 25;
        if (wantsDialogueActing && (signals.best_for_dialogue_acting || /^minimax-h/i.test(id))) score += 35;
        reason = `任务涉及真人面部参考或不卡脸要求，从实时可用模型中选择 ${id}`;
      } else if (wantsDraft) {
        if (signals.is_draft_friendly || /(^|[-_])(mini|omni)($|[-_0-9])/i.test(id)) score += 50;
        if (/^omni/i.test(id) && audioCount === 0) score += 25;
        if (/(^|[-_])mini($|[-_0-9])/i.test(id)) score += 22;
        if (/^muse-video-60s/i.test(id) && audioCount === 0) score += 20;
        if (/(^|[-_])fast($|[-_0-9])/i.test(id)) score += 12;
        reason = `任务偏向低成本草稿或快速验证，从实时可用模型中选择 ${id}`;
      } else if (wantsDialogueActing) {
        if (signals.best_for_dialogue_acting || /^minimax-h/i.test(id)) score += 60;
        reason = `任务强调对白口型、人物微表情或原生声音，从实时可用模型中选择 ${id}`;
      } else if (wantsKnowledgeOmni) {
        if (/^omni/i.test(id)) score += 55;
        reason = `任务适合科普逻辑演示或超低价多图迭代，从实时可用模型中选择 ${id}`;
      } else if (wantsStoryboard || (duration && duration > 15) || imageCount > 9 || videoCount > 3) {
        if (/^seedance[-_]?2\.6/i.test(id)) score += 55;
        else if (/^seedance[-_]?2\.5$/i.test(id)) score += 50;
        else if (/^happywan/i.test(id) && videoCount === 0) score += 38;
        else if (/^muse-video-60s/i.test(id) && audioCount === 0 && duration && duration > 30) score += 45;
        else if (/^seedance[-_]?2\.0$/i.test(id)) score += 35;
        else if (/^seedance/i.test(id)) score += 25;
        else if (/^minimax-h/i.test(id)) score += 20;
        reason = `任务强调分镜、长时长、首尾帧或多参考素材控制，从实时可用模型中选择 ${id}`;
      } else {
        if (/^seedance[-_]?2\.6/i.test(id)) score += 38;
        else if (/^seedance[-_]?2\.5$/i.test(id)) score += 35;
        else if (/^minimax-h/i.test(id)) score += 28;
        else if (/^kling-4\.5/i.test(id)) score += 24;
        else if (/^seedance[-_]?2\.0$/i.test(id)) score += 20;
        else if (/^omni/i.test(id)) score += 15;
        if (/noface/i.test(id)) score -= 5;
        reason = `未指定模型，从当前实时可用模型中按时间线、画质与综合能力选择 ${id}`;
      }

      if (candidate.profile_match === "exact") score += 2;
      if (score > bestScore) {
        bestScore = score;
        best = candidate;
        bestReason = reason;
      }
    }

    return { model: best.id, reason: bestReason };
  }

  // 离线兜底（保持确定性）
  if (wantsNoFace) {
    return hasFirstLastFrame
      ? { model: "seedance-2.0-noface", reason: "真人参考且需首尾帧时默认使用不卡脸 2.0 通道" }
      : { model: "seedance2.5-noface", reason: "真人参考时默认使用不卡脸 2.5 通道" };
  }
  if (hasFirstLastFrame || /(首帧|尾帧|分镜|转场|storyboard|first.?frame|last.?frame)/i.test(lower)) {
    return { model: "seedance-2.0", reason: "任务强调分镜或首尾帧" };
  }
  if (/(对白|台词|环境声|音效|dialogue|sound|voice)/i.test(lower)) {
    return { model: "minimax-h3", reason: "任务强调对白或声音" };
  }
  if (wantsDraft) {
    return { model: "seedance-2.0-mini", reason: "任务强调快速草稿验证" };
  }
  return { model: "seedance2.5", reason: "任务适合时间线和镜头节奏控制" };
}

function chooseSafeDefaultSeconds(allowedSeconds) {
  if (!Array.isArray(allowedSeconds) || !allowedSeconds.length) return 8;
  if (allowedSeconds.includes(8)) return 8;
  const underEight = allowedSeconds.filter((n) => n <= 8).sort((a, b) => b - a);
  return underEight.length ? underEight[0] : allowedSeconds[0];
}

function summarizeVideoAllowedParameters(modelSpec) {
  if (!modelSpec || typeof modelSpec !== "object") return null;
  const rawTiers = Array.isArray(modelSpec.tiers) ? modelSpec.tiers : [];
  if (!rawTiers.length) return null;
  const tiers = rawTiers.map((tier) => {
    const entry = { tier: tier.tier };
    if (tier.resolution !== null && tier.resolution !== undefined) entry.resolution = tier.resolution;
    if (tier.duration_fixed) {
      entry.duration_fixed = true;
      if (tier.duration_fixed_label) entry.duration_fixed_label = tier.duration_fixed_label;
    }
    if (Array.isArray(tier.allowed_seconds) && tier.allowed_seconds.length) {
      entry.allowed_seconds = tier.allowed_seconds.slice();
    }
    if (Array.isArray(tier.aspect_ratios) && tier.aspect_ratios.length) {
      entry.aspect_ratios = tier.aspect_ratios.slice();
    }
    for (const key of ["max_images", "max_videos", "max_audios"]) {
      if (tier[key] !== null && tier[key] !== undefined) entry[key] = tier[key];
    }
    if (typeof tier.supports_first_last_frame === "boolean") {
      entry.supports_first_last_frame = tier.supports_first_last_frame;
    }
    if (tier.first_last_frame_pair_required) entry.first_last_frame_pair_required = true;
    if (tier.mutually_exclusive_with_references) entry.mutually_exclusive_with_references = true;
    if (Array.isArray(tier.optional_controls) && tier.optional_controls.length) {
      entry.optional_controls = tier.optional_controls.slice();
    }
    if (Array.isArray(tier.input_profiles) && tier.input_profiles.length) {
      entry.input_profiles = tier.input_profiles;
    }
    return entry;
  });
  return {
    ...(modelSpec.id ? { model: String(modelSpec.id) } : {}),
    tiers
  };
}

function isVideoParameterError(error) {
  const code = String(error?.code || "");
  return Number(error?.status) === 400
    || ["invalid_request", "invalid_request_error", "unsupported_option", "resolution_unsupported", "audio_requires_visual", "audio_requires_video", "reference_input_rejected"].includes(code);
}

function videoParamError(message, { code = "invalid_request", param, modelSpec } = {}) {
  const allowedParameters = summarizeVideoAllowedParameters(modelSpec);
  return Object.assign(new Error(message), {
    code,
    ...(param ? { param } : {}),
    ...(allowedParameters ? { allowedParameters } : {})
  });
}

function validateAndNormalizeVideoRequest(
  request,
  modelSpec,
  {
    explicitDuration = false,
    hasFirstFrame = false,
    hasLastFrame = false,
    imageCount = 0,
    videoCount = 0,
    audioCount = 0,
    requestedControls = []
  } = {}
) {
  if (!modelSpec || typeof modelSpec !== "object") {
    if (request.seconds === undefined || request.seconds === null) request.seconds = 8;
    return request;
  }
  const tiers = Array.isArray(modelSpec.tiers) ? modelSpec.tiers : [];
  if (!tiers.length) {
    if (request.seconds === undefined || request.seconds === null) request.seconds = 8;
    return request;
  }

  const hasAnyFrame = hasFirstFrame || hasLastFrame;
  const hasRefs = imageCount > 0 || videoCount > 0 || audioCount > 0;
  let targetTier = null;

  if (request.resolution !== undefined && request.resolution !== true) {
    const wanted = normalizeResolutionKey(request.resolution);
    targetTier = tiers.find((t) => normalizeResolutionKey(t.resolution || t.tier) === wanted) || null;
    if (!targetTier) {
      const supported = tiers.map((t) => t.resolution || t.tier).filter(Boolean).join(" / ");
      throw videoParamError(`模型 ${request.model} 不支持分辨率 ${JSON.stringify(request.resolution)}，可用档位为：${supported}`, { param: "resolution", modelSpec });
    }
    if (targetTier.resolution) request.resolution = targetTier.resolution;
    else delete request.resolution;
  } else {
    const compatibleTiers = tiers.filter((tier) =>
      tierMatchesConstraints(tier, {
        duration: explicitDuration ? request.seconds : null,
        explicitDuration,
        resolution: "",
        aspectRatio: request.aspect_ratio || "",
        hasFirstLastFrame: hasAnyFrame,
        hasFirstFrame,
        hasLastFrame,
        imageCount,
        videoCount,
        audioCount,
        requestedControls
      })
    );
    if (compatibleTiers.length > 0) {
      const defaultStandard = compatibleTiers.find((t) => t.resolution === null);
      if (defaultStandard) {
        targetTier = defaultStandard;
      } else {
        const preferred =
          compatibleTiers.find((t) => normalizeResolutionKey(t.resolution) === "720p") ||
          compatibleTiers.find((t) => normalizeResolutionKey(t.resolution) === "768p") ||
          compatibleTiers[0];
        targetTier = preferred;
        if (compatibleTiers.length < tiers.length && preferred.resolution) {
          request.resolution = preferred.resolution;
        }
      }
    } else {
      targetTier = tiers.find((t) => normalizeResolutionKey(t.resolution) === "720p") || tiers[0];
    }
  }

  if (targetTier) {
    if (targetTier.duration_fixed) {
      if (explicitDuration) {
        throw videoParamError(`模型 ${request.model} (${targetTier.tier}) 时长固定（${targetTier.duration_fixed_label || "不可调"}），不支持指定 --seconds`, { param: "seconds", modelSpec });
      }
      delete request.seconds;
    } else if (!explicitDuration) {
      request.seconds = chooseSafeDefaultSeconds(targetTier.allowed_seconds);
    }

    const seconds = request.seconds;

    if (seconds !== undefined && Array.isArray(targetTier.allowed_seconds) && targetTier.allowed_seconds.length && !targetTier.allowed_seconds.includes(seconds)) {
      throw videoParamError(`模型 ${request.model}${targetTier.resolution ? ` (${targetTier.resolution})` : ` (${targetTier.tier})`} 不支持 ${seconds} 秒，允许值为：${targetTier.allowed_seconds.join("/")}`, { param: "seconds", modelSpec });
    }
    if (request.aspect_ratio && Array.isArray(targetTier.aspect_ratios) && targetTier.aspect_ratios.length) {
      const matchedRatio = targetTier.aspect_ratios.find((r) => normalizeResolutionKey(r) === normalizeResolutionKey(request.aspect_ratio));
      if (!matchedRatio) {
        throw videoParamError(`模型 ${request.model} (${targetTier.tier}) 不支持画幅 ${JSON.stringify(request.aspect_ratio)}，允许值为：${targetTier.aspect_ratios.join("/")}`, { param: "aspect_ratio", modelSpec });
      }
      request.aspect_ratio = matchedRatio;
    }

    if (Array.isArray(targetTier.input_profiles) && targetTier.input_profiles.length > 0) {
      const checks = targetTier.input_profiles.map((p) => inputProfileMatches(p, {
        duration: seconds,
        explicitDuration: seconds !== undefined,
        aspectRatio: request.aspect_ratio || "",
        hasFirstFrame,
        hasLastFrame,
        imageCount,
        videoCount,
        audioCount,
        requestedControls
      }));
      if (!checks.some((c) => c.ok)) {
        const firstReason = checks.find((c) => !c.ok)?.reason || "参数组合与该模型档位能力不兼容";
        throw videoParamError(`模型 ${request.model} (${targetTier.tier})：${firstReason}`, { modelSpec });
      }
    } else {
      if (hasRefs && hasAnyFrame && targetTier.mutually_exclusive_with_references) {
        throw videoParamError(`模型 ${request.model} 的 ${targetTier.tier} 档首尾帧与参考素材（images/videos/audios）二选一，不能同时使用`, { modelSpec });
      }
      if (hasAnyFrame && targetTier.supports_first_last_frame === false) {
        const noneSupports = tiers.every((t) => t.supports_first_last_frame === false);
        throw videoParamError(
          noneSupports
            ? `模型 ${request.model} 全档位均不支持首尾帧，请改换支持首尾帧的模型（如 seedance2.5 / seedance-2.0-noface / minimax-h3）`
            : `模型 ${request.model} 的 ${targetTier.tier} 档不支持首尾帧，请改用支持的分辨率档位或切换支持首尾帧的模型`,
          { modelSpec }
        );
      }
      if (hasAnyFrame && targetTier.first_last_frame_pair_required && !(hasFirstFrame && hasLastFrame)) {
        throw videoParamError(`模型 ${request.model} 的 ${targetTier.tier} 档首尾帧必须成对同时提供（--first-frame 和 --last-frame）`, { modelSpec });
      }
      if (imageCount > 0 && targetTier.max_images !== null) {
        if (targetTier.max_images === 0) {
          throw videoParamError(`模型 ${request.model} 的 ${targetTier.tier} 档不支持参考图片`, { modelSpec });
        }
        if (imageCount > targetTier.max_images) {
          throw videoParamError(`模型 ${request.model} 的 ${targetTier.tier} 档参考图片最多 ${targetTier.max_images} 张，当前传入 ${imageCount} 张`, { modelSpec });
        }
      }
      if (videoCount > 0 && targetTier.max_videos !== null) {
        if (targetTier.max_videos === 0) {
          throw videoParamError(`模型 ${request.model} 的 ${targetTier.tier} 档不支持参考视频，请切换支持的档位（如 768P/2K）`, { modelSpec });
        }
        if (videoCount > targetTier.max_videos) {
          throw videoParamError(`模型 ${request.model} 的 ${targetTier.tier} 档参考视频最多 ${targetTier.max_videos} 个，当前传入 ${videoCount} 个`, { modelSpec });
        }
      }
      if (audioCount > 0 && targetTier.max_audios !== null) {
        if (targetTier.max_audios === 0) {
          throw videoParamError(`模型 ${request.model} 不支持参考音频 audios，请改用 minimax-h3 或 seedance 系列`, { modelSpec });
        }
        if (audioCount > targetTier.max_audios) {
          throw videoParamError(`模型 ${request.model} 的 ${targetTier.tier} 档参考音频最多 ${targetTier.max_audios} 个，当前传入 ${audioCount} 个`, { modelSpec });
        }
      }
    }
  }

  return request;
}

function buildVideoRequest(args, { profiles = null, availableModels = null, capabilityModel = null } = {}) {
  const prompt = String(args.prompt || "").trim();
  if (!prompt) throw Object.assign(new Error("缺少 --prompt"), { code: "invalid_request" });
  if (["api-key", "api_key", "provider-id", "provider_id", "channel-id", "channel_id", "group-id", "group_id"].some((key) => Object.hasOwn(args, key))) {
    throw Object.assign(new Error("外部 Skill 不接受内部凭据或路由参数"), { code: "unsupported_option" });
  }
  if (args.first_frame_url !== undefined || args.last_frame_url !== undefined) {
    throw Object.assign(new Error("首尾帧请使用 --first-frame / --last-frame 传本地文件或 relay file_id，不直接接收外部 URL"), { code: "invalid_request" });
  }

  const { seconds, explicit: explicitDuration } = parseSecondsAndDuration(args);
  if (explicitDuration && seconds > 8 && !args["confirm-spend"]) {
    throw Object.assign(new Error("长视频需要明确费用确认"), { code: "spend_confirmation_required" });
  }

  const extraParams = parseExtraParams(args["extra-param"] ?? args.extra_param);
  const controls = extractVideoControls(args, extraParams);
  const requestedControls = Object.keys(controls);
  const refSummary = extractReferenceSummary(args);
  const resolution = args.resolution !== undefined && args.resolution !== true ? String(args.resolution) : "";
  const aspectRatioRaw = args.aspect_ratio ?? args["aspect-ratio"];
  const aspectRatio = aspectRatioRaw !== undefined && aspectRatioRaw !== true ? String(aspectRatioRaw).trim() : "";

  const choice = chooseVideoModel({
    prompt,
    model: args.model,
    availableModels,
    profiles,
    duration: seconds,
    explicitDuration,
    resolution,
    aspectRatio,
    hasFirstLastFrame: refSummary.hasFirstLastFrame,
    hasFirstFrame: refSummary.hasFirstFrame,
    hasLastFrame: refSummary.hasLastFrame,
    imageCount: refSummary.imageCount,
    videoCount: refSummary.videoCount,
    audioCount: refSummary.audioCount,
    requestedControls
  });
  if (!choice.model) {
    throw Object.assign(new Error("当前授权下没有可用视频模型"), { code: "model_unavailable" });
  }

  const resolved = resolveProfileCompat(profiles, choice.model);
  const body = { model: choice.model, prompt };
  if (explicitDuration && seconds !== null) body.seconds = seconds;
  if (aspectRatio) body.aspect_ratio = aspectRatio;
  if (resolution) body.resolution = resolution;
  for (const [key, value] of Object.entries(controls)) {
    body[key] = value;
  }

  const modelSpec =
    capabilityModel ||
    (Array.isArray(availableModels)
      ? availableModels.find((item) => String(item?.id || item?.model || item?.model_id || "") === choice.model)
      : null);

  validateAndNormalizeVideoRequest(body, modelSpec, {
    explicitDuration,
    ...refSummary,
    requestedControls
  });

  return {
    ...body,
    _meta: {
      choice,
      profile: resolved.profile,
      profile_match: resolved.match
    }
  };
}

function normalizeVideoError(error) {
  const authError = runtime.normalizeAuthError(error);
  if (authError) {
    if (error?.jobId) authError.job_id = String(error.jobId);
    if (error?.resumeCommand) authError.resume_command = String(error.resumeCommand);
    return authError;
  }
  const rawCode = String(error?.code || "video_request_failed").replace(/[^a-z0-9_\-]/gi, "_").slice(0, 64);
  const isKnownSafe = SAFE_VIDEO_ERROR_CODES.has(rawCode);
  const result = {
    code: rawCode,
    message: isKnownSafe
      ? sanitizeErrorMessage(error?.message, "视频请求失败，请检查参数后重试。")
      : "视频服务暂时不可用，请稍后重试。"
  };
  if (isKnownSafe && error?.param) result.param = String(error.param);
  if (isKnownSafe && error?.allowedParameters) result.allowed_parameters = error.allowedParameters;
  if (error?.requestId) result.request_id = String(error.requestId);
  if (error?.jobId) result.job_id = String(error.jobId);
  if (error?.resumeCommand) result.resume_command = String(error.resumeCommand);
  if (["model_not_found", "model_unavailable", "model_not_allowed_for_key"].includes(rawCode)) {
    result.hint = "可先运行 node scripts/video.mjs capabilities --format table 查看实时可用模型，或重新运行 node scripts/video.mjs auth login 刷新新模型授权";
  }
  return result;
}

async function readProfiles() {
  try {
    return JSON.parse(await fs.readFile(PROFILE_PATH, "utf8"));
  } catch {
    return {};
  }
}

async function fetchPublicDocs(fetchImpl = globalThis.fetch) {
  const authBase = runtime.authBaseUrl();
  const [refResult, modelsResult] = await Promise.allSettled([
    fetchPublicText(runtime.endpoint(authBase, PUBLIC_MODEL_API_REFERENCE_PATH), { fetchImpl }).then(parseModelApiReference),
    fetchPublicText(runtime.endpoint(authBase, PUBLIC_API_MODELS_PATH), { fetchImpl }).then(parseApiModelsText)
  ]);
  return {
    apiReferenceDoc: refResult.status === "fulfilled" ? refResult.value : null,
    apiModelsDoc: modelsResult.status === "fulfilled" ? modelsResult.value : null
  };
}

function isAuthRelatedError(error) {
  return runtime.isFatalAuthError(error) || runtime.isScopeError(error) || error?.code === "auth_required";
}

async function fetchLiveVideoCatalog({
  token = null,
  fetchImpl = globalThis.fetch,
  includePublic = true,
  publicOnly = false,
  requireRelay = false,
  modelFilter = ""
} = {}) {
  const profiles = await readProfiles();
  const publicPromise = includePublic
    ? fetchPublicDocs(fetchImpl)
    : Promise.resolve({ apiReferenceDoc: null, apiModelsDoc: null });

  let relayCapabilities = null;
  let relayModels = null;

  if (!publicOnly && token) {
    const [capRes, modelsRes] = await Promise.allSettled([
      apiRequest("/v1/videos/capabilities", { token, fetchImpl }),
      apiRequest("/v1/models", { token, fetchImpl })
    ]);
    if (capRes.status === "fulfilled") {
      relayCapabilities = capRes.value;
    } else if (isAuthRelatedError(capRes.reason) && modelsRes.status !== "fulfilled") {
      throw capRes.reason;
    }
    if (modelsRes.status === "fulfilled") {
      relayModels = modelsRes.value;
    } else if (isAuthRelatedError(modelsRes.reason) && capRes.status !== "fulfilled") {
      throw modelsRes.reason;
    }
    if (capRes.status === "rejected" && modelsRes.status === "rejected" && (requireRelay || !includePublic)) {
      throw capRes.reason;
    }
  }

  const { apiReferenceDoc, apiModelsDoc } = await publicPromise;
  const catalog = mergeMediaCatalog({
    mediaType: "video",
    relayCapabilities,
    relayModels,
    apiModelsDoc,
    apiReferenceDoc,
    profileDoc: profiles
  });

  const filterId = String(modelFilter || "").trim();
  if (filterId && filterId !== "auto") {
    const filtered = catalog.models.filter((item) => item.id === filterId);
    catalog.models = filtered;
    catalog.data = filtered;
  }

  return catalog;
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
  const response = await apiRequest("/v1/files", { method: "POST", token, body: form, timeoutMs: UPLOAD_TIMEOUT_MS, fetchImpl });
  const fileId = String(response?.id || response?.file_id || "").trim();
  if (!isRelayFileId(fileId)) throw Object.assign(new Error("素材上传返回无效 file_id"), { code: "invalid_request" });
  return fileId;
}

async function prepareVideoReferences(args, token, fetchImpl = globalThis.fetch) {
  const request = {};
  const arrayFields = [["images", "image"], ["videos", "video"], ["audios", "audio"]];
  for (const [field, family] of arrayFields) {
    const sourceVal = field === "audios" ? args.audios : (args[field] ?? args[family]);
    const values = listReferenceValues(sourceVal);
    if (values.length) request[field] = await Promise.all(values.map((value) => uploadReference(value, family, token, fetchImpl)));
  }
  for (const [argName, field] of [["first-frame", "first_image_url"], ["last-frame", "last_image_url"]]) {
    const raw = args[argName] ?? args[argName.replace(/-/g, "_")];
    if (raw !== undefined && raw !== false && raw !== true) {
      request[field] = await uploadReference(raw, "image", token, fetchImpl);
    }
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

async function downloadJob(jobId, output, fetchImpl = globalThis.fetch, existingToken = null) {
  const token = existingToken || await tokenFromRefresh(await readState(), fetchImpl); const job = await apiRequest(`/v1/videos/${encodeURIComponent(jobId)}`, { token, fetchImpl }); const item = job?.data?.[0];
  if (!item?.url) throw Object.assign(new Error("任务尚未产生可下载结果"), { code: "not_found" });
  const target = await downloadFile(item.url, path.resolve(output || `video-${jobId}.mp4`), { fetchImpl });
  return { job_id: jobId, output: target };
}

async function main(argv = process.argv.slice(2), fetchImpl = globalThis.fetch, watchOptions = {}) {
  const args = parseVideoArgs(argv);
  if (args.command === "help") {
    return {
      usage: "xsai-video auth|models|capabilities|create|status|watch|cancel|download|check-update|upgrade",
      options: [
        "--public", "--format json|table", "--model", "--seconds", "--duration", "--resolution",
        "--aspect-ratio", "--images", "--videos", "--audios", "--first-frame", "--last-frame",
        "--generate-audio", "--audio", "--seed", "--negative-prompt", "--camera-movement",
        "--style", "--style-preset", "--custom-style", "--skill-preset", "--custom-skill",
        "--mute-voice", "--prompt-extend", "--watermark", "--previous-video", "--extra-param",
        "--confirm-spend", "--wait", "--timeout", "--initial-delay", "--output", "--force"
      ]
    };
  }
  if (args.command === "auth") return runtime.handleAuthCommand(args, fetchImpl);
  if (args.command === "check-update") return runtime.checkUpdateStatus({ fetchImpl });
  if (args.command === "upgrade" || args.command === "update") return runtime.upgradeSkill({ force: args.force === true, fetchImpl });

  if ((args.command === "models" || args.command === "capabilities") && args.public === true) {
    const catalog = await fetchLiveVideoCatalog({
      token: null,
      fetchImpl,
      includePublic: true,
      publicOnly: true,
      modelFilter: args.model || args._[1] || ""
    });
    const output = (args.format === "table" || args.table === true)
      ? { _rawText: formatCapabilitiesTable(catalog) }
      : catalog;
    return runtime.attachUpdateNotice(output, { fetchImpl });
  }

  const token = await tokenFromRefresh(await readState(), fetchImpl);

  if (args.command === "models" || args.command === "capabilities") {
    const catalog = await fetchLiveVideoCatalog({
      token,
      fetchImpl,
      includePublic: true,
      publicOnly: false,
      modelFilter: args.model || args._[1] || ""
    });
    const output = (args.format === "table" || args.table === true)
      ? { _rawText: formatCapabilitiesTable(catalog) }
      : catalog;
    return runtime.attachUpdateNotice(output, { fetchImpl });
  }

  if (["status", "job"].includes(args.command)) return apiRequest(`/v1/videos/${encodeURIComponent(args._[1] || "")}`, { token, fetchImpl });
  if (args.command === "cancel") return apiRequest(`/v1/videos/${encodeURIComponent(args._[1] || "")}/cancel`, { method: "POST", token, body: {}, fetchImpl });
  if (args.command === "download") return runtime.attachUpdateNotice(await downloadJob(args._[1], args.output, fetchImpl, token), { fetchImpl });

  const profiles = await readProfiles();
  const isAuto = !args.model || args.model === "auto";
  const headers = isAuto ? { "x-xsai-media-routing": "auto" } : {};

  if (args.command === "create") {
    buildVideoRequest(args, { profiles });

    let request;
    let selectedModelSpec = null;
    if (isAuto) {
      const catalog = await fetchLiveVideoCatalog({ token, fetchImpl, includePublic: true, publicOnly: false, requireRelay: true });
      request = buildVideoRequest(args, { profiles, availableModels: catalog.models });
      delete request._meta;
      selectedModelSpec = catalog.models.find((item) => String(item?.id || "") === request.model) || null;
      if (!selectedModelSpec || selectedModelSpec.available === false) {
        throw Object.assign(new Error("当前授权下模型不可用"), { code: "model_unavailable" });
      }
    } else {
      const explicitModel = String(args.model);
      const [capability, publicDocs] = await Promise.all([
        apiRequest(`/v1/videos/capabilities?model=${encodeURIComponent(explicitModel)}`, { token, fetchImpl }),
        fetchPublicDocs(fetchImpl)
      ]);
      if (!Array.isArray(capability?.data) || !capability.data.some((item) => String(item?.id || "") === explicitModel && item.available !== false)) {
        throw Object.assign(new Error("当前授权下模型不可用"), { code: "model_unavailable" });
      }
      const mergedSingle = mergeMediaCatalog({
        mediaType: "video",
        relayCapabilities: capability,
        apiModelsDoc: publicDocs.apiModelsDoc,
        apiReferenceDoc: publicDocs.apiReferenceDoc,
        profileDoc: profiles
      });
      const capabilityModel = mergedSingle.models.find((item) => item.id === explicitModel) || null;
      selectedModelSpec = capabilityModel;
      request = buildVideoRequest(args, { profiles, capabilityModel });
      delete request._meta;
    }

    Object.assign(request, await prepareVideoReferences(args, token, fetchImpl));
    headers["Idempotency-Key"] = crypto.randomUUID();
    let created;
    try {
      created = await apiRequest("/v1/videos", { method: "POST", token, headers, body: request, timeoutMs: CREATE_VIDEO_TIMEOUT_MS, fetchImpl });
    } catch (error) {
      if (isVideoParameterError(error) && !error?.allowedParameters) {
        const summary = summarizeVideoAllowedParameters(selectedModelSpec);
        if (summary) error.allowedParameters = summary;
      }
      throw error;
    }
    if (!args.wait) return runtime.attachUpdateNotice(created, { fetchImpl });
    const jobId = created?.id || created?.job_id || created?.request_id;
    if (!jobId) throw Object.assign(new Error("视频任务缺少任务 ID，无法等待"), { code: "submission_unknown" });
    const watched = await watchStatuses({
      ...watchOptions,
      jobId,
      timeoutMs: Math.max(1, Number(args.timeout || 900)) * 1000,
      initialDelayMs: Math.max(0, Number(args["initial-delay"] ?? 30)) * 1000,
      fetchStatus: () => authorizedRequest(`/v1/videos/${encodeURIComponent(jobId)}`, { fetchImpl })
    });
    if (args.output && watched.status === "succeeded" && watched.data?.[0]?.url) {
      const target = await downloadFile(watched.data[0].url, path.resolve(args.output), { fetchImpl });
      return runtime.attachUpdateNotice({ ...watched, job_id: jobId, output: target }, { fetchImpl });
    }
    return runtime.attachUpdateNotice({ ...watched, job_id: jobId }, { fetchImpl });
  }

  if (args.command === "watch") {
    const jobId = args._[1];
    const watched = await watchStatuses({
      ...watchOptions,
      jobId,
      timeoutMs: Math.max(1, Number(args.timeout || 900)) * 1000,
      initialDelayMs: Math.max(0, Number(args["initial-delay"] ?? 30)) * 1000,
      fetchStatus: () => authorizedRequest(`/v1/videos/${encodeURIComponent(jobId)}`, { fetchImpl })
    });
    if (args.output && watched.status === "succeeded" && watched.data?.[0]?.url) {
      const target = await downloadFile(watched.data[0].url, path.resolve(args.output), { fetchImpl });
      return runtime.attachUpdateNotice({ ...watched, job_id: jobId, output: target }, { fetchImpl });
    }
    return runtime.attachUpdateNotice(watched, { fetchImpl });
  }
  throw Object.assign(new Error("未知命令"), { code: "invalid_request" });
}

export {
  SKILL_VERSION,
  buildVideoRequest,
  chooseVideoModel,
  fetchLiveVideoCatalog,
  inputProfileMatches,
  isDirectRun,
  main,
  normalizeVideoError,
  parseExtraParams,
  parsePreviousVideoUrl,
  parseVideoArgs,
  prepareVideoReferences,
  readProfiles,
  summarizeVideoAllowedParameters,
  uploadReference,
  validateAndNormalizeVideoRequest,
  watchStatuses
};

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  try { return import.meta.url === pathToFileURL(entry).href; } catch { return false; }
}

if (isDirectRun()) {
  main().then((result) => {
    if (result && typeof result === "object" && typeof result._rawText === "string") {
      process.stdout.write(result._rawText.endsWith("\n") ? result._rawText : `${result._rawText}\n`);
    } else {
      process.stdout.write(`${JSON.stringify(result)}\n`);
    }
  }).catch((error) => {
    process.stderr.write(`${JSON.stringify(normalizeVideoError(error))}\n`);
    process.exitCode = 1;
  });
}
