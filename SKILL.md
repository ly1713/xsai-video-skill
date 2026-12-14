---
name: xsai-video-skill
description: 用户要生成视频、文生视频、图生视频、让图片动起来、做分镜/短片、查看或取消视频任务、下载视频结果时使用；通过星算中转实时获取在线视频模型、分档位参数表与官方/社区画像，按特长路由并提交异步视频任务。Use when the user asks to create, generate, animate, or edit a video, or to check, cancel, or download a video job.
---

# 星算外部视频 Skill

视频任务都是异步任务。命令只使用设备授权后的受限 Token，任务、素材和结果按共享 Grant 隔离。真实创建会扣费；长时长、批量和多素材任务必须由用户明确确认。

**模型清单、价格与分辨率分档能力会随主站实时更新**，不再写死旧模型列表。

## Agent 标准 4 步工作流

1. **先查实时可用模型与分档参数表**（已登录跑 `capabilities --format table`，未登录先预览主站可加 `--public`）：
   ```bash
   node scripts/video.mjs capabilities --format table
   ```
   - `capabilities` / `models` 会实时融合 Relay 账户能力卡（`/v1/videos/capabilities` + 过滤后的视频 `/v1/models`）、主站实时参数参考（`model-api-reference.txt`）、主站可调用清单（`api-models.txt`）以及 `references/model-profiles.json`。
   - **不再混入聊天/嵌入模型**；所有时长、画幅、参考素材上限和首尾帧支持以实时输出为准。
2. **按特长和硬约束选模型**：参考下方「视频模型特长对比表」决定 `--model`，或省略 `--model` / 传 `--model auto`，由脚本结合实时能力卡（秒数、首尾帧、参考音频、真人不卡脸意图、草稿预算等）动态选出在线模型。
3. **按所选模型官方公式撰写干净 `--prompt`**：脚本会把 `--prompt` **原样直达模型**（不会拼接中文元指令），请按不同模型家族（Seedance / MiniMax H3 / Omni）的官方公式写提示词。
4. **核对分档参数表后提交**：注意不同分辨率档位能力不同（且如 `720P` / `768P` / `1080P` 等大小写不同，脚本会自动规范），超过 8 秒须显式加 `--confirm-spend`。

## 命令一览

```bash
node scripts/video.mjs auth login --scope media.list_models,media.read_capabilities,media.generate,media.jobs.read,media.jobs.cancel,media.files.upload,media.files.download

# 实时模型与全分档参数矩阵（加 --format table 输出清晰 Markdown 表；未登录可加 --public）
node scripts/video.mjs capabilities --format table
node scripts/video.mjs capabilities --model seedance2.5 --format table
node scripts/video.mjs capabilities --public --format table
node scripts/video.mjs models [--format table] [--public]

# 提交异步视频任务（默认立即返回 job_id；需要等待结果加 --wait）
node scripts/video.mjs create --prompt "..." [--model MODEL|auto] [--seconds 8] [--resolution 720p] [--aspect-ratio 16:9] [--confirm-spend]
node scripts/video.mjs create --prompt "..." --wait --timeout 900 [--initial-delay 30]
node scripts/video.mjs create --prompt "..." --first-frame ./start.png --last-frame ./end.png --resolution 720p
node scripts/video.mjs create --prompt "..." --images ./ref.png --videos ./source.mp4 --audios ./voice.wav

# 状态查询、轮询、取消与下载
node scripts/video.mjs status JOB_ID
node scripts/video.mjs watch JOB_ID --timeout 900 [--initial-delay 30]
node scripts/video.mjs cancel JOB_ID
node scripts/video.mjs download JOB_ID --output ./result.mp4
```

## 视频模型特长对比与选型表（基线参考，以 `capabilities` 实时输出为准）

完整官方使用逻辑、社区真实反馈与新模型家族兜底规则见 `references/model-profiles.json`。

