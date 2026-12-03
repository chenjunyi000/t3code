# Windows 简体中文使用与维护

在 Windows 客户端打开 **Settings → General → Display → Language**，选择 **中文（简体）**。选择 **System default** 时，客户端按 Windows 的首选语言顺序匹配词库。找不到 Language 时，在 **Settings → About** 核对已安装应用的版本。GitHub fork 的源码和本机安装的客户端可能来自不同提交。

桌面界面复用 Web 的 GT 词库，原生菜单和启动失败界面使用 Electron 主进程的词库。校对文案分别编辑 `apps/web/src/i18n/translations/zh.json` 和 `apps/desktop/src/i18n/translations/zh.json`，保留消息键、变量和结构。新增界面字符串时，按 [上游翻译流程](../internals/14_i18n.md) 重新生成对应应用的词库。

## 同步上游

fork 的 `main` 跟踪上游，`windows-zh` 保存此适配的改动。从仓库根目录运行以下命令。

```powershell
git switch windows-zh
.\scripts\sync-windows-zh.ps1
vp install --frozen-lockfile
vp run i18n:check
vp run dist:desktop:win:x64
```

同步脚本抓取 `pingdotgg/t3code` 的 `main` 并合并到当前分支。遇到词库冲突时，以新上游英文词库的键为准，保留仍然适用的中文译文。用 `git status` 查看冲突文件，解决后运行 `git merge --continue`，也可以用 `git merge --abort` 取消这次合并。

## 获取和验收安装包

本机构建使用 [Windows 构建依赖](./00_development.md#windows-installer-prerequisites)，安装包输出到 `release/`。将 `windows-zh` 推送至 fork 后，可在 GitHub Actions 的 **Windows Chinese build** 下载 `t3code-windows-x64` 构建产物。该工作流生成未签名的原生 Windows 测试包。需要在 Windows 上运行 WSL 后端时，按 [发布手册](./03_release.md#windows-payload-topology-and-update-validation) 打包匹配架构的 Linux CLI。

安装后切换到 **中文（简体）**，检查设置、聊天和托盘或原生菜单，然后重启验证选项仍然生效。用含中文和空格的路径打开项目，再用中文输入法输入文字，确认选词回车只提交候选字。准备公开分发时，按仓库的 [品牌说明](../../TRADEMARK.md) 配置 fork 品牌和发布渠道。
