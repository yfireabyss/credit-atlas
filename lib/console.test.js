import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { consoleHtml } from './console.js';

test('控制台九个页面、平台配色与旧看板能力迁移完整，内联 JavaScript 语法有效', () => {
  const html = consoleHtml({ adminUser: '</script><script>alert(1)</script>' });
  for (const view of ['overview', 'accounts', 'devices', 'analytics', 'ledger', 'models', 'keys', 'usage', 'settings']) {
    assert.match(html, new RegExp(`data-nav="${view}"`));
  }
  assert.ok(!html.includes('data-nav="checkins"'), '签到中心应合并进总览与账号池');
  assert.ok(!html.includes('legacy=1'), '新版界面不再保留旧看板入口');
  assert.match(html, /data-action="run-checkins"/);
  assert.match(html, /data-action="checkin-account"/);
  assert.match(html, /data-action="mcp-key-delete"/, 'MCP API Key 表格应提供删除按钮');
  assert.match(html, /mcp-key-delete.*permanent|permanent.*mcp-key-delete/s, '删除按钮应调用永久删除接口');
  assert.match(html, /function ptag/);
  assert.match(html, /workbuddy:'#6ea8ff'/);
  assert.match(html, /trae:'#3ddba8'/);
  assert.ok(!/minimax/i.test(html), '控制台不应再出现 MiniMax');
  assert.match(html, /name="pass" type="password"/);
  assert.match(html, /name="checkinEnabled"/);
  assert.ok(!html.includes('</script><script>alert(1)</script>'));
  const match = html.match(/<script>\nfunction bootstrapCreditAtlas[\s\S]*?<\/script>/);
  assert.ok(match, '必须包含控制台启动脚本');
  const script = match[0].replace(/^<script>/, '').replace(/<\/script>$/, '');
  assert.doesNotThrow(() => new vm.Script(script));
});
