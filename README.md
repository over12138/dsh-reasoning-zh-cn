# 推理等级中文显示

将 DeepSeek Harness（DSH）输入框模型菜单里的推理等级名称显示为中文。无需修改模型或推理设置。

## 安装

在 [GitHub Releases](https://github.com/over12138/dsh-reasoning-zh-cn/releases/latest) 下载两个安装包：

1. `dsh-reasoning-zh-cn-updater-*.tgz`：先安装独立更新组件。
2. `dsh-reasoning-zh-cn-*.tgz`：再安装中文显示主插件。

DSH 的「插件 → 添加插件」可接受 HTTPS `.tgz` 地址，也可以下载后填写本地安装包路径。两个包都来自本仓库的同一个正式版本。首次安装无需 npm 账号，不发布到 npm。

主插件包名是 `dsh-reasoning-zh-cn`，避免与 npm 上已有的同名第三方插件混淆。

## 自动更新

更新组件会在 DSH 重启后检查本仓库最新正式发布，从 `compatibility.json` 选出声明兼容当前 DSH 版本的稳定版，再通过 DSH 官方插件管理器替换主插件。即使主插件因 DSH 升级而被停用，更新组件也能运行；更新完成后中文等级显示自动恢复，无需手动重装。

它不会更新其他插件，不会修改 DSH 安装目录，也不会自动重启应用。离线时只跳过本轮，下次启动再查。更新组件本身不自动更新；若其依赖的 DSH 接口发生破坏性变化，需要手动更新。

## 已验证

- DSH `0.3.0-rc.5`：中文等级显示可用。
- DSH `0.4.0-rc.1`：模型菜单显示「高」「低」「最高」等中文。

支持范围以各版本主插件 `engines.dsh` 为准。标签 `v*` 通过 GitHub Actions 生成发布包、兼容清单和校验和，不依赖 npm。

## 开发与发布

```sh
node --test tests/*.test.mjs
node scripts/release.mjs dist
```

更新 `packages/*/package.json` 的版本和根目录 `VERSION`，提交并推送标签 `vX.Y.Z`，工作流会运行测试、构建 `.tgz` 并创建 GitHub Release。手动上传时须同时上传 `compatibility.json` 和两个 `.tgz`。

主插件源码在 [`packages/dsh-reasoning-zh-cn`](packages/dsh-reasoning-zh-cn)，更新组件在 [`packages/dsh-reasoning-zh-updater`](packages/dsh-reasoning-zh-updater)。
