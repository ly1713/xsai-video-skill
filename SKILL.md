---
name: xsai-video-skill
description: 用户要生成视频、文生视频、图生视频、让图片动起来、做分镜/短片、查看或取消视频任务、下载视频结果时使用；通过星算中转实时获取在线视频模型、分档位参数表与官方/社区画像，按特长路由并提交异步视频任务。Use when the user asks to create, generate, animate, or edit a video, or to check, cancel, or download a video job.
---

# 星算外部视频 Skill

视频任务都是异步任务。命令只使用设备授权后的受限 Token，任务、素材和结果按共享 Grant 隔离。真实创建会扣费；超过 8 秒、批量和多素材任务必须由用户明确确认。

**模型清单、价格、分辨率分档与 `inputProfiles` 控制项会随主站实时更新**，不再写死旧模型列表。

## Agent 标准 4 步工作流

1. **先查实时可用模型与分档参数矩阵**（已登录跑 `capabilities --format table`，未登录先预览主站可加 `--public`）：
   ```bash
   node scripts/video.mjs capabilities --format table
   ```
   - `capabilities` / `models` 会实时融合 Relay 账户能力卡（`/v1/videos/capabilities` 的 `variants` + `inputProfiles`）、过滤后的视频 `/v1/models`、主站参数参考（`model-api-reference.txt`）、主站目录（`api-models.txt`）及 `references/model-profiles.json`。
2. **按特长和硬约束选模型**：结合下方选型表与实时状态决定 `--model`，或省略 `--model` / 传 `--model auto` 由脚本按实时 `inputProfiles`（时长、画幅、首帧/成对/互斥、参考素材总数、可选控制项、真人不卡脸、预算）动态选出在线模型。
3. **按所选模型官方公式撰写干净 `--prompt`**：先按需查阅 [references/prompt-playbook.md](references/prompt-playbook.md)（各模型公式、6 大热门场景模板与避坑反例）；脚本将 `--prompt` **原样直达模型**（不拼中文元指令）。参数校验失败时错误 JSON 会附带 `allowed_parameters`，可直接照它一轮修正。
4. **一步创建+轮询+下载**：核对分档参数表后提交，推荐 `--wait --output ./result.mp4`；超过 8 秒须显式加 `--confirm-spend`；**请求体只发 `seconds`（不再发废弃 `duration` 字段）**，固定时长模型自动省略 `seconds`。

## 命令一览

```bash
node scripts/video.mjs auth login --scope media.list_models,media.read_capabilities,media.generate,media.jobs.read,media.jobs.cancel,media.files.upload,media.files.download

# 实时模型与全分档参数矩阵（加 --format table 输出清晰 Markdown 表；未登录可加 --public）
node scripts/video.mjs capabilities --format table
node scripts/video.mjs capabilities --model happywan --format table
node scripts/video.mjs capabilities --public --format table
node scripts/video.mjs models [--format table] [--public]

# 提交异步视频任务（默认立即返回 job_id；加 --wait --output 一步等完下载）
node scripts/video.mjs create --prompt "..." [--model MODEL|auto] [--seconds 5] [--resolution 720p] [--aspect-ratio 16:9] [--confirm-spend] [--wait --timeout 900 --initial-delay 30 --output ./result.mp4]
node scripts/video.mjs create --prompt "..." --first-frame ./start.png --last-frame ./end.png --resolution 720p
node scripts/video.mjs create --prompt "..." --images ./ref.png --videos ./source.mp4 --audios ./voice.wav
node scripts/video.mjs create --model muse-video-60s --prompt "..." --camera-movement orbit --style-preset cyberpunk_neon --negative-prompt "blur" --mute-voice=true --seed 42

# 状态查询、恢复轮询、取消与下载
node scripts/video.mjs status JOB_ID
node scripts/video.mjs watch JOB_ID --timeout 900 [--initial-delay 30] [--output ./result.mp4]
node scripts/video.mjs cancel JOB_ID
node scripts/video.mjs download JOB_ID --output ./result.mp4

# 检查更新与一键升级（升级前须征得用户确认）
node scripts/video.mjs check-update
node scripts/video.mjs upgrade [--force]
```

## 视频模型特长对比与选型表（基线参考，以 `capabilities` 实时输出为准）

| 模型 ID | 厂商 | 参考价 | 时长范围 | 分辨率档位 | 核心定位与避坑 |
| --- | --- | --- | --- | --- | --- |
| `happywan` | 阿里云 | 按档¥4.5/7.8/14 | 4–45s | `480P`/`720P`/`1080P` | **超长多图**：最多 50 图 + 10 音；**不支持 `videos`**；首尾帧与参考数组互斥 |
| `muse-video-60s` | Muse | ¥3.2/条 | 1–60s | `720p` | **最长 60s 低价导演模型**：支持运镜/风格/技能预设与静音；续写走 `videos`（勿传 `previous_video`）；**不支持 `audios`** |
| `seedance2.5` | 字节跳动 | ¥9/条 | 4–30s | `480p`/`720p`/`1080p`/`4K` | **长镜头旗舰**：30 图 + 10 视 + 10 音；含真人正脸易卡脸；`4K` 不支持首尾帧 |
| `seedance2.5-noface` | 字节跳动 | ¥12/条 | 4–30s | `480p`/`720P`/`1080p`/`4K` | **真人长镜头不卡脸**：全档位不支持首尾帧；`720P` 大写 |
| `seedance-2.0` | 字节跳动 | ¥8.7/条 | 4–15s | `480p`/`720p`/`1080p` | 经典分镜；`1080p` 上限 5 图且不支持首尾帧；`480p` 首尾帧需成对且与参考互斥 |
| `seedance-2.0-noface` | 字节跳动 | ¥9.9/条 | 4–15s | `480p`/`720p`/`1080p` | 真人不卡脸 + `480p`/`720p` 首尾帧 |
| `seedance-2.0-fast` | 字节跳动 | ¥4.9/条 | 4–15s | `480p`/`720p` | 中价快速 720p 交付 |
| `seedance-2.0-mini` | 字节跳动 | ¥2.9/条 | 4–15s | `480p`/`720p` | Seedance 抽卡草稿机 |
| `minimax-h3` | MiniMax | ¥5/条 | 4–15s | `2K`/`768P`/`标准` | 演技/微表情/对白/立体声王者；`标准` 档不支持首尾帧和 `videos` |
| `omni` | Google | ¥2.43/条 | 3–15s | `360P`/`720p`/`1080P`/`4K` | 低价多模态 + 低价 4K；**全档位不支持 `audios`**；部分组合仅支持首帧 |

