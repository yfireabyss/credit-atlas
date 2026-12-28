import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { consoleHtml } from './console.js';

test('控制台八个页面与登录结构完整，内联 JavaScript 语法有效', () => {
  const html = consoleHtml({ adminUser: '</script><script>alert(1)</script>' });
  for (const view of ['overview', 'accounts', 'checkins', 'devices', 'models', 'keys', 'usage', 'settings']) {
    assert.match(html, new RegExp(`data-nav="${view}"`));
  }
  assert.match(html, /name="pass" type="password"/);
  assert.match(html, /name="checkinEnabled"/);
  assert.ok(!html.includes('</script><script>alert(1)</script>'));
  const match = html.match(/<script>\nfunction bootstrapCreditAtlas[\s\S]*?<\/script>/);
  assert.ok(match, '必须包含控制台启动脚本');
  const script = match[0].replace(/^<script>/, '').replace(/<\/script>$/, '');
  assert.doesNotThrow(() => new vm.Script(script));
});
