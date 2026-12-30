"""Credit Atlas Python 后端配置：全部来自环境变量，不硬编码容器/宿主 IP。"""
import os
from dataclasses import dataclass, field

_TS_ENV = os.getenv("TOKEN_STORE") or ""
if not _TS_ENV:
    _TS_ENV = os.getenv("WB_TOKEN_STORE") or "0"
_TK_ENV = os.getenv("TOKEN_KEY") or os.getenv("WB_TOKEN_KEY") or ""


@dataclass
class Settings:
    port: int = int(os.getenv("PORT", "3100"))
    data_dir: str = os.getenv("DATA_DIR", "/app/data")
    cred_dir: str = os.getenv("CRED_DIR", "/app/credentials")
    plugin_dir: str = os.getenv("PLUGIN_DIR", "/app/plugins/py")
    user_plugin_dir: str = os.getenv("USER_PLUGIN_DIR", "/app/data/plugins")
    mysql_host: str = os.getenv("MYSQL_HOST", "credit-atlas-mysql")
    mysql_port: int = int(os.getenv("MYSQL_PORT", "3306"))
    mysql_user: str = os.getenv("MYSQL_USER", "credit")
    mysql_password: str = os.getenv("MYSQL_PASSWORD", "")
    mysql_database: str = os.getenv("MYSQL_DATABASE", "credit_mcp")
    admin_user: str = os.getenv("ADMIN_USER", "admin")
    admin_pass: str = os.getenv("ADMIN_PASS", "change-me-please")
    jwt_secret: str = os.getenv("JWT_SECRET", "")
    public_base_url: str = os.getenv("PUBLIC_BASE_URL", "http://localhost:3100")
    cors_origins: list[str] = field(default_factory=lambda: [s.strip() for s in os.getenv("CORS_ORIGINS", "").split(",") if s.strip()])
    frontend_origin: str = os.getenv("FRONTEND_ORIGIN", "")
    poll_ms: int = int(os.getenv("POLL_MS", "600000"))
    days: int = int(os.getenv("DAYS", "30"))
    hot_reload_interval_ms: int = int(os.getenv("HOT_RELOAD_INTERVAL_MS", "60000"))
    default_web_timeout_ms: int = int(os.getenv("WEB_UPSTREAM_TIMEOUT_MS", "300000"))
    # 平台令牌加密存储：TOKEN_STORE=1 时把 refreshToken 放 MySQL（兼容旧名 WB_TOKEN_STORE）
    token_store_enabled: bool = _TS_ENV == "1"
    token_key: str = _TK_ENV
    # 兼容旧属性名（调用方逐步迁移）
    @property
    def wb_token_store_enabled(self) -> bool:
        return self.token_store_enabled
    @property
    def wb_token_key(self) -> str:
        return self.token_key

settings = Settings()
