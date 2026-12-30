"""Credit Atlas Python 后端配置：全部来自环境变量，不硬编码容器/宿主 IP。"""
import os
from dataclasses import dataclass, field

@dataclass
class Settings:
    port: int = int(os.getenv("PORT", "3100"))
    data_dir: str = os.getenv("DATA_DIR", "/app/data")
    cred_dir: str = os.getenv("CRED_DIR", "/app/credentials")
    plugin_dir: str = os.getenv("PLUGIN_DIR", "/app/plugins/py")
    user_plugin_dir: str = os.getenv("USER_PLUGIN_DIR", "/app/data/plugins")
    mysql_host: str = os.getenv("MYSQL_HOST", "credit-pool-service-mysql")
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
    default_web_timeout_ms: int = int(os.getenv("WEB_UPSTREAM_TIMEOUT_MS", "45000"))
    # WorkBuddy 令牌加密存储：WB_TOKEN_STORE=1 时才把令牌放 MySQL（密钥不落库）
    wb_token_store_enabled: bool = os.getenv("WB_TOKEN_STORE", "0") == "1"
    wb_token_key: str = os.getenv("WB_TOKEN_KEY", "")

settings = Settings()
