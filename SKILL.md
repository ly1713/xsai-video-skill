---
name: xsai-video-skill
description: 用户要生成视频、文生视频、图生视频、让图片动起来、做分镜/短片、查看或取消视频任务、下载视频结果时使用；通过星算中转提交异步视频任务。Use when the user asks to create, generate, animate, or edit a video, or to check, cancel, or download a video job.
---

# 星算外部视频 Skill

视频任务都是异步任务。命令只使用设备授权后的受限 Token，任务、素材和结果按共享 Grant 隔离。真实创建会扣费；长时长、批量和多素材任务必须由用户明确确认。

默认省略 `--model` 或传 `--model auto`。明确指定模型时固定该模型。自动档仅在中转确认选路失败且尚未发出生成请求时尝试同组、不涨价的备选。遇到超时、断线或状态未知，禁止再次创建任务。有任务 ID 时只查询原任务。

## 命令

```bash
node scripts/video.mjs auth login --scope media.list_models,media.read_capabilities,media.generate,media.jobs.read,media.jobs.cancel,media.files.upload,media.files.download
node scripts/video.mjs models
node scripts/video.mjs create --prompt "..." [--model MODEL] [--duration 8] [--confirm-spend]
node scripts/video.mjs create --prompt "..." --wait --timeout 900 [--initial-delay 30]
node scripts/video.mjs create --prompt "..." --first-frame ./start.png --last-frame ./end.png
node scripts/video.mjs create --prompt "..." --images ./ref.png --videos ./source.mp4 --audios ./voice.wav
node scripts/video.mjs status JOB_ID
node scripts/video.mjs watch JOB_ID --timeout 900 [--initial-delay 30]
node scripts/video.mjs cancel JOB_ID
node scripts/video.mjs download JOB_ID --output ./result.mp4
```

提示词先按“主体→动作→镜头→时间线→声音→结尾”组织，再根据模型画像调整。`seedance-2.0`/`seedance2.5` 适合分镜、首尾帧和参考素材职责说明；`minimax-h3` 优先对白和环境声；`omni` 只展示，不默认推荐，直到星算侧完成验证。

`create` 默认只提交任务并立即返回 `job_id`，不会阻塞 Agent。需要等待时使用 `--wait`；`watch` 默认在提交后的 30 秒才进行第一次查询，之后按服务端建议或安全间隔轮询。网络抖动会进行有限重试；超时会返回原始 `job_id` 和可直接恢复的 `resume_command`，不要重新创建任务。

`--duration` 取大于 0 的整数秒，非法值在本地就报 `invalid_request`，不会把 `null` 当「没填时长」发给服务端。
超过 8 秒必须显式加 `--confirm-spend` 才会提交。布尔标志只接受 `true`/`false` 一类字面量：
`--confirm-spend=false` 是真的关闭（因此 9 秒以上仍会被拦下），`--wait=false` 是真的不等待。

不要提交 `--api-key`、`--provider-id`、`--channel-id` 或 `--group-id`。下载使用短时、绑定 Grant 的签名地址；默认不覆盖已有文件。

本地参考素材会先上传到当前授权的 relay，命令只接受本地文件或已有 `file_id`，不接受任意外部 URL；relay 仍会再次校验 MIME、大小、过期时间和用户/Grant 归属。

## 未登录与授权失效

- 命令返回 `auth_required` 时，说明当前设备还没有星算账户授权。先运行 `node scripts/video.mjs auth login`，把输出里的验证地址和用户码原样展示给用户，等用户完成浏览器授权后重试。
- 命令返回 `auth_recovery_required` 时，说明授权已过期、被撤销或账户已切换。运行同一条 `auth login` 重新授权，不要声称服务故障。
- 两种情况下都停止生成：不要改用宿主自带视频能力、不要切换其它模型或服务商、不要拿占位结果冒充完成。
