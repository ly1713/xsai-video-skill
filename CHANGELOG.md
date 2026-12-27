# Changelog

## 1.6.0 - 2026-12-27

- **使用中更新提醒与一键自升级**：`runtime/runtime.mjs` 升级至 `0.8.0`，新增 `check-update` 与 `upgrade [--force]`（优先走星算镜像 `dl.xsai5.xyz`，回落 GitHub raw，校验仓库与标签并防路径穿越，全量暂存后原子覆盖且保留 `.xsai-runtime.json`/`auth.json`）；`create`/`watch`/`download` 一并接入 24 小时无感 `update_notice` 提醒。
- **提示词手册与报错自修**：新增 `references/prompt-playbook.md`（6 大热门场景模板 + 各模型官方公式与反例，含冒号对白防硬字幕规则）并加入安装清单；参数校验失败或网关 400 自动回显 `allowed_parameters` 分档位摘要。
- **Relay `variants[]`/`inputProfiles[]` 与全参数支持**：`runtime/catalog.mjs` 完整解析 `variants[]` 和 `inputProfiles[]`；去掉废弃 `duration` 字段，只发 `seconds`（固定时长档自动省略并拦截显式传参）；接上 `inputProfiles` 联合校验；补齐 `--generate-audio`/`--audio`、`--seed`、`--negative-prompt`、`--camera-movement`、`--style`/`--style-preset`/`--custom-style`、`--skill-preset`/`--custom-skill`、`--mute-voice`、`--prompt-extend`、`--watermark`、`--previous-video`（仅公网 `https://`）、`--extra-param`、`create --wait --output` 与 `watch --output`；上传参考超时放宽至 120s。
- **模型画像更新与安全错误提示**：补齐 `happywan`、`muse-video-60s`、`muse-video-2.0`、`kling-4.5` 画像；已登记安全错误码附带脱敏提示、`param`、`request_id` 与 `hint`。

## 1.5.1 - 2026-12-14

- **命令行 24 小时无感版本提醒**：`runtime/runtime.mjs` 升级至 `0.7.0`（与生图/查询技能逐字节一致），在 `capabilities`、`models` 与 `auth status` 中每 24 小时最多静默检查一次星算插件目录版本（1.5 秒超时、断网/失败静默忽略、本地缓存于授权状态目录的 `update-check.json`、`XSAI_DISABLE_UPDATE_CHECK=1` 可关闭）；发现新版时附带 `update_notice` 字段（或表格末尾提示），由 Agent 完成当前任务后顺带提醒升级，绝不阻塞干活。
- **元数据与测试**：`scripts/video.mjs` 导出 `SKILL_VERSION = "1.5.1"`，`SKILL.md` 新增版本更新提示约定，`test/auth-runtime.test.mjs` 补齐缓存命中、版本大小比对、超时降级与环境变量开关测试。

## 1.5.0 - 2026-12-14

- **实时模型与参数同步**：新增 `runtime/catalog.mjs`，合并中转 `/v1/videos/capabilities`、`/v1/models` 与主站公开参考 `model-api-reference.txt`/`api-models.txt`，新增 `capabilities` 与 `models --public --format table` 实时档位参数表，支持家族规则兜底未收录新模型。
- **官方用法公式与社区实战画像**：`references/model-profiles.json` 升级至 schema v2，覆盖现网 8 款模型（`seedance2.5`、`seedance2.5-noface`、`seedance-2.0`、`seedance-2.0-noface`、`seedance-2.0-fast`、`seedance-2.0-mini`、`minimax-h3`、`omni`）；`auto` 档动态结合时长、音频、首尾帧、无真人约束与草稿省钱意图选模，不再向 `prompt` 拼接中文元指令；统一 `--seconds`/`--duration` 与 `--audio=false` 解析、按档位本地校验并自动规范化分辨率大小写、禁止绕过上传的裸 `first_frame_url`。
- **OAuth 授权运行时根源修复**：`runtime/runtime.mjs` 升级至 `0.6.0`（与生图/查询技能逐字节一致），支持独立原子锁与死锁回收、`refresh_in_flight` 崩溃恢复保护、跨源防 `refresh_token` 泄露、失效态 `auth login` 单次自动重登、设备轮询瞬断重试、双官方源对称信任、内存缓存状态键校验与 401 清理重试，以及 `download` 单次刷新。
- **自动选路与防重提交**：包含自 1.4.2 以来的自动档选路请求头 `x-xsai-media-routing: auto` 与视频提交幂等键 `Idempotency-Key`。
- **安装清单与测试**：`plugin-catalog.json` 安装清单新增 `runtime/catalog.mjs`；测试扩展至 `test/cli-contract.test.mjs` 与 `test/auth-runtime.test.mjs`（18 项用例）。

## 1.4.2 - 2026-12-09

