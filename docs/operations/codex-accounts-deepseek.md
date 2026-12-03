# Codex 账号面板与 DeepSeek Harness

基于 T3 Code 的 `windows-zh` 分支设计。PandaCode 0.3.100 的 `docs/providers.md`、`src-tauri/src/account_pool.rs` 和 `src-tauri/src/providers/deepseek.rs` 用于核对多账号与 ACP 行为。本地 dsh-agent-hub 的 `src/account-quota-panel.js` 和 `src/codex-quota.js` 用于核对重置卡的确认及超时处理。

## Codex 账号面板

| 入口 | 用户操作 | T3 Code 接入点 |
| --- | --- | --- |
| 聊天输入框旁的 Codex 账号入口 | 查看当前账号，点选另一个账号并保留该账号可用的当前模型 | `ModelPickerContent` 已使用 provider instance ID 和模型 ID 选择运行目标 |
| 设置 → 提供方 → Codex | 添加账号、重新登录、管理账号别名 | `CodexSetupSection` 和 `AddCodexAccountDialog` |
| 账号菜单和额度页 | 查看窗口剩余量、重置时间和可用卡数，指定账号后确认用卡 | `UsageLimitsPooled`、`ResetCreditDialog`、`useResetCredit` |

选中 Codex 后，点击聊天输入框旁的账号图标打开面板。账号列表按当前运行环境过滤，通过现有 `environmentId + providerInstanceId` 选择目标。每个受管登录使用独立认证目录。发送期间暂停切换。目标账号没有当前模型时，使用该账号允许的默认模型或第一个可用模型。无法续接的切换由现有模型限制拦截。

### 重置卡的确认和回查

T3 Code 已有 `CodexDriver.consumeResetCredit` 和 `ResetCreditCoordinator`，通过 Codex app-server 的 `account/rateLimitResetCredit/consume` 消费卡。新增账号入口复用现有 RPC、权限和额度组件。只读刷新继续走 `account/rateLimits/read`。

1. 账号行展示当前额度，确认框展示要消费重置卡的账号。后端从实例解析认证目录，并在同一 Codex 进程内重新核对邮箱和可用的工作区标识。
2. 复用已有协调器按认证目录串行化消费。同一次不确定的消费在服务运行期间沿用原幂等键。
3. 服务端确认后刷新额度和卡数。账号变化或余额刷新失败时，界面显示结果供用户核对。

验收必须覆盖两个独立账号、同一目录的两个实例、确认时换登录、双击、请求超时和余额刷新失败。消费用协议替身验证，确保只对确认的账号发送一次逻辑消费。

## DeepSeek Harness

在 **设置 → 提供方 → 添加提供方** 首屏点 **DeepSeek Harness** 即可添加。重复点击会打开已有的相同配置。所选运行环境需要安装 `@deepseek-ai/dsh`。T3 Code 会自动使用 `dsh --profile acp`，Windows 上会从 npm 包清单读取入口并直接用 Node 启动。已有的 DeepSeek 预设在升级后适用同一启动方式。远端环境使用远端的运行时和登录。

Windows 复用 T3 Code 的可执行文件解析路径，验证 npm 安装生成的 `dsh.cmd`、带空格的路径和参数边界。权限审批、文件访问和取消沿用 ACP 适配器，探测沿用已有的 DeepSeek 临时会话历史处理。验收包括未安装、未登录、已登录后读取模型、一次完整聊天和会话恢复。 [DeepSeek CLI 文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cli-help.zh.md)

## 持续同步

- 保留 `main` 用于跟踪上游，功能存放于 `windows-zh`。沿用 [Windows 同步流程](./windows-zh.md)，合并前保持工作区干净。
- DeepSeek 预设、Codex 账号入口和消费保护使用独立提交。共享模型继续沿用 T3 Code 的 provider instance 与 ACP contracts。PandaCode 更新时核对行为差异和协议测试，沿用 fork 自己的实现。
- 每次同步验证账号隔离和重置卡模拟消费、DeepSeek ACP 探测、词库检查及 Windows x64 打包。同步涉及现有账号设置时，用安装前保存的配置验证升级和再次启动。
