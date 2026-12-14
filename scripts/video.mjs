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
import { createExternalSkillRuntime } from "../runtime/runtime.mjs";

const CLIENT_ID = "xsai-external-skills";
const CONSUMER_CLIENT_ID = "xsai-video-skill";
const SKILL_VERSION = "1.5.1";
const SKILL_REPOSITORY = "ly1713/xsai-video-skill";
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
  cliCommand: "node scripts/video.mjs",
  skillId: "xsai-video-skill",
  skillVersion: SKILL_VERSION,
  skillRepository: SKILL_REPOSITORY,
  defaultBaseUrl: BASE_URL,
  defaultAuthBaseUrl: AUTH_BASE_URL,
  // 安装器写下的「客户端当时连的那对地址」就在技能根目录里。授权状态目录按这对
  // 地址命名，缺了它，开发实例里客户端写进的授权技能永远找不到。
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
const BOOLEAN_FLAGS = new Set(["confirm-spend", "wait", "audio", "public", "refresh", "table"]);
const REPEATED_ARRAY_FLAGS = new Set(["images", "image", "videos", "video", "audios"]);
// `--confirm-spend=false` 必须真的等于 false。以前这一支被 `--x=y` 的通用分支吃掉，
// 存进 args 的是字符串 "false" —— 在 JS 里是真值，于是「关掉费用确认」的写法反而
// 绕过了确认，`--wait=false` 和 `--audio=false` 也会反过来触发开启。布尔标志只认这几种写法。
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
  return secVal ?? durVal ?? 8;
}

function normalizeResolutionKey(value) {
  return String(value || "").trim().toLowerCase();
}

