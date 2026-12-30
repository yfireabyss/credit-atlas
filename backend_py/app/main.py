"""Credit Atlas Python 后端启动入口：uvicorn app.main:app。"""
from __future__ import annotations

import uvicorn

from .config import settings
from .api import app


def main() -> None:
    uvicorn.run(app, host="0.0.0.0", port=settings.port, log_level="info")


if __name__ == "__main__":
    main()
