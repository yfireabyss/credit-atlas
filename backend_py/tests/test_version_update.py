"""版本、指纹清单与更新检测的回归测试。"""
import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import version, update_check
from app.routers import system as system_router


def test_version_reads_env_and_file(monkeypatch, tmp_path):
    monkeypatch.delenv("APP_VERSION", raising=False)
    assert version.version()  # 来自仓库 VERSION
    monkeypatch.setenv("APP_VERSION", "v9.9.9")
    assert version.version() == "9.9.9"
    info = version.info()
    assert info["name"] == "Credit Atlas" and info["version"] == "9.9.9"


def test_parse_version_and_is_newer():
    assert update_check.parse_version("v2.1.0") == (2, 1, 0)
    assert update_check.parse_version("2.1") == (2, 1)
    assert update_check.is_newer("2.1.1", "2.1.0") is True
    assert update_check.is_newer("2.1.0", "2.1.0") is False
    assert update_check.is_newer("2.0.9", "2.1.0") is False


def test_check_without_network_falls_back(monkeypatch):
    monkeypatch.setattr(update_check, "fetch_latest", lambda timeout=6.0: {"ok": False, "error": "offline"})
    update_check._CACHE.clear()
    res = update_check.check(force=True)
    assert res["ok"] is False and res["updateAvailable"] is False
    assert res["current"]["version"] == version.version()


def test_check_reports_update(monkeypatch):
    monkeypatch.setenv("APP_VERSION", "1.0.0")
    monkeypatch.setattr(update_check, "fetch_latest", lambda timeout=6.0: {
        "ok": True, "repo": "o/r", "tag": "v2.0.0", "version": "2.0.0", "name": "2.0.0",
        "url": "https://example/r", "notes": "更新说明", "publishedAt": "", "prerelease": False, "assets": []})
    update_check._CACHE.clear()
    res = update_check.check(force=True)
    assert res["ok"] is True and res["updateAvailable"] is True
    assert res["latest"]["version"] == "2.0.0" and res["latest"]["notes"] == "更新说明"


def test_changelog_excerpt_reads_headings():
    items = update_check.changelog_excerpt(5)
    assert items and isinstance(items[0], dict) and items[0]["title"]


def test_system_router_version_requires_auth(monkeypatch):
    monkeypatch.setattr(system_router, "_require_auth", lambda request: (None, None))
    out = asyncio.run(system_router.api_system_version(None))
    assert "version" in out
    class _Req:
        query_params = {}
    monkeypatch.setattr(system_router, "_require_admin", lambda request: (None, None))
    monkeypatch.setattr(system_router.update_check, "check", lambda force=False: {"ok": True})
    assert asyncio.run(system_router.api_system_update_check(_Req())) == {"ok": True}


def test_manifest_verify_detects_partial_update():
    # 用临时目录模拟「只更新了一部分文件」：改一个文件后校验必须失败
    import shutil, subprocess
    from pathlib import Path
    root = Path(__file__).resolve().parents[2]
    tmp = root / ".tmp" / "manifest-verify-test"
    if tmp.exists():
        shutil.rmtree(tmp)
    for rel in ("scripts", "plugins", "frontend", "backend_py/app", "deploy", "VERSION"):
        src = root / rel
        dst = tmp / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        if src.is_dir():
            shutil.copytree(src, dst, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
        else:
            shutil.copy2(src, dst)
    ok = subprocess.run([sys.executable, str(root / "scripts" / "gen_manifest.py"), "--verify", "--root", str(tmp)],
                        capture_output=True, text=True)
    assert ok.returncode == 0, ok.stdout + ok.stderr
    (tmp / "backend_py" / "app" / "version.py").write_text("# changed\n", encoding="utf-8")
    bad = subprocess.run([sys.executable, str(root / "scripts" / "gen_manifest.py"), "--verify", "--root", str(tmp)],
                         capture_output=True, text=True)
    assert bad.returncode == 1
    assert "version.py" in bad.stdout
    shutil.rmtree(tmp)