function tierMatchesConstraints(tier, { duration, resolution, hasFirstLastFrame, hasFirstFrame, hasLastFrame, imageCount, videoCount, audioCount }) {
  if (resolution && normalizeResolutionKey(tier.resolution || tier.tier) !== normalizeResolutionKey(resolution)) {
    return false;
  }
  if (duration && Array.isArray(tier.allowed_seconds) && tier.allowed_seconds.length && !tier.allowed_seconds.includes(duration)) {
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
  return true;
}

function chooseVideoModel({
  prompt = "",
  model = "",
  availableModels = null,
  profiles = null,
  duration = null,
  resolution = "",
  hasFirstLastFrame = false,
  hasFirstFrame = false,
  hasLastFrame = false,
  imageCount = 0,
  videoCount = 0,
  audioCount = 0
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
      resolution,
      hasFirstLastFrame,
      hasFirstFrame: hasFirstFrame || (hasFirstLastFrame && !hasLastFrame),
      hasLastFrame,
      imageCount,
      videoCount,
      audioCount
    };

    const strictMatches = pool.filter((candidate) => modelSupportsRequest(candidate, reqCtx));
    if (strictMatches.length > 0) {
      pool = strictMatches;
    } else {
      // 至少保证明确互斥的硬约束（如 omni 不支持音频、某些模型不支持首尾帧/超长秒数）尽量过滤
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

      if (wantsNoFace) {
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
        if (/(^|[-_])fast($|[-_0-9])/i.test(id)) score += 12;
        reason = `任务偏向低成本草稿或快速验证，从实时可用模型中选择 ${id}`;
      } else if (wantsDialogueActing) {
        if (signals.best_for_dialogue_acting || /^minimax-h/i.test(id)) score += 60;
        reason = `任务强调对白口型、人物微表情或原生声音，从实时可用模型中选择 ${id}`;
      } else if (wantsKnowledgeOmni) {
        if (/^omni/i.test(id)) score += 55;
        reason = `任务适合科普逻辑演示或超低价多图迭代，从实时可用模型中选择 ${id}`;
      } else if (wantsStoryboard || (duration && duration > 15) || imageCount > 9 || videoCount > 3) {
        if (/^seedance[-_]?2\.5$/i.test(id)) score += 50;
        else if (/^seedance[-_]?2\.0$/i.test(id)) score += 35;
        else if (/^seedance/i.test(id)) score += 25;
        else if (/^minimax-h/i.test(id)) score += 20;
        reason = `任务强调分镜、长时长、首尾帧或多参考素材控制，从实时可用模型中选择 ${id}`;
      } else {
        if (/^seedance[-_]?2\.5$/i.test(id)) score += 35;
        else if (/^minimax-h/i.test(id)) score += 28;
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

  // 离线兜底（无实时目录时保持确定性合理路由）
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

function validateAndNormalizeVideoRequest(
  request,
  modelSpec,
  { hasFirstFrame = false, hasLastFrame = false, imageCount = 0, videoCount = 0, audioCount = 0 } = {}
) {
  if (!modelSpec || typeof modelSpec !== "object") return request;
  const tiers = Array.isArray(modelSpec.tiers) ? modelSpec.tiers : [];
  if (!tiers.length) return request;

  const hasAnyFrame = hasFirstFrame || hasLastFrame;
  const hasRefs = imageCount > 0 || videoCount > 0 || audioCount > 0;
  const seconds = request.seconds ?? request.duration;
  let targetTier = null;

  if (request.resolution !== undefined && request.resolution !== true) {
    const wanted = normalizeResolutionKey(request.resolution);
    targetTier = tiers.find((t) => normalizeResolutionKey(t.resolution || t.tier) === wanted) || null;
    if (!targetTier) {
      const supported = tiers.map((t) => t.resolution || t.tier).filter(Boolean).join(" / ");
      throw Object.assign(
        new Error(`模型 ${request.model} 不支持分辨率 ${JSON.stringify(request.resolution)}，可用档位为：${supported}`),
        { code: "invalid_request" }
      );
    }
    if (targetTier.resolution) request.resolution = targetTier.resolution;
    else delete request.resolution;
  } else {
    // 用户未显式指定 resolution 时，挑选能满足全部约束的档位；若存在多个，保留默认不强写 resolution，
    // 只有当省略 resolution 对应的「标准」档不支持请求特性（如 minimax-h3 传首尾帧，或 omni 30s 需 720p）时自动选中兼容档位。
    const compatibleTiers = tiers.filter((tier) =>
      tierMatchesConstraints(tier, {
        duration: seconds,
        resolution: "",
        hasFirstLastFrame: hasAnyFrame,
        hasFirstFrame,
        hasLastFrame,
        imageCount,
        videoCount,
        audioCount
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
        // 当仅特定分辨率档位满足条件（如 omni 20/30/40s 仅 720p、minimax-h3 首尾帧需 768P/2K）时显式填入，防止命中不兼容的默认档
        if (compatibleTiers.length < tiers.length && preferred.resolution) {
          request.resolution = preferred.resolution;
        }
      }
    } else {
      targetTier = tiers.find((t) => normalizeResolutionKey(t.resolution) === "720p") || tiers[0];
    }
  }

  if (targetTier) {
    if (Array.isArray(targetTier.allowed_seconds) && targetTier.allowed_seconds.length && !targetTier.allowed_seconds.includes(seconds)) {
      throw Object.assign(
        new Error(`模型 ${request.model}${targetTier.resolution ? ` (${targetTier.resolution})` : ` (${targetTier.tier})`} 不支持 ${seconds} 秒，允许值为：${targetTier.allowed_seconds.join("/")}`),
        { code: "invalid_request" }
      );
    }
    if (request.aspect_ratio && Array.isArray(targetTier.aspect_ratios) && targetTier.aspect_ratios.length) {
      const matchedRatio = targetTier.aspect_ratios.find((r) => normalizeResolutionKey(r) === normalizeResolutionKey(request.aspect_ratio));
      if (!matchedRatio) {
        throw Object.assign(
          new Error(`模型 ${request.model} (${targetTier.tier}) 不支持画幅 ${JSON.stringify(request.aspect_ratio)}，允许值为：${targetTier.aspect_ratios.join("/")}`),
          { code: "invalid_request" }
        );
      }
      request.aspect_ratio = matchedRatio;
    }
    if (hasRefs && hasAnyFrame && targetTier.mutually_exclusive_with_references) {
      throw Object.assign(
        new Error(`模型 ${request.model} 的 ${targetTier.tier} 档首尾帧与参考素材（images/videos/audios）二选一，不能同时使用`),
        { code: "invalid_request" }
      );
    }
    if (hasAnyFrame && targetTier.supports_first_last_frame === false) {
      const noneSupports = tiers.every((t) => t.supports_first_last_frame === false);
      throw Object.assign(
        new Error(
          noneSupports
            ? `模型 ${request.model} 全档位均不支持首尾帧，请改换支持首尾帧的模型（如 seedance2.5 / seedance-2.0-noface / minimax-h3）`
            : `模型 ${request.model} 的 ${targetTier.tier} 档不支持首尾帧，请改用支持的分辨率档位或切换支持首尾帧的模型`
        ),
        { code: "invalid_request" }
      );
    }
    if (hasAnyFrame && targetTier.first_last_frame_pair_required && !(hasFirstFrame && hasLastFrame)) {
      throw Object.assign(
        new Error(`模型 ${request.model} 的 ${targetTier.tier} 档首尾帧必须成对同时提供（--first-frame 和 --last-frame）`),
        { code: "invalid_request" }
      );
    }
    if (imageCount > 0 && targetTier.max_images !== null) {
      if (targetTier.max_images === 0) {
        throw Object.assign(new Error(`模型 ${request.model} 的 ${targetTier.tier} 档不支持参考图片`), { code: "invalid_request" });
      }
      if (imageCount > targetTier.max_images) {
        throw Object.assign(new Error(`模型 ${request.model} 的 ${targetTier.tier} 档参考图片最多 ${targetTier.max_images} 张，当前传入 ${imageCount} 张`), { code: "invalid_request" });
      }
    }
    if (videoCount > 0 && targetTier.max_videos !== null) {
      if (targetTier.max_videos === 0) {
        throw Object.assign(new Error(`模型 ${request.model} 的 ${targetTier.tier} 档不支持参考视频，请切换支持的档位（如 768P/2K）`), { code: "invalid_request" });
      }
      if (videoCount > targetTier.max_videos) {
        throw Object.assign(new Error(`模型 ${request.model} 的 ${targetTier.tier} 档参考视频最多 ${targetTier.max_videos} 个，当前传入 ${videoCount} 个`), { code: "invalid_request" });
      }
    }
    if (audioCount > 0 && targetTier.max_audios !== null) {
      if (targetTier.max_audios === 0) {
        throw Object.assign(new Error(`模型 ${request.model} 不支持参考音频 audios，请改用 minimax-h3 或 seedance 系列`), { code: "invalid_request" });
      }
      if (audioCount > targetTier.max_audios) {
        throw Object.assign(new Error(`模型 ${request.model} 的 ${targetTier.tier} 档参考音频最多 ${targetTier.max_audios} 个，当前传入 ${audioCount} 个`), { code: "invalid_request" });
      }
    }
  }

  return request;
}

function buildVideoRequest(args, { profiles = null, availableModels = null, capabilityModel = null } = {}) {
  const prompt = String(args.prompt || "").trim();
  if (!prompt) throw Object.assign(new Error("缺少 --prompt"), { code: "invalid_request" });
  if (["api-key", "api_key", "provider-id", "channel-id", "group-id"].some((key) => Object.hasOwn(args, key))) {
    throw Object.assign(new Error("外部 Skill 不接受内部凭据或路由参数"), { code: "unsupported_option" });
  }
  if (args.first_frame_url !== undefined || args.last_frame_url !== undefined) {
    throw Object.assign(new Error("首尾帧请使用 --first-frame / --last-frame 传本地文件或 relay file_id，不直接接收外部 URL"), { code: "invalid_request" });
  }

  const duration = parseSecondsAndDuration(args);
  if (duration > 8 && !args["confirm-spend"]) {
    throw Object.assign(new Error("长视频需要明确费用确认"), { code: "spend_confirmation_required" });
  }

  const refSummary = extractReferenceSummary(args);
  const resolution = args.resolution !== undefined && args.resolution !== true ? String(args.resolution) : "";

  const choice = chooseVideoModel({
    prompt,
    model: args.model,
    availableModels,
    profiles,
    duration,
    resolution,
    hasFirstLastFrame: refSummary.hasFirstLastFrame,
    hasFirstFrame: refSummary.hasFirstFrame,
    hasLastFrame: refSummary.hasLastFrame,
    imageCount: refSummary.imageCount,
    videoCount: refSummary.videoCount,
    audioCount: refSummary.audioCount
  });
  if (!choice.model) {
    throw Object.assign(new Error("当前授权下没有可用视频模型"), { code: "model_unavailable" });
  }

  const resolved = resolveProfileCompat(profiles, choice.model);
  // 按主站规范，prompt 原样直达模型，不再把中文元指令拼接进提示词正文。
  const body = { model: choice.model, prompt, seconds: duration, duration };

  const aspectRatio = args.aspect_ratio ?? args["aspect-ratio"];
  if (aspectRatio !== undefined && aspectRatio !== true) body.aspect_ratio = String(aspectRatio);
  if (resolution) body.resolution = resolution;
  if (typeof args.audio === "boolean") body.audio = args.audio;

  const modelSpec =
    capabilityModel ||
    (Array.isArray(availableModels)
      ? availableModels.find((item) => String(item?.id || item?.model || item?.model_id || "") === choice.model)
      : null);

  validateAndNormalizeVideoRequest(body, modelSpec, refSummary);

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
  const code = authError ? authError.code : String(error?.code || "video_request_failed").replace(/[^a-z0-9_\-]/gi, "_").slice(0, 64);
  const known = new Set(["invalid_request", "spend_confirmation_required", "unsupported_option", "model_unavailable", "not_found", "timeout"]);
  const result = authError || { code, message: known.has(code) ? String(error.message || "请求失败") : "视频服务暂时不可用，请稍后重试。" };
  if (error?.jobId) result.job_id = String(error.jobId);
  if (error?.resumeCommand) result.resume_command = String(error.resumeCommand);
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
  const response = await apiRequest("/v1/files", { method: "POST", token, body: form, fetchImpl });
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
      usage: "xsai-video auth|models|capabilities|create|status|watch|cancel|download",
      options: ["--public", "--format json|table", "--model", "--seconds", "--duration", "--resolution", "--aspect-ratio", "--images", "--videos", "--audios", "--first-frame", "--last-frame", "--audio", "--confirm-spend", "--wait"]
    };
  }
  if (args.command === "auth") return runtime.handleAuthCommand(args, fetchImpl);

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
  if (args.command === "download") return downloadJob(args._[1], args.output, fetchImpl, token);

  const profiles = await readProfiles();
  const isAuto = !args.model || args.model === "auto";
  const headers = isAuto ? { "x-xsai-media-routing": "auto" } : {};

  if (args.command === "create") {
    // 先做纯本地参数校验，避免无效参数白跑网络与素材上传
    buildVideoRequest(args, { profiles });

    let request;
    if (isAuto) {
      const catalog = await fetchLiveVideoCatalog({ token, fetchImpl, includePublic: true, publicOnly: false, requireRelay: true });
      request = buildVideoRequest(args, { profiles, availableModels: catalog.models });
      delete request._meta;
      if (!catalog.models.some((item) => String(item?.id || "") === request.model && item.available !== false)) {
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
      request = buildVideoRequest(args, { profiles, capabilityModel });
      delete request._meta;
    }

    Object.assign(request, await prepareVideoReferences(args, token, fetchImpl));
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

export {
  SKILL_VERSION,
  buildVideoRequest,
  chooseVideoModel,
  fetchLiveVideoCatalog,
  isDirectRun,
  main,
  normalizeVideoError,
  parseVideoArgs,
  prepareVideoReferences,
  readProfiles,
  uploadReference,
  validateAndNormalizeVideoRequest,
  watchStatuses
};

// 入口判断必须走 pathToFileURL：`file://${process.argv[1]}` 只在「纯 ASCII、无空格、
// POSIX 绝对路径」下才碰巧成立。含空格或中文时 import.meta.url 是百分号编码的
// (%20)，Windows 上 argv[1] 是 C:\... 而 import.meta.url 是 file:///C:/... ——
// 两种情况都不相等，main() 一行不执行、退出码还是 0，技能表现为「静默失效」。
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
