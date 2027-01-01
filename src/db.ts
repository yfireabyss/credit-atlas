/**
 * SQLite 存储（node:sqlite，WAL）。
 * 0.3.0 起数据库从 MySQL 迁移到单文件 SQLite；表名与主要字段沿用旧 credit_mcp。
 */
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { settings } from './config.js'

let _db: DatabaseSync | null = null

export function db(): DatabaseSync {
  if (_db) return _db
  fs.mkdirSync(path.dirname(settings.dbFile), { recursive: true })
  _db = new DatabaseSync(settings.dbFile)
  _db.exec('PRAGMA journal_mode=WAL')
  _db.exec('PRAGMA synchronous=NORMAL')
  _db.exec('PRAGMA busy_timeout=5000')
  return _db
}

export function initSchema(): void {
  const d = db()
  d.exec(`CREATE TABLE IF NOT EXISTS users (
    username TEXT PRIMARY KEY,
    salt TEXT NOT NULL DEFAULT '',
    hash TEXT NOT NULL DEFAULT '',
    pbkdf2_iterations INTEGER NOT NULL DEFAULT 120000,
    role TEXT NOT NULL DEFAULT 'user',
    parent_admin TEXT NOT NULL DEFAULT '',
    disabled INTEGER NOT NULL DEFAULT 0,
    allow_web_login INTEGER NOT NULL DEFAULT 1,
    credits REAL NOT NULL DEFAULT 0,
    total_credits REAL NOT NULL DEFAULT 0,
    used_credits REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT '',
    must_change_password INTEGER NOT NULL DEFAULT 0,
    password_changed_at INTEGER NOT NULL DEFAULT 0,
    password_version INTEGER NOT NULL DEFAULT 0,
    email TEXT NOT NULL DEFAULT ''
  )`)
  // 兼容旧库：补列
  try { d.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0') } catch { /* 已存在 */ }
  try { d.exec('ALTER TABLE users ADD COLUMN password_changed_at INTEGER NOT NULL DEFAULT 0') } catch { /* 已存在 */ }
  try { d.exec('ALTER TABLE users ADD COLUMN password_version INTEGER NOT NULL DEFAULT 0') } catch { /* 已存在 */ }
  try { d.exec("ALTER TABLE users ADD COLUMN email TEXT NOT NULL DEFAULT ''") } catch { /* 已存在 */ }
  d.exec(`CREATE TABLE IF NOT EXISTS bootstrap_state (
    id TEXT PRIMARY KEY,
    done INTEGER NOT NULL DEFAULT 0,
    admin_username TEXT NOT NULL DEFAULT '',
    completed_at TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT ''
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS auth_sessions (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT '',
    last_active_at TEXT NOT NULL DEFAULT '',
    expires_at INTEGER NOT NULL DEFAULT 0,
    revoked INTEGER NOT NULL DEFAULT 0,
    refresh_hash TEXT NOT NULL DEFAULT '',
    ip TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT ''
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS credits_detail (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL,
    delta REAL NOT NULL DEFAULT 0,
    balance_after REAL NOT NULL DEFAULT 0,
    reason TEXT NOT NULL DEFAULT '',
    actor TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT ''
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS traffic_blocks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope TEXT NOT NULL,
    user_id TEXT NOT NULL DEFAULT '',
    model_id TEXT NOT NULL DEFAULT '',
    provider_id TEXT NOT NULL DEFAULT '',
    until_ms INTEGER NOT NULL DEFAULT 0,
    reason TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT ''
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS model_rates (
    model_id TEXT NOT NULL,
    username TEXT NOT NULL DEFAULT '',
    multiplier REAL NOT NULL DEFAULT 1,
    updated_by TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (model_id, username)
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS wiki_pages (
    slug TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    visibility TEXT NOT NULL DEFAULT 'public',
    ord INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT ''
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS dsh_model_exposure (
    provider TEXT NOT NULL,
    model_id TEXT NOT NULL,
    exposed INTEGER NOT NULL DEFAULT 0,
    updated_by TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (provider, model_id)
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS public_models (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL DEFAULT '',
    exposed INTEGER NOT NULL DEFAULT 1,
    updated_by TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT '',
    auto_source TEXT NOT NULL DEFAULT '',
    manual_override INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT ''
  )`)
  for (const col of ["auto_source TEXT NOT NULL DEFAULT ''", "manual_override INTEGER NOT NULL DEFAULT 0", "note TEXT NOT NULL DEFAULT ''"]) {
    try { d.exec(`ALTER TABLE public_models ADD COLUMN ${col}`) } catch { /* 已存在 */ }
  }
  d.exec(`CREATE TABLE IF NOT EXISTS public_model_routes (
    public_id TEXT NOT NULL,
    ord INTEGER NOT NULL,
    provider TEXT NOT NULL,
    model_id TEXT NOT NULL,
    PRIMARY KEY (public_id, ord)
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS inhouse_plugins (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL DEFAULT '',
    version TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    source TEXT NOT NULL DEFAULT '',
    installed_at TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT ''
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key_id TEXT NOT NULL DEFAULT '',
    provider TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    status INTEGER NOT NULL DEFAULT 0,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    path TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    owner TEXT NOT NULL DEFAULT '',
    credit REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT '',
    cache_read INTEGER NOT NULL DEFAULT 0,
    cache_write INTEGER NOT NULL DEFAULT 0
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS model_availability (
    provider TEXT NOT NULL,
    model_id TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'available',
    reason TEXT NOT NULL DEFAULT '',
    latency_ms INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT '',
    unavailable_since TEXT NOT NULL DEFAULT '',
    next_retry_at INTEGER NOT NULL DEFAULT 0,
    retry_note TEXT NOT NULL DEFAULT '',
    fail_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (provider, model_id)
  )`)
  // 兼容旧库：补齐可用性恢复时间相关列
  for (const col of ["kind TEXT NOT NULL DEFAULT ''", "unavailable_since TEXT NOT NULL DEFAULT ''", "next_retry_at INTEGER NOT NULL DEFAULT 0", "retry_note TEXT NOT NULL DEFAULT ''", "fail_count INTEGER NOT NULL DEFAULT 0"]) {
    try { d.exec(`ALTER TABLE model_availability ADD COLUMN ${col}`) } catch { /* 已存在 */ }
  }
  d.exec(`CREATE TABLE IF NOT EXISTS account_availability (
    platform TEXT NOT NULL,
    account_id TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'available',
    reason TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (platform, account_id)
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS rotation_config (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL DEFAULT ''
  )`)
  // ---------------- 0.3.0 补齐：渠道 / 熔断 / Key 生命周期 / 审计 / 计费 ----------------
  d.exec(`CREATE TABLE IF NOT EXISTS channels (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL DEFAULT '',
    type TEXT NOT NULL DEFAULT 'dsh_plugin',
    provider_id TEXT NOT NULL DEFAULT '',
    base_url TEXT NOT NULL DEFAULT '',
    credentials_ref TEXT NOT NULL DEFAULT '',
    models_json TEXT NOT NULL DEFAULT '[]',
    groups_json TEXT NOT NULL DEFAULT '["default"]',
    priority INTEGER NOT NULL DEFAULT 100,
    weight REAL NOT NULL DEFAULT 1,
    enabled INTEGER NOT NULL DEFAULT 1,
    health_status TEXT NOT NULL DEFAULT 'unknown',
    health_latency_ms INTEGER NOT NULL DEFAULT 0,
    last_probe_at TEXT NOT NULL DEFAULT '',
    last_error TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT ''
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS circuit_state (
    provider TEXT NOT NULL,
    model_id TEXT NOT NULL,
    open_until_ms INTEGER NOT NULL DEFAULT 0,
    fail_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (provider, model_id)
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS virtual_keys_meta (
    id TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL DEFAULT 0,
    quota REAL NOT NULL DEFAULT 0,
    used_quota REAL NOT NULL DEFAULT 0,
    allowed_models_json TEXT NOT NULL DEFAULT '[]',
    grp TEXT NOT NULL DEFAULT 'default',
    ip_allowlist_json TEXT NOT NULL DEFAULT '[]',
    rate_limit_rpm INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT ''
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL DEFAULT '',
    target TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '',
    ip TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT ''
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS billing_plans (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL DEFAULT '',
    price REAL NOT NULL DEFAULT 0,
    quota REAL NOT NULL DEFAULT 0,
    days INTEGER NOT NULL DEFAULT 30,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT ''
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS group_rates (
    grp TEXT NOT NULL,
    model_id TEXT NOT NULL DEFAULT '*',
    multiplier REAL NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (grp, model_id)
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS user_groups (
    username TEXT PRIMARY KEY,
    grp TEXT NOT NULL DEFAULT 'default',
    plan_id TEXT NOT NULL DEFAULT '',
    plan_expires_at INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT ''
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS usage_daily (
    day TEXT NOT NULL,
    username TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    requests INTEGER NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    credits REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (day, username, model)
  )`)
  // requests 表补列（请求追踪 / 审计）
  for (const col of ["request_id TEXT NOT NULL DEFAULT ''", "upstream_latency_ms INTEGER NOT NULL DEFAULT 0", "error_code TEXT NOT NULL DEFAULT ''", "vkey_name TEXT NOT NULL DEFAULT ''", "grp TEXT NOT NULL DEFAULT ''"]) {
    try { d.exec(`ALTER TABLE requests ADD COLUMN ${col}`) } catch { /* 已存在 */ }
  }
  d.exec(`CREATE TABLE IF NOT EXISTS webhooks (
    id TEXT PRIMARY KEY,
    url TEXT NOT NULL DEFAULT '',
    events TEXT NOT NULL DEFAULT '[]',
    secret TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    fail_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT ''
  )`)
  // ---- 0.4.0 Sprint-2/3/4 数据模型（幂等，绝不重建旧表） ----
  d.exec(`CREATE TABLE IF NOT EXISTS channel_keys (
    id TEXT PRIMARY KEY, channel_id TEXT NOT NULL DEFAULT '', key_ref TEXT NOT NULL DEFAULT '',
    weight REAL NOT NULL DEFAULT 1, enabled INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'active', last_error TEXT NOT NULL DEFAULT '',
    cooldown_until_ms INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT ''
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS model_metadata (
    provider TEXT NOT NULL DEFAULT '', model_id TEXT NOT NULL DEFAULT '',
    context_window INTEGER, max_context_window INTEGER, max_tokens INTEGER,
    multimodal INTEGER NOT NULL DEFAULT 0, supports_images INTEGER NOT NULL DEFAULT 0,
    input_price REAL NOT NULL DEFAULT 0, output_price REAL NOT NULL DEFAULT 0,
    pricing_source TEXT NOT NULL DEFAULT 'upstream', updated_at TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (provider, model_id)
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS channel_affinity (
    token_id TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', channel_id TEXT NOT NULL DEFAULT '',
    expires_at_ms INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (token_id, model)
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS redemption_codes (
    id TEXT PRIMARY KEY, code_hash TEXT NOT NULL DEFAULT '', quota REAL NOT NULL DEFAULT 0,
    used_quota REAL NOT NULL DEFAULT 0, max_uses INTEGER NOT NULL DEFAULT 1, used_count INTEGER NOT NULL DEFAULT 0,
    expires_at_ms INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1,
    created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT ''
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS subscriptions (
    id TEXT PRIMARY KEY, username TEXT NOT NULL DEFAULT '', plan_id TEXT NOT NULL DEFAULT '',
    quota REAL NOT NULL DEFAULT 0, used_quota REAL NOT NULL DEFAULT 0,
    starts_at TEXT NOT NULL DEFAULT '', ends_at TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active',
    reset_cycle TEXT NOT NULL DEFAULT 'monthly'
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS system_tasks (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL DEFAULT '', payload_json TEXT NOT NULL DEFAULT '{}',
    state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT NOT NULL DEFAULT '', run_at_ms INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT ''
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
    level TEXT NOT NULL DEFAULT 'info', target_role TEXT NOT NULL DEFAULT 'all',
    read_by_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL DEFAULT ''
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS performance_metrics (
    bucket_ts TEXT NOT NULL DEFAULT '', provider TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '',
    requests INTEGER NOT NULL DEFAULT 0, errors INTEGER NOT NULL DEFAULT 0, latency_sum_ms INTEGER NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, credit REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (bucket_ts, provider, model)
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS request_policies (
    id TEXT PRIMARY KEY, scope TEXT NOT NULL DEFAULT 'global', target TEXT NOT NULL DEFAULT '*',
    policy_json TEXT NOT NULL DEFAULT '{}', enabled INTEGER NOT NULL DEFAULT 1,
    priority INTEGER NOT NULL DEFAULT 100, updated_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT ''
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS twofa_enrollments (
    username TEXT PRIMARY KEY, secret_enc TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 0,
    recovery_codes_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL DEFAULT ''
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS backup_records (
    id TEXT PRIMARY KEY, path TEXT NOT NULL DEFAULT '', bytes INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT ''
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS passkey_credentials (
    id TEXT PRIMARY KEY, username TEXT NOT NULL DEFAULT '', credential_id TEXT NOT NULL DEFAULT '',
    public_key TEXT NOT NULL DEFAULT '', sign_count INTEGER NOT NULL DEFAULT 0,
    device_name TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT ''
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS oidc_providers (
    id TEXT PRIMARY KEY, issuer TEXT NOT NULL DEFAULT '', client_id TEXT NOT NULL DEFAULT '',
    client_secret TEXT NOT NULL DEFAULT '', redirect_uri TEXT NOT NULL DEFAULT '',
    scopes TEXT NOT NULL DEFAULT 'openid profile email', enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT ''
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS user_oauth_bindings (
    provider TEXT NOT NULL DEFAULT '', subject TEXT NOT NULL DEFAULT '', username TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', PRIMARY KEY (provider, subject)
  )`)
  const ensureCol = (table: string, col: string, def = "''") => { try { db().exec(`ALTER TABLE ${table} ADD COLUMN ${col} TEXT NOT NULL DEFAULT ${def}`) } catch { /* 已存在 */ } }
  ensureCol('subscriptions', 'created_at')
  ensureCol('request_policies', 'created_at')
  ensureCol('twofa_enrollments', 'created_at')
  ensureCol('backup_records', 'created_at')
  d.exec(`CREATE TABLE IF NOT EXISTS state_entries (
    section TEXT NOT NULL,
    entry_key TEXT NOT NULL,
    data TEXT NOT NULL DEFAULT '{}',
    updated_at_ms INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (section, entry_key)
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS account_state (
    platform TEXT NOT NULL,
    row_id TEXT NOT NULL,
    data TEXT NOT NULL DEFAULT '{}',
    updated_at_ms INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (platform, row_id)
  )`)
}

export function nowIso(): string {
  return new Date().toISOString()
}
