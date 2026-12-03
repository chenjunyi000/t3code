# Codex 账号面板与 DeepSeek Harness

基于 T3 Code 的 `windows-zh` 分支设计。PandaCode 0.3.100 的 `docs/providers.md`、`src-tauri/src/account_pool.rs` 和 `src-tauri/src/providers/deepseek.rs` 用于核对多账号与 ACP 行为。本地 dsh-agent-hub 的 `src/account-quota-panel.js` 和 `src/codex-quota.js` 用于核对重置卡的确认及超时处理。

## Codex 账号面板

| 入口 | 用户操作 | T3 Code 接入点 |
| --- | --- | --- |
| 聊天输入框旁的 Codex 账号入口 | 查看当前账号，点选另一个账号并保留该账号可用的当前模型 | `ModelPickerContent` 已使用 provider instance ID 和模型 ID 选择运行目标 |
| 设置 → 提供方 → Codex | 添加账号、重新登录、管理账号别名 | `CodexSetupSection` 和 `AddCodexAccountDialog` |
| 账号菜单和额度页 | 查看窗口剩余量、重置时间和可用卡数，指定账号后确认用卡 | `UsageLimitsPooled`、`ResetCreditDialog`、`useResetCredit` |

账号列表按当前运行环境过滤。用现有 `environmentId + providerInstanceId` 选择账号，每个受管登录使用独立的认证目录。新草稿可立即换账号。已在运行的回合保持原账号，已有线程下一回合的切换交给现有模型切换和恢复路径处理。遇到无法恢复的线程给出新开线程入口。目标账号没有当前模型时，让用户选择可用模型，再一次提交账号和模型。第一版提供手动切换，PandaCode 的自动账号池和文件迁移可单独评估。

### 重置卡的确认和回查

T3 Code 已有 `CodexDriver.consumeResetCredit` 和 `ResetCreditCoordinator`，通过 Codex app-server 的 `account/rateLimitResetCredit/consume` 消费卡。新增账号入口复用现有 RPC、权限和额度组件。只读刷新继续走 `account/rateLimits/read`。

1. 确认框展示账号别名、可识别的账号信息和当前额度，目标包含运行环境、实例和已确认的登录身份。后端从实例解析认证目录。
2. 登录或额度快照变化时，重新读取并让用户确认。服务端用真实认证目录以及可用的稳定账号标识判断并发作用域，核对 Windows 大小写和目录别名。使用已有协调器串行化请求，同一次不确定的消费沿用原幂等键。
3. 服务端确认后刷新额度和卡数。结果未知时显示“待核对”，允许只读刷新。评估协调器在服务重启后的行为，若幂等键当前只存在内存，新增跨重启重试前先持久化待核对记录。

验收必须覆盖两个独立账号、同一目录的两个实例、确认时换登录、双击、请求超时和余额刷新失败。消费用协议替身验证，确保只对确认的账号发送一次逻辑消费。

## DeepSeek Harness

添加提供方时，在 **Show more → DeepSeek Harness** 选中预设。在所选运行环境中需要安装 `@deepseek-ai/dsh`，向导会预填可编辑的本地 ACP 命令 `dsh` 与两个独立参数 `--profile`、`acp`。远端环境使用远端的可执行文件和登录。ACP 返回的模型 ID 原样传递，推理强度从 `thought_level` 配置项读取。

Windows 复用 T3 Code 的可执行文件解析路径，验证 npm 安装生成的 `dsh.cmd`、带空格的路径和参数边界。权限审批、文件访问和取消沿用 ACP 适配器，探测沿用已有的 DeepSeek 临时会话历史处理。验收包括未安装、未登录、已登录后读取模型、一次完整聊天和会话恢复。 [DeepSeek CLI 文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cli-help.zh.md)

## 持续同步

- 保留 `main` 用于跟踪上游，功能存放于 `windows-zh`。沿用 [Windows 同步流程](./windows-zh.md)，合并前保持工作区干净。
- DeepSeek 预设、Codex 账号入口和消费保护使用独立提交。共享模型继续沿用 T3 Code 的 provider instance 与 ACP contracts。PandaCode 更新时核对行为差异和协议测试，沿用 fork 自己的实现。
- 每次同步验证账号隔离和重置卡模拟消费、DeepSeek ACP 探测、词库检查及 Windows x64 打包。同步涉及现有账号设置时，用安装前保存的配置验证升级和再次启动。