| 模型 ID | 厂商 | 站内参考价 | 时长范围 | 分辨率档位 | 核心定位与最擅长场景 | 官方提示词要点 & 社区关键避坑 |
| --- | --- | --- | --- | --- | --- | --- |
| `seedance2.5` | 字节跳动 | ¥9/条 | 4–30s | `480p`/`720p`/`1080p`/`4K` | **长镜头旗舰**：16–30s 一镜到底、跨镜头一致、最多 30 图 + 10 视 + 10 音、原生音画同步 | **公式**：`[全局风格与@素材职责]+[主体]+[分段动作]+[环境]+[单运镜]+[音频]`。<br>**避坑**：含**真人正脸易卡脸**；`4K` 档不支持首尾帧 |
| `seedance2.5-noface` | 字节跳动 | ¥12/条 | 4–30s | `480p`/`720P`/`1080p`/`4K` | **真人长镜头不卡脸**：上传真人照片/主播/代言人 + 30s + 30 图/10 视/10 音 | **避坑**：**全档位均不支持首尾帧**！既要不卡脸又要首尾帧请用 `seedance-2.0-noface`；720p 档名大写 `720P` |
| `seedance-2.0` | 字节跳动 | ¥8.7/条 | 4–15s | `480p`/`720p`/`1080p` | **经典分镜**：4–15s 动作与硬物理、480p/720p 首尾帧转场（9 图/3 视/3 音） | **避坑**：含真人易卡脸；`1080p` 不支持首尾帧且上限 5 图；`480p` 首尾帧必须成对；首尾帧与参考素材互斥 |
| `seedance-2.0-noface` | 字节跳动 | ¥9.9/条 | 4–15s | `480p`/`720p`/`1080p` | **真人不卡脸 + 首尾帧**：唯一同时不卡真人脸且 480p/720p 支持首尾帧的 Seedance 通道 | **避坑**：`1080p` 档不支持首尾帧且上限 5 图；首尾帧与参考素材二选一 |
| `seedance-2.0-fast` | 字节跳动 | ¥4.9/条 | 4–15s | `480p`/`720p` | **中价快出**：480p/720p 快速交付、比稿演示（支持首尾帧与 9 图/3 视/3 音） | **避坑**：最高仅 720p；纯试错草稿用 `mini` 更省 |
| `seedance-2.0-mini` | 字节跳动 | ¥2.9/条 | 4–15s | `480p`/`720p` | **Seedance 抽卡草稿机**：速度约快 2 倍，用低价测通运镜与提示词后再切 `2.5` 出大片 | **社区工作流**：先 `mini` 跑通运镜构图，再零改动换 `seedance2.5` 出 1080p/30s 终版 |
| `minimax-h3` | MiniMax | ¥5/条 | 4–15s | `2K`/`768P`/`标准` | **演技/微表情/对白/立体声王者**：人物自然表情口型、电商商品物理质感、2K 高性价比 | **公式**：三段式 `1.素材说明 2.核心创意 3.分镜时间线`。<br>**避坑**：懒人短提示词必出“失重漂浮感”，须写具体物理动词；`标准` 档不支持首尾帧和 `videos` |
| `omni` | Google | **¥2.43/条** | 3–15s（`720p` 支持到 **40s**） | `360P`/`720p`/`1080P`/`4K` | **全站最低价 + 40 秒 720p + 低价 4K**：科普逻辑、电影镜头术语、多图参考迭代改片 | **公式**：重点前置、单镜单动作；**对白用冒号不用引号**（防硬字幕）；加 `Audio:` 声效。<br>**避坑**：**全档位不支持 `audios`**；长作文多事件必崩坏 |

## CLI 参数与分模型/分档核心约束表

### CLI 参数接口总表

| CLI 标志 | API 字段 | 说明与本地校验 |
| --- | --- | --- |
| `--prompt` | `prompt` *(必填)* | 按官方公式撰写的提示词（原样直达模型） |
| `--model` | `model` | 省略或 `auto` 时按实时能力卡与硬约束自动选型 |
| `--seconds` / `--duration` | `seconds`（兼容 `duration`） | 正整数秒（默认 `8`）；超过 8 秒须加 `--confirm-spend`；与各模型/档位允许值比对 |
| `--resolution` | `resolution` | 分辨率档位；脚本自动规范大小写（如 `720p`→`720P`、`1080p`→`1080P`、`768p`→`768P`、`4k`→`4K`） |
| `--aspect-ratio` | `aspect_ratio` | 画幅比例，按所选模型/档位白名单校验 |
| `--images` | `images` | 本地图片或 `file_id`（先上传 `/v1/files`，单文件 <= 20 MiB） |
| `--videos` | `videos` | 本地视频或 `file_id`（先上传 `/v1/files`，单文件 <= 200 MiB） |
| `--audios` | `audios` | 本地音频或 `file_id`（先上传 `/v1/files`，单文件 <= 50 MiB） |
| `--first-frame` / `--last-frame` | `first_image_url` / `last_image_url` | 本地首尾帧图片或 `file_id`（仅接受本地文件或 `file_id`，拒绝外部 URL） |
| `--audio` | `audio` | 布尔字面量 `true\|false` |
| `--confirm-spend` / `--wait` | *(本地控制)* | 布尔字面量仅认 `true\|false\|1\|0\|yes\|no\|on\|off`；`--confirm-spend=false` 不会绕过长视频确认 |

