# Wiki 内置文档

0.3.0 起 Wiki 内容由内置种子写入 SQLite 表 `wiki_pages`（启动时 `ensureSeed()` 幂等导入）。
页面分级可见：`public`（所有用户）/ `admin`（管理员及以上）/ `superadmin`（仅超级管理员）。
可在控制台 Wiki 页编辑（superadmin）。
