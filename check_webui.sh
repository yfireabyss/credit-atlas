#!/bin/bash
# 提取页面里的 <script> 做语法校验（模板字符串里的 \n 会变成真换行，必须按提取后的内容校验）
cd "$(dirname "$0")"
node --input-type=module -e "
import { uiHtml } from './lib/webui.js';
import fs from 'node:fs';
const m = uiHtml().match(/<script>([\s\S]*?)<\/script>/);
if(!m){ console.error('没找到 script 块'); process.exit(1); }
fs.writeFileSync('/tmp/_ui_check.js', m[1]);
" && node --check /tmp/_ui_check.js && echo "★ 页面 JS 语法正确"
