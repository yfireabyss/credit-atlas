// 前端 i18n 字典与服务端消息翻译（en/zh/zh-TW/fr/ru/ja/vi），扁平 JSON 键为英文源字符串。
import fs from 'node:fs';
import path from 'node:path';

const DIR = process.env.I18N_DIR || path.join(process.env.DATA_DIR || '/app/data', 'i18n');
const LANGS = ['en', 'zh', 'zh-TW', 'fr', 'ru', 'ja', 'vi'];

const BASE = {
  '运行总览': 'Overview', '账号管理': 'Accounts', '用量分析': 'Analytics', '请求与审计': 'Requests & Audit',
  '实时监控': 'Live Monitor', '用户管理': 'Users', 'API 用量': 'API Usage', '供应商插件': 'Provider Plugins',
  '系统设置': 'Settings', '我的账户': 'My Account', '使用手册': 'Help', '模型与路由': 'Models & Routing',
  '访问密钥': 'API Keys', '凭证与设备': 'Credentials & Devices', '余额与账本': 'Balances & Ledger',
  '轮换策略': 'Rotation', '限流冻结看板': 'Freezes', '添加账号': 'Add Account', '创建用户': 'Create User',
  '剩余积分': 'Remaining Credits', '近 60 秒调用': 'Calls / 60s', 'Token 消耗': 'Tokens', '积分消耗': 'Credits Used',
};

function readDict(lang) {
  try { return JSON.parse(fs.readFileSync(path.join(DIR, `${lang}.json`), 'utf8')); } catch { return {}; }
}

export function getLocale(lang = 'zh') {
  const key = LANGS.includes(lang) ? lang : 'zh';
  return { lang: key, dict: { ...BASE, ...readDict(key) } };
}

export function saveLocale(lang, dict) {
  if (!LANGS.includes(lang)) throw new Error('不支持的语言');
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, `${lang}.json`), JSON.stringify(dict, null, 2), { mode: 0o600 });
  return { lang, dict };
}

export function t(key, lang = 'zh') {
  const { dict } = getLocale(lang);
  return dict[key] || key;
}

export function locales() { return LANGS; }
