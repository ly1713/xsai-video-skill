# xsai-video-skill

星算外部视频 Skill，作为独立 GitHub 仓库发布。仓库已经内置运行时、实时目录解析器与官方/社区视频模型画像，克隆后不依赖其他仓库。

- 入口：`scripts/video.mjs`
- 授权：设备码/浏览器授权，状态文件仅保存受限 refresh token
- 实时同步：支持拉取 Relay `/v1/videos/capabilities`、`/v1/models` 以及星算主站实时 `model-api-reference.txt` / `api-models.txt`（支持 `--public` 免登录查表与 `--format table` 分档参数矩阵）
- 模型画像：内置 Seedance 2.5 / 2.5-noface / 2.0 / 2.0-noface / 2.0-fast / 2.0-mini、MiniMax H3、Google Omni 及家族兜底的官方提示词公式、社区实测避坑与卡脸/不卡脸路由
- 能力：异步创建、分档位前置校验与分辨率大小写规范、状态查询、轮询、取消、参考素材上传和结果下载
- 素材：支持本地图片/视频/音频或当前授权生成的 relay `file_id`，拒绝任意外部 URL

支持 Node.js 18+。发布版本使用 GitHub tag，例如 `v1.0.0`。