### 分档能力关键差异速查（提交前务必注意，实时变化以 `capabilities --format table` 为准）

| 模型 ID | 档位 | `seconds` | 参考素材上限（图/视/音） | 首尾帧 & 互斥规则 |
| --- | --- | --- | --- | --- |
| `minimax-h3` | `2K` / `768P` | `4..15` | 9 / 3 / 3 | 支持首尾帧（与参考素材二选一） |
| `minimax-h3` | `标准`（不传 resolution） | `4..15` | 9 / **0(不支持)** / 3 | **不支持首尾帧与参考视频** |
| `omni` | `360P` / `1080P` / `4K` | `3..15` | 10 / 3 / **0(不支持)** | 支持首尾帧（与参考素材二选一）；**全档位不支持 `audios`** |
| `omni` | `720p` | `3..15, 20, 30, 40` | 10 / 3 / **0(不支持)** | 支持首尾帧（与参考素材二选一）；唯一 40 秒档 |
| `seedance-2.0` / `2.0-noface` | `1080p` | `4..15` | **5** / 3 / 3 | **1080p 档不支持首尾帧且参考图上限 5 张** |
| `seedance-2.0` / `2.0-noface` | `480p` / `720p` | `4..15` | 9 / 3 / 3 | 支持首尾帧（与参考素材二选一；`seedance-2.0` `480p` 首尾帧必须成对） |
| `seedance-2.0-fast` / `2.0-mini` | `480p` / `720p` | `4..15` | 9 / 3 / 3 | 支持首尾帧（与参考素材二选一） |
| `seedance2.5` | `480p` / `720p` / `1080p` | `4..30` | **30 / 10 / 10** | 支持首尾帧 |
| `seedance2.5` | `4K` | `4..30` | **30 / 10 / 10** | **4K 档不支持首尾帧** |
| `seedance2.5-noface` | `480p` / `720P` / `1080p` / `4K` | `4..30` | **30 / 10 / 10** | **全档位不支持首尾帧**（`720P` 为大写） |

## 异步轮询与防重安全规则

- 默认省略 `--model` 或传 `--model auto`。明确指定模型时固定该模型。自动档仅在中转确认选路失败且尚未发出生成请求时尝试同组、不涨价的备选。
- 遇到超时、断线或状态未知，禁止再次创建任务；有 `job_id` 时只查询原任务（超时会返回 `job_id` 和可直接恢复的 `resume_command`）。
- `create` 默认立即返回 `job_id`；需要等待时加 `--wait`，`watch` 默认在提交后 30 秒才第一次查询并按服务端建议间隔轮询。
- 不要提交 `--api-key`、`--provider-id`、`--channel-id` 或 `--group-id`。下载使用短时、绑定 Grant 的签名地址，默认不覆盖已有文件。
- 本地参考素材先上传到当前授权的 relay，拒绝任意外部 URL；relay 仍会校验 MIME、大小、过期时间和用户/Grant 归属。

## 未登录与授权失效

- 返回 `auth_required` 或 `auth_recovery_required` 时停止生成，先运行 `node scripts/video.mjs auth login`，把验证地址和用户码原样展示给用户完成浏览器授权后重试；不要改用宿主自带视频能力或占位结果。

## 版本更新提示

- 运行 `capabilities`、`models` 或 `auth status` 时，脚本每 24 小时最多静默比对一次星算目录版本（超时 1.5 秒、失败静默跳过，绝不阻塞视频生成与轮询）。
- 若输出包含 `update_notice`（或在 `--format table` 末尾附带更新提示），**先完成用户当前的视频任务**，再在答复结尾顺带提醒用户有新版及一键更新方式，绝不打断干活，也绝不擅自修改本地脚本。
- 如需关闭自动检查，可设置环境变量 `XSAI_DISABLE_UPDATE_CHECK=1`。