## CLI 全量参数接口表

| CLI 标志 | API 字段 | 说明与本地校验 |
| --- | --- | --- |
| `--prompt` | `prompt` *(必填)* | 按官方公式撰写的提示词（原样直达模型） |
| `--model` | `model` | 省略或 `auto` 时按实时能力卡与 `inputProfiles` 自动选型 |
| `--seconds` / `--duration` | `seconds` | 正整数秒（**不再发废弃 `duration`**）；未传时固定时长档自动省略，其余按档位选 `<=8` 的合法默认值；超过 8 秒须 `--confirm-spend` |
| `--resolution` | `resolution` | 自动规范大小写（如 `720p`→`720P`、`1080p`→`1080P`、`768p`→`768P`、`4k`→`4K`） |
| `--aspect-ratio` | `aspect_ratio` | 按所选模型/档位白名单校验 |
| `--images` / `--videos` / `--audios` | 同名字段 | 本地素材或 `file_id`（先上传 `/v1/files`，上传超时 120s；图≤20MiB、视≤200MiB、音≤50MiB） |
| `--first-frame` / `--last-frame` | `first_image_url` / `last_image_url` | 本地首尾帧或 `file_id`；按 `inputProfiles.frames`（`none`/`first`/`pair`/`optional`）精确校验 |
| `--generate-audio`（兼容 `--audio`） | `generate_audio` | 布尔字面量，仅 `optionalControls` 支持时传 |
| `--seed` | `seed` | 整数随机种子，仅 `optionalControls` 支持时传 |
| `--negative-prompt` | `negative_prompt` | 负向提示词 |
| `--camera-movement` | `camera_movement` | 运镜控制（如 `orbit` / `tracking_shot`） |
| `--style` / `--style-preset` / `--custom-style` | 同名下划线字段 | 风格预设与补充描述（如 `muse-video-*`） |
| `--skill-preset` / `--custom-skill` | 同名下划线字段 | 调度技能预设（逗号分隔） |
| `--mute-voice` / `--prompt-extend` / `--watermark` | 同名下划线字段 | 布尔控制项 |
| `--previous-video` | `previous_video` | 续写源视频（**仅允许公网 `https://` 地址**，拒绝内网/回环/凭据） |
| `--extra-param` | 自定义声明字段 | `key=value`（可重复），透传新模型声明字段（拒绝内部凭据/路由键） |
| `--confirm-spend` / `--wait` / `--output` | 本地控制 | 布尔字面量只认 `true\|false\|1\|0\|yes\|no\|on\|off`；`--output` 配合 `--wait`/`watch` 一步落盘 |

## 异步轮询与防重安全规则

- 默认省略 `--model` 或传 `--model auto`。明确指定模型时固定该模型。自动档在中转提交前确认零执行拒绝时可安全切换同组不涨价健康渠道/备选；**轮询阶段严格需要上游零扣费失败凭证**，不会盲目重投。
- 遇到超时、断线或状态未知，禁止再次创建任务；有 `job_id` 时只运行 `watch JOB_ID`（超时会返回 `job_id` 和 `resume_command`）。
- 不要提交 `--api-key`、`--provider-id`、`--channel-id` 或 `--group-id`。下载使用短时、绑定 Grant 的签名地址，默认不覆盖已有文件。

## 未登录与授权失效

- 返回 `auth_required` 或 `auth_recovery_required` 时停止生成，先运行 `node scripts/video.mjs auth login`，把验证地址和用户码原样展示给用户完成浏览器授权后重试；不要改用宿主自带视频能力或占位结果。
- 遇到 `model_not_found` / `model_unavailable` / `model_not_allowed_for_key` 时，按错误中的 `hint` 先查 `capabilities --format table` 或重跑 `auth login` 刷新新模型授权。

## 版本更新提示与自升级

- 运行 `capabilities`、`models`、`create`、`watch`、`download` 或 `auth status` 时，脚本每 24 小时最多静默比对一次星算目录版本（超时 1.5 秒、失败静默跳过，绝不阻塞视频生成与轮询）。
- 若输出包含 `update_notice`，**先完成用户当前任务**，再在答复结尾顺带提醒新版及升级方式（在星算助手「工具管理 / 已安装技能」点一次重新注入/更新，或经用户同意后运行 `node scripts/video.mjs upgrade`）。**严禁未经用户确认擅自升级本地脚本**。
- 可随时主动运行 `node scripts/video.mjs check-update` 立即查新版（绕过 24 小时缓存）；确认要升级时运行 `node scripts/video.mjs upgrade`（优先走星算镜像 `dl.xsai5.xyz`，回落 GitHub raw，全量内存暂存校验通过后才原子覆盖，不触碰 `.xsai-runtime.json` 和 `auth.json`）。如需关闭自动检查可设 `XSAI_DISABLE_UPDATE_CHECK=1`。
