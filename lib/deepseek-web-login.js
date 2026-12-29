// DeepSeek web 端授权登录运行时：持久 Chromium profile + 手机号/密码 + 短信验证码 → userToken。
// 供 lib/providers/deepseek-web.js 的 login 能力使用；浏览器依赖为可选，未安装时明确报错。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire as _createRequire } from 'node:module';
const _require = _createRequire(import.meta.url);

const LOGIN_TTL_MS = 10 * 60 * 1000;
const sessions = new Map();

function loadPlaywright() {
  const candidates = [
    '/home/fireabyss/.dsh/profiles/web/node_modules/playwright-core/index.mjs',
    '/usr/local/node-v24/lib/node_modules/@deepseek-ai/dsh/node_modules/playwright-core/index.mjs',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return import(c);
  }
  try { return import('playwright-core'); } catch { /* 继续找 */ }
  throw new Error('未找到 playwright-core，无法启动 DeepSeek web 端授权浏览器');
}

function findChromium() {
  const dirs = [
    '/home/fireabyss/.cache/ms-playwright',
    '/root/.cache/ms-playwright',
  ];
  for (const d of dirs) {
    try {
      const hit = fs.readdirSync(d).find(x => /^chromium-\d+$/.test(x));
      if (hit) {
        const exe = path.join(d, hit, 'chrome-linux64/chrome');
        if (fs.existsSync(exe)) return exe;
      }
    } catch { /* ignore */ }
  }
  throw new Error('未找到 Playwright Chromium 可执行文件');
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function cleanup(sid) {
  const s = sessions.get(sid);
  if (!s) return;
  try { s.ctx?.close(); } catch { /* ignore */ }
  sessions.delete(sid);
}
function gc() {
  const now = Date.now();
  for (const [sid, s] of sessions) if (now - s.createdAt > LOGIN_TTL_MS) cleanup(sid);
}

/** 短信验证前若出现数美点选验证码，按颜色+形状自动点击最小目标。 */
async function passCaptcha(page, { python, script }) {
  const { execFileSync } = await import('node:child_process');
  for (let round = 0; round < 6; round++) {
    await sleep(2500);
    const body = await page.locator('body').innerText();
    if (/验证码已发送|秒后重发|秒后可再次获取/.test(body)) return { sent: true, body };
    const mp = body.match(/点击图中最小的(.)色([一-龥]+)/);
    if (!mp) continue;
    const [, color, shape] = mp;
    const img = page.locator('img.shumei_captcha_loaded_img_bg');
    const src = await img.getAttribute('src');
    if (!src) break;
    const tmp = `/tmp/ds-captcha-${crypto.randomBytes(4).toString('hex')}.jpg`;
    fs.writeFileSync(tmp, Buffer.from(execFileSync('curl', ['-s', src])));
    let out = '';
    try { out = execFileSync(python, [script, tmp, color, shape]).toString(); }
    finally { try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } }
    const j = out.match(/pick: (\{[^}]+\}|null)/);
    if (!j || j[1] === 'null') continue;
    const obj = JSON.parse(j[1]);
    const rect = await img.boundingBox();
    await page.mouse.click(rect.x + obj.x * rect.width / 600, rect.y + obj.y * rect.height / 300);
  }
  return { sent: false, body: await page.locator('body').innerText() };
}

/**
 * 发起授权登录：启动持久浏览器上下文，打开 DeepSeek 登录页，可预填手机号/密码。
 * 返回 { ok, loginId, state, hint, expiresAt }。
 */
