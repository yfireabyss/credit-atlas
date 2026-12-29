import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { consoleHtml } from './console.js';

test('控制台九个页面、平台配色与旧看板能力迁移完整，内联 JavaScript 语法有效', () => {
  const html = consoleHtml({ adminUser: '</script><script>alert(1)</script>' });
  for (const view of ['overview', 'accounts', 'rotation', 'devices', 'analytics', 'ledger', 'models', 'keys', 'usage', 'settings']) {
    assert.match(html, new RegExp(`data-nav="${view}"`));
  }
  assert.ok(!html.includes('data-nav="checkins"'), '旧签到中心已迁移到「签到」与「轮换策略」');
  // 每个功能只保留一个入口：添加账号、续期在「账号管理」；签到与全部签到、轮换规则在「签到与轮换」
  assert.equal((html.match(/data-action="add-account"/g) || []).length, 1, '添加账号只能出现在账号管理页');
  assert.equal((html.match(/data-action="renew-account"/g) || []).length, 0, '账号管理页不提供单账号立即续期按钮，续期完全由到期前自动续期负责');
  assert.ok(!html.includes('data-nav="tasks"'), '签到不再是独立导航页，已并入账号管理');
  assert.ok(html.includes('id="account-checkin"'), '账号管理页内应有签到区块');
  assert.ok(!html.includes('function renderTasks'), '独立的签到页渲染函数应已合并到账号管理');
  // 轮换规则只出现在「轮换策略」页；自动管理只出现在「账号管理」页
  assert.equal((html.match(/data-action="reset-account-rotation"/g) || []).length, 1, '重置冷却只能出现在「轮换策略」页');
  assert.equal((html.match(/name="checkinEnabled"/g) || []).length, 2, '自动签到开关出现在「账号管理 → 自动管理」与账号编辑弹窗的账号级开关');
  assert.ok(html.includes('账号管理') && html.includes('签到') && html.includes('轮换策略') && html.includes('凭证与设备'));
  assert.match(html, /data-nav="rotation"/);
  assert.match(html, /id="rotation-form"/);
  assert.match(html, /id="auto-manage-form"/);
  assert.ok(!html.includes('签到与轮换'), '旧合并栏目名应已拆分为「签到」与「轮换策略」');
  assert.ok(!html.includes('legacy=1'), '新版界面不再保留旧看板入口');
  assert.match(html, /data-action="run-checkins"/);
  assert.match(html, /data-action="checkin-account"/);
  assert.match(html, /data-action="mcp-key-delete"/, 'MCP API Key 表格应提供删除按钮');
  assert.match(html, /mcp-key-delete.*permanent|permanent.*mcp-key-delete/s, '删除按钮应调用永久删除接口');
  // 访问密钥页：每类密钥只保留「冻结」「恢复」「删除」三个操作，不再出现「回收」「吊销」
  assert.ok(!/回收/.test(html), '访问密钥页不再使用「回收」这一含糊说法');
  assert.ok(!/吊销/.test(html), '访问密钥页统一使用「冻结/恢复」而非「吊销」');
  assert.match(html, /data-action="delete-key" data-id="[^"]*">'\+icon\('trash',12\)\+'冻结/);
  assert.match(html, /data-action="restore-key"/);
  assert.match(html, /data-action="mcp-key-restore"/);
  assert.match(html, /已冻结/);
  assert.match(html, /function ptag/);
  assert.match(html, /function providerOf\(/, '控制台平台元数据由 provider 插件清单驱动');
  assert.match(html, /\/api\/platform\/providers/, '控制台从插件清单接口加载平台');
  assert.match(html, /name="pass" type="password"/);
  // 移动端：viewport、底部导航、响应式表格与卡片按钮换行规则必须在
  assert.match(html, /name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"/);
  assert.match(html, /\.mobile-nav\{[^}]*display:grid/);
  assert.match(html, /\.responsive-table thead\{display:none\}/);
  assert.match(html, /\.card-head\{flex-wrap:wrap\}/);
  assert.match(html, /\.row-actions\{flex-wrap:wrap\}/);
  assert.match(html, /<div class="table-wrap" style="margin-top:10px"><table class="table" style="min-width:520px">/);
  assert.match(html, /name="checkinEnabled"/);
  assert.ok(!html.includes('</script><script>alert(1)</script>'));
  const match = html.match(/<script>\nfunction bootstrapCreditAtlas[\s\S]*?<\/script>/);
  assert.ok(match, '必须包含控制台启动脚本');
  const script = match[0].replace(/^<script>/, '').replace(/<\/script>$/, '');
  assert.doesNotThrow(() => new vm.Script(script));
});

test('模型与路由：WorkBuddy 账号直连面板已移除，模型平台按 WorkBuddy/Trae 独立启停，对外启用按钮显示已启用/未启用', () => {
  const html = consoleHtml({ adminUser: '管理员' });
  assert.ok(!html.includes('WorkBuddy 直连轮换'), '模型与路由不再出现 WorkBuddy 账号直连轮换面板');
  assert.ok(!html.includes('data-action="wb-direct-test"'), '不再有直连测试按钮');
  assert.ok(!html.includes("/api/platform/workbuddy/direct'"), '页面不再请求 WorkBuddy 账号直连数据');
  assert.ok(html.includes("toggle-model-platform"), '平台绑定提供独立启用按钮');
  assert.ok(html.includes("toggle-model-exposed"), '整条模型提供对外启用按钮');
  assert.ok(html.includes("'已启用':'未启用'") || html.includes("? '已启用' : '未启用'") || html.includes("(on?'已启用':'未启用')"), '启用按钮状态应为已启用/未启用');
  assert.ok(!html.includes('>已暴露<') && !html.includes('>未暴露<'), '暴露按钮文案改为已启用/未启用');
});

test('侧栏使用手册折叠态按钮单击直接打开帮助页（不再只展开卡片需二次点击）', () => {
  const html = consoleHtml({ adminUser: '管理员' });
  assert.match(html, /class="help-pill" data-nav="help"/, '折叠后的使用手册按钮应直接导航到帮助页');
  assert.ok(!html.includes('data-action="expand-help"'), '不再保留仅展开卡片的二次点击入口');
});

test('模型目录支持自定义对外模型名称：每行有输入框与保存按钮，说明文案说明对外使用自定义名', () => {
  const html = consoleHtml({ adminUser: '管理员' });
  assert.ok(html.includes('data-custom-name-input'), '每个模型行应有自定义模型名输入框');
  assert.ok(html.includes('data-action="save-model-name"'), '应有保存自定义模型名按钮');
  assert.ok(html.includes('自定义对外名称') || html.includes('自定义模型名'), '应有自定义名称说明');
  assert.ok(html.includes('模型 / 对外名称'), '表头应标明 模型 / 对外名称');
});

test('轮换策略页支持多级优先级与多策略方案管理', () => {
  const html = consoleHtml({ adminUser: '管理员' });
  assert.ok(html.includes('function priorityLevelsEditorHtml'), '有多级优先级条件编辑器');
  assert.ok(html.includes('data-action="rotation-add-level"'), '可添加优先级条件');
  assert.ok(html.includes('data-action="rotation-remove-level"'), '可移除优先级条件');
  assert.ok(html.includes('data-action="rotation-profile-new"'), '有新增策略方案入口');
  assert.ok(html.includes('id="rotation-form"'), '保留全局轮换规则表单');
  assert.ok(html.includes('多策略方案管理'), '页面有多策略方案管理区块');
  assert.ok(html.includes('collectPriorityLevels'), '提交时收集多级优先级');
});

test('账号管理页提供可用性检测与重新授权入口，并解释不可续期原因', () => {
  const html = consoleHtml({ adminUser: '管理员' });
  assert.ok(html.includes('data-action="probe-all-accounts"'), '应有一键检测全部账号按钮');
  assert.ok(html.includes('data-action="probe-account"'), '每个账号应可单独检测');
  assert.ok(html.includes('data-action="reauthorize-account"'), '每个账号应可发起重新授权');
  assert.ok(html.includes('function openReauthorizeModal'), '应有重新授权弹窗');
  assert.ok(html.includes('不可自动刷新（无 refreshToken）'), '应说明不可续期原因');
  assert.ok(html.includes('/accounts/probe'), '检测应调用后端检测接口');
});

test('签到区块：今日获取积分卡片、自动签到总开关（默认开启）与每账号自动签到开关', () => {
  const html = consoleHtml({ adminUser: '管理员' });
  assert.ok(html.includes('今日获取积分'), '签到区块应有今日获取积分卡片');
  assert.ok(html.includes('data-action="toggle-auto-checkin"'), '应有自动签到总开关');
  assert.ok(html.includes('data-action="toggle-account-auto-checkin"'), '每个账号应有独立自动签到开关');
  assert.ok(html.includes('checkinEnabled:want'), '总开关应调用设置接口保存 checkinEnabled');
  assert.ok(html.includes('checkinEnabled:wantAcc'), '账号级开关应调用账号接口保存 checkinEnabled');
  assert.ok(html.includes('参与自动签到'), '应显示参与自动签到的账号数');
});

test('模型与路由页新增账号-模型可用性/冻结目录与立即检测入口', () => {
  const html = consoleHtml({ adminUser: '管理员' });
  assert.ok(html.includes('function renderAccountModelFreezePanel'), '应有账号-模型可用性面板');
  assert.ok(html.includes('data-action="probe-account-models"'), '应有立即检测账号-模型按钮');
  assert.ok(html.includes('账号-模型可用性'), '应有账号-模型可用性标题');
  assert.ok(html.includes('/api/platform/accounts/model-probe'), '检测应调用无 token 消耗巡检接口');
});

test('用量分析趋势区间切换只局部刷新（不整页重绘、不重新请求接口）', () => {
  const html = consoleHtml({ adminUser: '管理员' });
  assert.ok(html.includes('function refreshTrendRange'), '应有局部刷新函数');
  assert.ok(html.includes("refreshTrendRange(rv)"), '区间按钮应调用局部刷新而非 loadView');
  assert.ok(!html.includes("state.analytics.range=rv;loadView()"), '切换区间不应触发整页 loadView');
  assert.ok(html.includes('cache.dashboard=d'), '仪表盘数据应缓存供局部重算');
  assert.ok(html.includes('id="trend-range-btns"') && html.includes('id="trend-use"') && html.includes('id="trend-get"'), '趋势按钮与两张图应有稳定 id');
  assert.ok(html.includes('id="kpi-range-use"') && html.includes('id="kpi-range-grant"') && html.includes('id="kpi-range-peak"'), '区间 KPI 应有稳定 id');
});

test('多用户界面：我的账户页、用户管理页、冻结看板页与角色导航守卫', () => {
  const html = consoleHtml({ adminUser: '管理员' });
  for (const k of ['function renderMe', 'function renderUsers', 'function renderFreezes', 'data-nav="me"', 'data-nav="users"', 'data-nav="freezes"', 'data-admin-nav', 'applyRoleUI', 'function openRegisterModal', 'me-key-new', 'data-action="test-freeze-model"', 'freeze-countdown', 'user-topup', 'auth-settings-form']) {
    assert.ok(html.includes(k), '缺少：' + k);
  }
  assert.ok(html.includes("state.role==='user'&&view!=='me'") || html.includes("state.role==='user'&&view!=='me'"), '普通用户应被限制只能进入我的账户');
  assert.ok(html.includes('id="key-owner"'), '管理员创建密钥可指定所属用户');
});

test('轮换策略页支持自定义策略：卡片、弹窗、动作与下拉选项', () => {
  const html = consoleHtml({ adminUser: '管理员' });
  for (const k of ['function openCustomStrategyModal', 'data-action="custom-strategy-new"', 'data-action="custom-strategy-edit"', 'data-action="custom-strategy-delete"', 'data-action="custom-strategy-activate"', 'customStrategies', '/api/platform/rotation-strategies', '自定义策略：', 'custom-strategy-levels']) {
    assert.ok(html.includes(k), '缺少：' + k);
  }
  assert.ok(html.includes('window.__customStrategies'), '页面缓存自定义策略供下拉使用');
  assert.ok(html.includes('自定义轮换策略 = 名称 + 按顺序逐级比较的条件列表'), '应有自定义策略说明');
});

test('账号搜索按钮必须把筛选结果写回表格容器（不能只调 renderAccounts 丢弃返回值）', () => {
  const html = consoleHtml({ adminUser: '管理员' });
  // 筛选逻辑收敛到独立函数，表格渲染与计数共用同一口径
  assert.ok(html.includes('function filteredAccounts()'), '应有统一的账号筛选函数');
  assert.match(html, /function accountsTable\(\)\{\s*var list=filteredAccounts\(\)/, 'accountsTable 必须使用 filteredAccounts 的结果');
  // 局部刷新函数负责把表格结果写回 DOM 并同步计数
  assert.match(html, /function refreshAccountsTable\(\)\{[\s\S]*?box\.innerHTML=accountsTable\(\)/,
    'refreshAccountsTable 必须把 accountsTable() 的结果写回 #accounts-table');
  assert.match(html, /function refreshAccountsTable\(\)\{[\s\S]*?count\.textContent=/,
    'refreshAccountsTable 必须同步更新 #account-count');
  // 搜索按钮处理器必须调用局部刷新（不能只调 renderAccounts 丢弃返回值）
  assert.match(html, /closest\('#account-search-btn'\)[\s\S]*?refreshAccountsTable\(\)/,
    '搜索按钮处理器必须调用 refreshAccountsTable() 把筛选结果写回 DOM');
  // 计数不得再靠 accountsTable 内部的 setTimeout 副作用
  assert.ok(!html.includes("setTimeout(function(){var count=$('#account-count')"),
    '账号计数不应依赖 accountsTable 内部的定时副作用，应由调用方显式更新');
  // 排序按钮沿用同一套局部刷新路径
  assert.match(html, /data-action="sort-accounts"[\s\S]*?refreshAccountsTable\(\)/, '排序按钮同样需局部重绘表格');
  // 平台下拉改值即筛选
  assert.match(html, /id==='account-platform'[\s\S]*?refreshAccountsTable\(\)/, '平台下拉改值应立即筛选');
});

test('我的账户页角色输出调用 esc(roleLabel(...))，不出现未定义的 escroleLabel', () => {
  const html = consoleHtml({ adminUser: '管理员' });
  assert.ok(!html.includes('escroleLabel'), '内联脚本不得出现 escroleLabel 这类缺失括号的拼接');
  assert.match(html, /角色：'\+esc\(roleLabel\(u\.role\)\)/, '我的账户页角色应正确调用 esc(roleLabel(u.role))');
});

test('账号列表与重新授权弹窗均提供带文字的一键复制手机号按钮', () => {
  const html = consoleHtml({ adminUser: '管理员' });
  assert.ok(html.includes('function acctPhone('), '应有统一的手机号提取函数');
  assert.ok(html.includes('function phoneCopyTextBtn('), '应有带文字的手机号复制按钮');
  assert.ok(html.includes('function phoneRow('), '应有手机号信息行');
  // 表格行内：复制按钮绑定 copy-text 且携带手机号
  assert.match(html, /'<td data-label="账号"[\s\S]*?phoneCopyTextBtn\(a,'复制手机号'\)/,
    '账号列表行应提供「复制手机号」按钮');
  // 重新授权弹窗：显示登录手机号并支持一键复制
  assert.match(html, /openReauthorizeModal[\s\S]*?\+phoneRow\(acc,'登录手机号'\)/,
    '重新授权弹窗应显示登录手机号及一键复制按钮');
  assert.ok(!html.includes('phoneCopyBtn('), '已删除无文字的旧小图标按钮');
});

test('控制台热更新必须刷新页面版本戳（console 钩子需在 hot-reload 钩子名单内）', () => {
  const src = readFileSync(new URL('./hot-reload.js', import.meta.url), 'utf8');
  const localHookBlock = src.match(/for \(const name of \[([^\]]+)\]\)/g) || [];
  assert.ok(localHookBlock.length >= 2, '应有两处钩子名单（本地模式与 GitHub 模式）');
  for (const block of localHookBlock) {
    assert.match(block, /'console'/, '钩子名单必须包含 console：server.js 靠它刷新 HOT_RELOAD_VERSION 绕开 ESM 模块缓存');
  }
});