- `npm test` 改成显式文件路径 `node --test test/cli-contract.test.mjs`。原来的
  `node --test test/` 在 Windows 上会把 `test` 当成模块名去 resolve，直接报
  `Cannot find module ...\test` —— 技能本身在 Windows 上已经能用了，但开发者照着
  README 跑测试会以为代码坏了。
- 本次无行为变更，脚本逻辑与 1.4.1 完全一致。

## 1.4.1 - 2026-12-09

- **修掉含空格、中文安装路径下技能静默失效**：入口判断用的是 `file://${process.argv[1]}`，
  含空格时 `import.meta.url` 是百分号编码的 `%20`，两者永不相等，`main()` 一行不执行、
  退出码还是 0。Windows 上 `C:\...` 与 `file:///C:/...` 同样不相等，按此推理该技能在 Windows
  上完全不可用。改用 `pathToFileURL(process.argv[1]).href`，与 `xsai-search` 保持一致。
- **`--confirm-spend=false` 曾能绕过长视频费用确认**：`--x=y` 通用分支存的是字符串 `"false"`，
  在 JS 里是真值，于是「显式关掉确认」反而通过了 9 秒以上的费用校验。现在布尔标志只接受
  `true/false/1/0/yes/no/on/off`，其它值报 `invalid_request`。`--wait=false` 同源问题一并修掉。
- **`--duration` 参加本地整数校验**：以前 `--duration abc` 得到 `NaN` 并被序列化成 `null`
  （服务端视为「没填时长」），`8.5` 原样发出，`-5` / `0` 被悄悄夹成 1。现在要求大于 0 的整数秒。
- 新增 `test/cli-contract.test.mjs`（11 个用例），覆盖三个坑以及轮询超时的 `job_id` /
  `resume_command` 契约；`npm test` 可直接复跑。
- **Windows 真机已验证**（Node v24.20.0）：同一份代码，1.4.0 在 `C:\Users\...` 下执行
  `node scripts\video.mjs help` 无任何输出、退出码 0；1.4.1 在中文用户名安装路径
  （`\.xingsuan\skills\`）下正常输出，全部 11 个用例在 Windows 上通过。


## 1.4.0 - 2026-10-21

- 首次调用未登录时返回可执行的 `auth_required` 提示，直接给出 `auth login` 命令，不再让宿主自行猜测下一步。
- 授权过期、被撤销或账户切换时统一返回 `auth_recovery_required`，不再误报成「视频服务暂时不可用」。
- 安装目录声明 `auth: oauth`，网页安装提示词要求安装后核验授权状态；未授权只能报告「已安装、待授权」。

## 1.3.0 - 2026-09-17

- **修掉「在星算助手里授权过了，到 Codex/Claude 里用还要再授权一次」**：授权状态目录是按
  `sha256(auth_base_url + "\n" + base_url)` 命名的，而客户端用它当时连接的地址去写、技能
  却只会用写死的生产地址去找 —— 开发实例（以及以后任何非生产后端）里两边落进两个不同目录。
  现在安装器会把这对地址写进技能目录的 `.xsai-runtime.json`，技能优先按它算目录，两边对齐。
- 读不到 /. 写坏了那份配置时**回落到原来的生产默认地址**，老技能、手抄安装的技能行为不变。
- 状态文件里指向别处的地址依旧被拒绝：注入地址不是新的信任口子。

## 1.2.0 - 2026-09-16

- 修复一次网络抖动就把授权状态永久毒化：只有授权真的失效(invalid_grant/401)才会要求重新授权，断网、超时、5xx 现在会保留可重试状态。
- auth login 现在能在授权状态损坏时自愈，重新走一次设备授权，不再被同一标记挡回。
- 恢复授权时不再递交可能已被消费的旧 refresh_token，避免触发 refresh replay 把整个共享 Grant 撤销。
- 不带 --scope 的 auth login 直接申请该技能的完整权限，不再出现"登录成功但查余额 403"的往返。
- 权限不足时返回可执行的修复提示(scope_required)，不再是一句看不出下一步的失败。
- SKILL.md 补中文触发词，宿主 agent 更容易命中；新增 agent-directive.md，安装时注入宿主常驻指令，确保技能真的被调用。

## 1.1.0 - 2026-09-09

Shared suite OAuth runtime, one shared permission grant, and crash-safe refresh state.


## 1.0.1 - 2026-09-09

- 修复主站设备授权域与 Relay API 域分离。
- 视频任务提交后默认 30 秒再查询，支持瞬时网络重试、服务端建议间隔、进度回调和可恢复超时。
- 结果下载改为受信任域名校验与流式写盘。

## 1.0.0 - 2026-09-08

- 首次发布独立 GitHub 仓库版本。
- 支持视频模型路由、异步任务、轮询、取消、素材上传和下载。
- 内置 runtime 与视频模型画像。
