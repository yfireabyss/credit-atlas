# 后端插件目录
运行期从 `PLUGIN_DIR` 加载符合 `lib/hot-reload.js` 热插拔契约的插件：
- `module.exports = { id, capabilities, routes, onLoad }`
- 上传/更新后调用 `POST /api/hot-reload/apply` 或由定时检测自动加载，不重启后端容器。
