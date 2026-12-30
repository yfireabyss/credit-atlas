"""更新检测（核心）：向发布仓库查询最新 Release，与本地版本比对。

设计约束：
- 只读远端公开接口，不上报任何本机信息；
- 结果在内存里缓存（默认 10 分钟），避免控制台轮询把匿名额度耗尽；
- 任何网络/解析失败都降级为「检测失败」，绝不抛出异常影响主流程；
- 本模块不执行任何安装动作——落地动作交给人或运维脚本。
"""
from __future__ import annotations

import os
import re
import time

import httpx

from . import version as _version

_CACHE: dict[str, tuple[float, dict]] = {}
_CACHE_TTL_SEC = int(os.getenv("UPDATE_CHECK_TTL_SEC", "600") or 600)


def parse_version(text: str) -> tuple[int, ...]:
    """把 "v2.1.0" / "2.1.0-beta.1" 归一成可比较的数字元组（取前三段数字）。"""
    nums = re.findall(r"\d+", str(text or ""))
    if not nums:
        return (0,)
    return tuple(int(x) for x in nums[:3])


def is_newer(latest: str, current: str) -> bool:
    return parse_version(latest) > parse_version(current)


def _headers() -> dict:
    headers = {"accept": "application/vnd.github+json", "user-agent": "credit-atlas-update-check"}
    token = (os.getenv("UPDATE_GITHUB_TOKEN") or "").strip()
    if token:
        headers["authorization"] = f"Bearer {token}"
    return headers


def fetch_latest(timeout: float = 6.0) -> dict:
    """取发布仓库最新 Release 的元数据；失败时返回 {"ok": False, "error": ...}。"""
    slug = _version.repo()
    url = f"https://api.github.com/repos/{slug}/releases/latest"
    try:
        with httpx.Client(timeout=timeout) as client:
            resp = client.get(url, headers=_headers())
        if resp.status_code == 404:
            return {"ok": False, "error": f"发布仓库 {slug} 暂无 Release", "repo": slug}
        if resp.status_code != 200:
            return {"ok": False, "error": f"HTTP {resp.status_code}", "repo": slug}
        doc = resp.json()
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:200], "repo": slug}
    tag = str(doc.get("tag_name") or doc.get("name") or "").strip()
    assets = []
    for a in doc.get("assets") or []:
        if isinstance(a, dict) and a.get("browser_download_url"):
            assets.append({"name": a.get("name") or "", "url": a["browser_download_url"],
                           "size": int(a.get("size") or 0)})
    return {
        "ok": True,
        "repo": slug,
        "tag": tag,
        "version": tag.lstrip("v"),
        "name": doc.get("name") or tag,
        "url": doc.get("html_url") or "",
        "notes": str(doc.get("body") or "")[:20000],
        "publishedAt": doc.get("published_at") or "",
        "prerelease": bool(doc.get("prerelease")),
        "assets": assets,
    }


def check(force: bool = False) -> dict:
    """本地版本 vs 最新 Release。force=True 跳过缓存（控制台「立即检测」）。"""
    current = _version.info()
    slug = _version.repo()
    now = time.time()
    cached = _CACHE.get(slug)
    if not force and cached and cached[0] > now:
        latest = cached[1]
    else:
        latest = fetch_latest()
        _CACHE[slug] = (now + _CACHE_TTL_SEC, latest)
    if not latest.get("ok"):
        return {
            "ok": False,
            "current": current,
            "latest": None,
            "updateAvailable": False,
            "error": latest.get("error") or "检测失败",
            "checkedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }
    return {
        "ok": True,
        "current": current,
        "latest": latest,
        "updateAvailable": is_newer(latest.get("version") or "", current.get("version") or ""),
        "error": "",
        "checkedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }


def changelog_excerpt(limit: int = 60) -> list[dict]:
    """读取仓库内 CHANGELOG.md 的最近若干条（控制台「更新内容」直接展示）。"""
    paths = [os.path.join(_version._ROOT, "CHANGELOG.md"), "/app/CHANGELOG.md"]
    text = ""
    for p in paths:
        try:
            with open(p, encoding="utf-8") as f:
                text = f.read()
            break
        except Exception:
            continue
    out: list[dict] = []
    if not text:
        return out
    for line in text.splitlines():
        m = re.match(r"^##\s+(.+)$", line.strip())
        if m:
            out.append({"title": m.group(1).strip(), "items": []})
            if len(out) >= limit:
                break
        elif out and line.strip().startswith(("-", "*")):
            out[-1]["items"].append(line.strip()[1:].strip())
    return out
