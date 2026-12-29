# 推理等级中文显示

将 DeepSeek Harness（DSH）输入框模型菜单里的推理等级名称显示为中文。无需修改模型或推理设置。

## 安装

在 [GitHub Releases](https://github.com/over12138/dsh-reasoning-zh-cn/releases/latest) 下载两个安装包，把 `.tgz` 文件的**本地绝对路径**填入 DSH 的「插件 → 添加插件」（无需解压；若浏览器下载后双击解包，则选解包出的 `.tgz`）：

1. `dsh-reasoning-zh-cn-updater-*.tgz`：先安装独立更新组件。
2. `dsh-reasoning-zh-cn-*.tgz`：再安装中文显示主插件。

两个包都来自本仓库的同一个正式版本。首次安装无需 npm 账号，不发布到 npm。本机 DSH 0.4 的内置下载器可能因证书链无法直接下载 GitHub CDN 资源，所以首次安装推荐使用本地路径；安装更新组件后，它会验证发布包后交给 DSH 安装。

主插件包名是 `dsh-reasoning-zh-cn`，避免与 npm 上已有的同名第三方插件混淆。主插件的界面包装会等待原生模型选择器注册后再生效，因此 DSH 重启后无需手动停用再启用插件。

## 自动更新

更新组件会在 DSH 启动约 15 秒后检查本仓库最新正式发布，从 `compatibility.json` 选出声明兼容当前 DSH 版本的稳定版，再通过 DSH 官方插件管理器替换主插件。检查由脱离 HMR 启动事务的定时器触发。即使主插件因 DSH 升级而被停用，更新组件也能运行；更新完成后中文等级显示自动恢复，无需手动重装。

它不会更新其他插件，不会修改 DSH 安装目录，也不会自动重启应用。离线时只跳过本轮，下次启动再查，状态见缓存中的 `status.json`。更新组件本身不自动更新；若其依赖的 DSH 接口发生破坏性变化，需要手动更新。

## 已验证

- DSH `0.3.0-rc.5`：中文等级显示可用。
- DSH `0.4.0-rc.1`：模型菜单显示「高」「低」「最高」等中文；已在本机验证更新组件自动把主插件从 `1.1.2` 升级到 `1.1.4`，再从缓存中的安装来源升级到 `1.1.5`、`1.1.6`。升级后重载界面，中文显示正常；回滚到旧 Release 的逻辑有自动测试。
- 重启后不生效问题已在 `1.1.7` 修复：主插件会等待原生模型选择器的插槽声明和注册，无论两者加载先后都自动生效。已用真实界面的冷加载及临时可见标记验证，包含及时重新启用和卸载恢复。
- 检查状态保存在 `DSH_HOME/cache/dsh-reasoning-zh-cn/status.json`（默认 `~/.dsh/cache/dsh-reasoning-zh-cn/status.json`），包含运行时版本、是否有更新及失败原因。

支持范围以各版本主插件 `engines.dsh` 为准。发布包、兼容清单和校验和由仓库脚本生成，不依赖 npm。

## 开发与发布

```sh
node --test tests/*.test.mjs
node scripts/release.mjs dist
```

更新 `packages/*/package.json` 的版本和根目录 `VERSION`，运行 `node --test tests/*.test.mjs` 和 `node scripts/release.mjs dist`，然后创建 GitHub Release 并上传 `dist/` 中的 `compatibility.json`、两个 `.tgz` 和校验和。归档头使用固定时间戳，同一份源码重建应得到相同字节和校验和；默认构建会把清单历史写回仓库根目录的 `compatibility.json`，发布前需把它提交到仓库。发布说明中记录新增 DSH 兼容版本。清单必须列出每个仍受支持的主插件旧版本及其 `compatibleWith`，供不同 DSH 版本选择更新目标。不要把带缺陷的安装包留在 Releases 中：修订必须递增版本，并仅保留经过格式校验的包。

主插件源码在 [`packages/dsh-reasoning-zh-cn`](packages/dsh-reasoning-zh-cn)，更新组件在 [`packages/dsh-reasoning-zh-updater`](packages/dsh-reasoning-zh-updater)。

客户端回归测试在 [`tests/client.test.mjs`](tests/client.test.mjs)，覆盖冷启动时原生选择器迟到注册、已声明但稍后注册、热替换不重复包装、卸载恢复和旧版 DSH 回退。
