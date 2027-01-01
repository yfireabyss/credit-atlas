# 自研插件目录

本目录是**自研插件**（不走 DSH 官方插件市场的内部插件）的源文件与发布位置：

- 每个插件一个子目录：`plugins/<插件id>/`，目录内必须包含：
  - `plugin.json`：`{ "id": "my-plugin", "name": "我的插件", "version": "1.0.0", "description": "说明", "entry": "index.js" }`
  - `README.md`：**插件说明书**（必须，要求见 `docs/PLUGIN_DEV.md` 第四节）
  - 插件源码
- 每个插件有自己独立的 `version` 与开发线；发布 = 更新本目录下的插件文件并提交。
- 部署后通过控制台「自研插件管理」页（`/api/inhouse-market`、`/api/inhouse-plugins/*`）扫描本目录、安装/更新/启停/卸载；
  安装副本落在 `DATA_DIR/plugins/<插件id>/`。
- 与 **DSH 兼容插件市场**（`/api/dsh-market` + `/api/dsh-host/*`，上游是 DSH 官方插件市场）是两套并行的管理器，互不影响。
- 完整规范见仓库 `docs/PLUGIN_DEV.md`。当前目录暂无内置自研插件（0.2.x 旧 Python 插件已随 0.3.0 移除）。
