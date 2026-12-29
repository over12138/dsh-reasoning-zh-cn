# 推理等级中文显示 · 更新组件

这是「推理等级中文显示」主插件的独立更新组件，不是通用的插件市场或自动更新器。

## 行为

- 安装后在 DSH Host 启动约 15 秒后检查一次 [本仓库的 GitHub Releases](https://github.com/over12138/dsh-reasoning-zh-cn/releases)。
- 仅管理包名 `dsh-reasoning-zh-cn`，仅接受本仓库 `releases/download` 下的稳定版本 `.tgz`。
- 读取发布的 `compatibility.json`，要求目标版本的 `compatible` 为 `true` 且 `compatibleWith` 精确包含当前 DSH 版本，才安装。
- 当前 DSH 版本取自运行中的 `pluginManager.profile.runtimeVersion`，也就是宿主报告的正在运行的版本，而不是本插件或 profile 清单的版本。
- 使用系统信任的根证书校验 HTTPS，从本仓库下载发布包并验证兼容清单里的 SHA-256，保存到 `DSH_HOME/cache/dsh-reasoning-zh-cn/`；不使用 `NODE_TLS_REJECT_UNAUTHORIZED=0`。
- 使用 DSH 官方的 `pluginManager.listBundles`、`removeBundle`、`installBundle`，将校验过的本地安装包交给官方管理器安装、校验版本并恢复失败，不直接改 profile 文件。
- 更新检查由脱离 HMR 启动事务的定时器触发。DSH 的 HMR 会禁止嵌套事务；如果从插件激活时继承的定时器里直接调用官方管理器，移除会报 `HMR transactions cannot be nested`。更新器使用 HMR 服务自带的 `executing.exit` 启动定时器，安装/移除仍完全交给官方管理器。
- 更新失败时恢复上次可用的 Release；不会自动重启 DSH。
- 跳过手动停用的插件、本地目录安装、其他来源的包和其他插件；不更新自己。
- 每次检查的结果写入 `DSH_HOME/cache/dsh-reasoning-zh-cn/status.json`（默认 `~/.dsh/cache/dsh-reasoning-zh-cn/status.json`），包括当前版本、目标版本、结果与错误原因。此文件只用于诊断，不参与更新决策。

## 配置

可在 DSH 的插件配置中设置：`enabled`（默认 `true`）、`delayMs`（默认 `15000`）。设置 `intervalMs` 可额外启用周期检查（至少 60000 毫秒）。只做启动检查即可覆盖重启后的 DSH 升级。

## 限制

自动更新依赖 DSH 的插件管理接口、HMR 隔离定时器的实现与 GitHub Releases 可访问性。若未来 DSH 破坏了这些接口、无法启动更新组件本身，或 GitHub 不可达，需要手动安装新版更新组件或主插件。更新组件声明接受 `0.4.0-rc.1` 及之后版本；主插件只声明经过验证的范围，由更新组件负责替换为与当前 DSH 兼容的稳定发布。

手动安装请下载 Release 中的 `.tgz`，在 DSH「插件 → 添加插件」填写本地绝对路径。本机 DSH 0.4 的内置下载器可能因证书链拒绝 GitHub CDN；更新器自带的下载器不依赖该系统信任差异。