export async function startDeepSeekWebLogin({ mobile = '', password = '', profileDir, captchaScript } = {}) {
  gc();
  const { chromium } = await loadPlaywright();
  const executablePath = findChromium();
  const dir = profileDir || path.join(process.env.CRED_DIR || '/app/credentials', '.deepseek-web-profile');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const ctx = await chromium.launchPersistentContext(dir, {
    headless: true, executablePath,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
    viewport: { width: 1280, height: 900 }, locale: 'zh-CN',
  });
  const page = ctx.pages()[0] || await ctx.newPage();
  await page.goto('https://chat.deepseek.com/sign_in', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(1800);
  if (mobile) {
    await page.getByRole('button', { name: '密码登录' }).click().catch(() => {});
    await sleep(600);
    await page.locator('input[placeholder*="手机号"]').first().fill(String(mobile)).catch(() => {});
    if (password) await page.locator('input[placeholder*="密码"]').first().fill(String(password)).catch(() => {});
    await page.getByRole('button', { name: '登录', exact: true }).click().catch(() => {});
    await sleep(2200);
  }
  const loginId = `ds-web-${crypto.randomBytes(8).toString('hex')}`;
  sessions.set(loginId, { createdAt: Date.now(), ctx, page, mobile, password, captchaScript });
  const body = await page.locator('body').innerText();
  return {
    ok: true, loginId, platform: 'DeepSeek web端',
    // docs/API.md 契约字段：authUrl / expiresInSec（前端按此展示授权入口与有效期）
    authUrl: 'https://chat.deepseek.com/sign_in',
    expiresInSec: Math.round(LOGIN_TTL_MS / 1000),
    state: body.includes('验证账号') ? 'need_sms' : 'need_login',
    hint: body.includes('验证账号') ? '请提交短信验证码（如出现点选验证码将自动过检）' : '请在控制台提交手机号与密码',
    expiresAt: Date.now() + LOGIN_TTL_MS,
  };
}

/** 提交短信验证码并完成登录；成功后返回含 userToken / deviceId / cookies 的账号。 */
export async function pollDeepSeekWebLogin(loginId, { code = '' } = {}) {
  gc();
  const s = sessions.get(loginId);
  if (!s) return { state: 'error', error: '登录会话不存在或已过期' };
  try {
    const { page, ctx, captchaScript } = s;
    if (code) {
      // 若还没触发验证码，先触发（自动过点选验证码）
      let body = await page.locator('body').innerText();
      if (!body.includes('验证码已发送') && !body.includes('秒后重发')) {
        await page.getByText('发送验证码', { exact: true }).click().catch(() => {});
        if (captchaScript) await passCaptcha(page, { python: 'python3', script: captchaScript });
        await sleep(1200);
      }
      await page.locator('input[placeholder*="验证码"]').first().fill(String(code));
      const btn = page.getByRole('button', { name: /验证并登录|登录|下一步|重置密码/ }).last();
      if (await btn.count()) await btn.click(); else await page.keyboard.press('Enter');
      await sleep(3500);
    }
    const state = await page.evaluate(() => {
      const o = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        o[k] = localStorage.getItem(k);
      }
      return o;
    });
    const ut = (() => { try { return JSON.parse(state.userToken || '{}').value; } catch { return null; } })();
    const body = await page.locator('body').innerText();
    if (!ut) {
      if (/验证码已过期|验证码错误/.test(body)) return { state: 'error', error: '验证码无效或已过期，请重新获取' };
      return { state: 'need_sms', hint: '请提交短信验证码' };
    }
    // 同上下文核验 token
    const check = await page.evaluate(async () => {
      const t = JSON.parse(localStorage.getItem('userToken') || '{}').value;
      const r = await fetch('/api/v0/users/current', { headers: { authorization: `Bearer ${t}` } });
      return await r.json().catch(() => null);
    });
    if (check?.code !== 0) return { state: 'error', error: check?.msg || 'token 鉴权失败' };
    const cookies = await ctx.cookies();
    cleanup(loginId);
    return {
      state: 'done',
      account: {
        platform: 'DeepSeek web端',
        accessToken: ut,
        deviceId: state['deepseek-device-id:chat'] || '',
        cookies,
        mobile: s.mobile,
        loginPassword: s.password,
        userId: JSON.parse(state.__appKit_userInfo || '{}')?.value?.id || '',
      },
    };
  } catch (e) {
    return { state: 'error', error: String(e?.message || e).slice(0, 200) };
  }
}

export function cancelDeepSeekWebLogin(loginId) {
  if (!sessions.has(loginId)) return { ok: false, error: '登录会话不存在' };
  cleanup(loginId);
  return { ok: true };
}
export function getDeepSeekWebLogin(loginId) {
  const s = sessions.get(loginId);
  if (!s) return null;
  return { state: 'need_sms', platform: 'DeepSeek web端', createdAt: s.createdAt, expiresAt: s.createdAt + LOGIN_TTL_MS };
}
