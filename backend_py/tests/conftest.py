"""测试环境：把每个插件的 backend 目录加入 sys.path，兼容按模块名 import。"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
for d in sorted((ROOT / "plugins").glob("*/backend")):
    if d.is_dir() and str(d) not in sys.path:
        sys.path.insert(0, str(d))
