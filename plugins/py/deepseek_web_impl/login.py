"""DeepSeek web 端「手机号 + 密码」登录（容器内无头 chromium 跑完网页登录）+ 凭据落库。

为什么必须用浏览器：DeepSeek 网页端的 userToken 与 deviceId、风控 cookie 三者绑定，
登录接口带 shumei 图形点选与设备指纹，纯 HTTP POST 拿不到会话。只有真实 chromium
把登录页跑完，才能取出可复用的凭据。

流程（与核心 account_login 契约一致）：
- ``start_login(payload)``：前端只给手机号 + 密码，这里起一个后台 asyncio 任务驱动
  chromium；会话登记到核心 ``account_login._SESSIONS``（**不含密码**，密码只留内存）。
- ``poll_login(session)``：核心轮询时调用，返回 pending / done（带 account）/ error。
- ``submit_code(session, code)``：未注册手机号首次登录要短信验证码时提交。
- ``persist_account(acc)``：凭据写 ``deepseek-web.json``，账号行按 accountId 归并
  （同一手机号重新验证只更新原行，不新增）。

每个手机号一个独立持久 profile 目录：**绝不复用**，否则 deviceId 会串号，
后一次登录会把前一次踢下线。
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import time
from typing import Any

from ._core import core
from . import direct as dsw

PLATFORM = "DeepSeek web端"
SIGN_IN_URL = "https://chat.deepseek.com/sign_in"
LOGIN_TTL_MS = 10 * 60 * 1000
BROWSER_WAIT_MS = 180000

PROFILE_ROOT = (os.environ.get("DEEPSEEK_WEB_PROFILE_DIR") or "").strip() or os.path.join(
    os.environ.get("DATA_DIR") or "/app/data", "deepseek-web-profiles")
HEADLESS = (os.environ.get("DEEPSEEK_WEB_HEADLESS") or "1").strip().lower() not in (
    "0", "false", "no", "off")

# loginId → 后台任务状态（只在内存里，容器重启即失效；密码只存这里）
_TASKS: dict[str, dict[str, Any]] = {}


# ==================== 内部工具 ====================


def _log_error(event: str, exc: BaseException | str | None = None, **context) -> None:
    """统一错误日志（PLUGIN_SPEC 第 10 节）：插件异常不得静默 pass。"""
    try:
        core("error_log").error(event, exc, component="deepseek_web", plugin_id="deepseek-web",
                                origin="plugin", **context)
    except Exception:
        pass


def _now_ms() -> int:
    return int(time.time() * 1000)


def _digits(text: Any) -> str:
    """从任意文本里抠出 11 位手机号。"""
    m = re.search(r"(?<!\d)(1\d{10})(?!\d)", str(text or ""))
    return m.group(1) if m else ""


def _profile_dir(phone: str) -> str:
    path = os.path.join(PROFILE_ROOT, phone or "unknown")
    os.makedirs(path, exist_ok=True)
    return path


# ==================== 图形点选（shumei 验证码） ====================


def _pick_color_blob(data: bytes, color_word: str, shape_word: str) -> dict[str, float] | None:
    """在验证码图里找「最小的指定颜色 + 形状」色块，返回 {x, y}（按 600x300 比例）。

    与宿主实测脚本同一套判据：按颜色阈值出掩膜 → 连通域 → 按形状过滤 → 取面积最小。
    """
    try:
        import io

        from PIL import Image
    except Exception as exc:
        _log_error("deepseek_captcha_pil_missing", exc)
        return None
    try:
        im = Image.open(io.BytesIO(data)).convert("RGB")
    except Exception as exc:
        _log_error("deepseek_captcha_image_decode_failed", exc)
        return None
    w, h = im.size
    px = im.load()

    def hit(r: int, g: int, b: int) -> bool:
        if color_word == "绿":
            return g > 50 and g - r > 12 and g - b > 3
        if color_word == "蓝":
            return b > 65 and b - r > 15 and b - g > 2
        if color_word == "红":
            return r > 85 and r - g > 25 and r - b > 20
        if color_word == "黄":
            return r > 120 and g > 80 and b < 100 and r - b > 40
        return False

    mask = bytearray(w * h)
    for y in range(h):
        for x in range(w):
            if hit(*px[x, y]):
                mask[y * w + x] = 1
    seen = bytearray(w * h)
    blobs: list[dict[str, float]] = []
    for y in range(h):
        for x in range(w):
            i = y * w + x
            if not mask[i] or seen[i]:
                continue
            stack = [(x, y)]
            seen[i] = 1
            pts: list[tuple[int, int]] = []
            while stack:
                cx, cy = stack.pop()
                pts.append((cx, cy))
                for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    nx, ny = cx + dx, cy + dy
                    if 0 <= nx < w and 0 <= ny < h:
                        ni = ny * w + nx
                        if mask[ni] and not seen[ni]:
                            seen[ni] = 1
                            stack.append((nx, ny))
            if len(pts) < 40:
                continue
            xs = [p[0] for p in pts]
            ys = [p[1] for p in pts]
            bw = max(xs) - min(xs) + 1
            bh = max(ys) - min(ys) + 1
            aspect = min(bw, bh) / max(bw, bh)
            fill = len(pts) / (bw * bh)
            blobs.append({"area": float(len(pts)), "x": sum(xs) / len(xs), "y": sum(ys) / len(ys),
                          "bw": float(bw), "bh": float(bh), "aspect": aspect, "fill": fill})

    def shape_match(b: dict[str, float]) -> bool:
        if "球" in shape_word:
            return b["aspect"] >= 0.88 and b["fill"] >= 0.65
        if "柱" in shape_word or "方" in shape_word:
            return 0.55 <= b["aspect"] <= 0.92 and b["fill"] >= 0.62
        if "锥" in shape_word:
            return 0.55 <= b["aspect"] <= 0.92 and b["fill"] < 0.68
        return True

    cand = [b for b in blobs if shape_match(b)] or blobs
    if not cand:
        return None
    cand.sort(key=lambda b: b["area"])
    best = cand[0]
    return {"x": best["x"], "y": best["y"]}


async def _fetch_bytes(url: str) -> bytes:
    """取验证码图片字节（支持 data: 与 http(s)）。"""
    if url.startswith("data:"):
        import base64
        head, _, b64 = url.partition(",")
        if "base64" in head:
            return base64.b64decode(b64)
        return b64.encode()
    import httpx
    async with httpx.AsyncClient(timeout=httpx.Timeout(15.0, connect=10.0)) as client:
        r = await client.get(url, headers={"user-agent": dsw.HEADERS["user-agent"],
                                          "referer": dsw.API + "/"})
        r.raise_for_status()
        return r.content


# ==================== 浏览器登录 ====================


async def _body_text(page) -> str:
    try:
        return (await page.locator("body").inner_text()).replace("\n", " | ")
    except Exception as exc:
        _log_error("deepseek_login_body_text_failed", exc)
        return ""


async def _click_exact(page, label: str) -> bool:
    """点文本完全匹配的按钮（.ds-button__content），返回是否点到。"""
    try:
        btn = page.locator(".ds-button__content").filter(has_text=re.compile(r"^" + re.escape(label) + r"$")).first
        if await btn.count():
            await btn.click(timeout=8000)
            return True
    except Exception as exc:
        _log_error("deepseek_login_button_click_failed", exc, label=label)
    return False


async def _solve_captcha(page, color: str, shape: str, task: dict) -> None:
    """自动点选 shumei 图形验证码里的目标色块。"""
    img = page.locator("img.shumei_captcha_loaded_img_bg")
    if not await img.count():
        img = page.locator("img[class*='captcha']")
    if not await img.count():
        task["pendingMessage"] = "等待图形验证…"
        return
    src = await img.first.get_attribute("src")
    if not src:
        task["pendingMessage"] = "等待图形验证…"
        return
    try:
        data = await _fetch_bytes(src)
    except Exception as exc:
        _log_error("deepseek_captcha_fetch_failed", exc)
        task["pendingMessage"] = "图形验证图片拉取失败，正在重试…"
        return
    pick = _pick_color_blob(data, color, shape)
    if not pick:
        task["pendingMessage"] = "图形验证自动识别失败，正在重试…"
        return
    box = await img.first.bounding_box()
    if not box:
        task["pendingMessage"] = "图形验证定位失败，正在重试…"
        return
    await page.mouse.click(box["x"] + pick["x"] * box["width"] / 600.0,
                           box["y"] + pick["y"] * box["height"] / 300.0)
    task["pendingMessage"] = f"已完成图形验证（{color}{shape}）…"
    await page.wait_for_timeout(1500)


async def _wait_login(page, task: dict) -> None:
    """等登录完成；中途可能需要图形点选或短信验证码。"""
    deadline = time.time() + BROWSER_WAIT_MS / 1000.0
    sms_sent = False
    while time.time() < deadline:
        url = page.url()
        if "/sign_in" not in url:
            task["pendingMessage"] = "登录成功，正在读取凭据…"
            return
        body = await _body_text(page)
        if not body:
            await page.wait_for_timeout(1200)
            continue
        if re.search(r"密码错误|账号不存在|手机号或密码不正确|请输入正确的密码|账号已存在", body):
            raise RuntimeError("DeepSeek 拒绝了这次密码登录：手机号或密码不正确")
        m = re.search(r"点击图中最小的(.)色([\u4e00-\u9fa5]+)", body)
        if m:
            await _solve_captcha(page, m.group(1), m.group(2), task)
            continue
        code_input = page.locator("input[placeholder*='验证码']")
        has_code_box = await code_input.count() > 0
        if has_code_box or "发送验证码" in body:
            if not sms_sent:
                if await _click_exact(page, "发送验证码"):
                    sms_sent = True
                    task["pendingMessage"] = "验证码已发送，请把短信验证码填到输入框后点「提交验证码」"
                    await page.wait_for_timeout(1500)
                    continue
            code = str(task.get("sms_code") or "").strip()
            if code and has_code_box:
                task["sms_code"] = ""
                await code_input.first.fill(code)
                await page.wait_for_timeout(400)
                if not await _click_exact(page, "验证并登录"):
                    await _click_exact(page, "登录")
                task["pendingMessage"] = "已提交短信验证码，正在登录…"
                await page.wait_for_timeout(5000)
                continue
            if sms_sent:
                task["pendingMessage"] = "等待短信验证码（填入上方输入框后点「提交验证码」）"
            await page.wait_for_timeout(1500)
            continue
        task["pendingMessage"] = "正在登录 DeepSeek 网页端…"
        await page.wait_for_timeout(1200)
    raise RuntimeError("登录超时（3 分钟内未完成），请检查容器出网后重试")


async def _extract_credentials(ctx, page, phone: str) -> dict[str, Any]:
    """从已登录页面取 userToken / deviceId / cookies。"""
    state = await page.evaluate(
        "() => { const o = {}; for (let i = 0; i < localStorage.length; i++) {"
        " const k = localStorage.key(i); o[k] = localStorage.getItem(k); } return o; }")
    token = ""
    try:
        token = str((json.loads(state.get("userToken") or "{}") or {}).get("value") or "")
    except Exception as exc:
        _log_error("deepseek_login_token_parse_failed", exc)
    if not token:
        raise RuntimeError("登录页已离开但没取到 userToken（可能被风控拦截），请重试")
    device_id = str(state.get("deepseek-device-id:chat") or "")
    cookies = await ctx.cookies()
    now = _now_ms()
    acc = {
        "platform": PLATFORM,
        "account": f"{PLATFORM} · {phone}",
        "accountId": f"deepseek-web-{phone}",
        "phone": phone,
        "accessToken": token,
        "deviceId": device_id,
        "cookies": cookies,
        "expiresAtMs": now + int(dsw.TOKEN_TTL_MS),
        "obtainedAtMs": now,
    }
    probe = await dsw.probe_user(acc)
    if not probe.get("ok"):
        raise RuntimeError(f"登录成功但凭据校验失败：{probe.get('error') or 'token 无效'}")
    if probe.get("mutedUntil"):
        acc["mutedUntil"] = probe.get("mutedUntil")
    return acc


async def _browser_login(phone: str, password: str, task: dict) -> dict[str, Any]:
    """在无头 chromium 里跑完 DeepSeek 登录，返回凭据。"""
    from playwright.async_api import async_playwright
    task["pendingMessage"] = "正在启动无头浏览器…"
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(
            _profile_dir(phone),
            headless=HEADLESS,
            args=["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
                  "--disable-blink-features=AutomationControlled"],
            viewport={"width": 1280, "height": 900},
            locale="zh-CN",
        )
        try:
            page = ctx.pages[0] if ctx.pages else await ctx.new_page()
            await page.goto(SIGN_IN_URL, wait_until="domcontentloaded", timeout=45000)
            await page.wait_for_timeout(2500)
            # 默认是验证码登录表单 → 切到「密码登录」
            if await _click_exact(page, "密码登录"):
                await page.wait_for_timeout(1200)
            phone_box = page.locator("input[placeholder*='手机号']")
            if not await phone_box.count():
                raise RuntimeError("登录页没有出现手机号输入框（页面结构变了），请重试")
            await phone_box.first.fill(phone)
            pwd_box = page.locator("input[type='password']")
            if not await pwd_box.count():
                raise RuntimeError("登录页没有出现密码输入框（未切到密码登录），请重试")
            await pwd_box.first.fill(password)
            await page.wait_for_timeout(400)
            if not await _click_exact(page, "登录"):
                raise RuntimeError("找不到「登录」按钮（页面结构变了），请重试")
            task["pendingMessage"] = "正在登录 DeepSeek 网页端…"
            await page.wait_for_timeout(3500)
            await _wait_login(page, task)
            return await _extract_credentials(ctx, page, phone)
        finally:
            try:
                await ctx.close()
            except Exception as exc:
                _log_error("deepseek_login_ctx_close_failed", exc)


async def _run_login(login_id: str, phone: str, password: str) -> None:
    task = _TASKS.setdefault(login_id, {})
    try:
        acc = await _browser_login(phone, password, task)
        task["account"] = acc
        task["done"] = True
        task["error"] = ""
    except Exception as exc:
        task["done"] = True
        task["error"] = str(exc)[:200] or exc.__class__.__name__
        _log_error("deepseek_login_failed", exc, phone=phone)


# ==================== 核心钩子 ====================


async def start_login(payload: Any = None) -> dict[str, Any]:
    """开始「手机号 + 密码」登录。

    payload 可以是：
    - ``{"phone": ..., "password": ...}``：添加账号 / 重新验证时前端传来的表单；
    - 账号 dict（含 account/accountId，但无 password）：重新验证时由路由带来的账号行。
    """
    al = core("account_login")
    data = payload if isinstance(payload, dict) else {}
    password = str(data.get("password") or "").strip()
    account_row = data.get("accountRow") if isinstance(data.get("accountRow"), dict) else None
    if account_row is None and isinstance(data.get("account"), dict):
        account_row = data.get("account")
    phone = _digits(data.get("phone")) or _digits(data.get("phoneField"))
    if not phone:
        # 重新验证时账号行里带账号名（「DeepSeek web端 · 152…」），从里面抠手机号
        phone = _digits(data.get("account")) or _digits(data.get("accountId"))
    if not phone and account_row is not None:
        phone = _digits(account_row.get("phone")) or _digits(account_row.get("credentialPhone")) \
            or _digits(account_row.get("account")) or _digits(account_row.get("accountId"))
    if not phone:
        return {"ok": False, "error": "请填写手机号（11 位）"}
    if not password:
        return {"ok": False, "error": "请填写该手机号的登录密码"}
    login_id = al._new_login_id("dsw")
    _TASKS[login_id] = {"phone": phone, "password": password, "done": False, "error": "",
                         "account": None, "sms_code": "", "pendingMessage": "正在启动无头浏览器…"}
    # 会话登记到核心（**不写密码**，密码只在 _TASKS 内存里）
    al._SESSIONS[login_id] = {
        "platform": PLATFORM, "loginId": login_id, "authUrl": "", "authMode": "password",
        "phone": phone, "createdAtMs": al._now_ms(),
        "expiresAtMs": al._now_ms() + al.LOGIN_TTL_MS,
        "done": False, "error": "", "account": None,
    }
    asyncio.create_task(_run_login(login_id, phone, password))
    return {
        "ok": True, "loginId": login_id, "platform": PLATFORM, "authMode": "password",
        "authUrl": "", "expiresInSec": al.LOGIN_TTL_MS // 1000,
        "instruction": "正在用无头浏览器登录 DeepSeek 网页端，请稍候…",
        "pendingMessage": "正在启动无头浏览器…",
        "needSms": False,
    }


async def poll_login(session: Any) -> dict[str, Any]:
    """核心轮询钩子：session 可能是核心会话 dict，也可能是 loginId 字符串。"""
    if isinstance(session, dict):
        login_id = str(session.get("loginId") or "")
    else:
        login_id = str(session or "")
    task = _TASKS.get(login_id)
    if not task:
        return {"done": True, "error": "登录会话不存在或已过期，请重新发起。"}
    if task.get("done"):
        if task.get("error"):
            return {"done": True, "error": str(task.get("error"))}
        return {"done": True, "account": task.get("account")}
    return {"done": False, "pendingMessage": str(task.get("pendingMessage") or "正在登录 DeepSeek 网页端…")}


def submit_code(session: Any, code: str) -> dict[str, Any]:
    """提交短信验证码（未注册手机号首次登录走这条路）。"""
    if isinstance(session, dict):
        login_id = str(session.get("loginId") or "")
    else:
        login_id = str(session or "")
    task = _TASKS.get(login_id)
    if not task:
        return {"ok": False, "error": "登录会话不存在或已过期，请重新发起。"}
    value = str(code or "").strip()
    if not value:
        return {"ok": False, "error": "请填写短信验证码。"}
    task["sms_code"] = value
    task["pendingMessage"] = "已收到验证码，正在提交…"
    return {"ok": True, "message": "验证码已提交"}


def get_session_info(login_id: str) -> dict[str, Any]:
    """给核心 GET /account-login/{id} 用的会话快照。"""
    task = _TASKS.get(str(login_id or ""))
    if not task:
        return {}
    return {"loginId": str(login_id), "platform": PLATFORM, "authUrl": "", "authMode": "password",
            "done": bool(task.get("done")), "error": str(task.get("error") or ""),
            "pendingMessage": str(task.get("pendingMessage") or "")}


# ==================== 凭据落库 ====================


def persist_account(acc: dict) -> dict:
    """登录成功后写凭据池 + platform.json（同号重新验证只更新原行，不新增）。"""
    ps = core("platform_state")
    accounts_mod = core("accounts")
    phone = _digits(acc.get("phone")) or _digits(acc.get("account")) or _digits(acc.get("accountId"))
    label = str(acc.get("account") or "").strip() or f"{PLATFORM} · {phone}"
    account_id = str(acc.get("accountId") or "").strip() or f"deepseek-web-{phone}"
    token = str(acc.get("accessToken") or "").strip()
    if not token:
        return {"ok": False, "error": "缺少 accessToken"}
    now = _now_ms()
    expires = int(acc.get("expiresAtMs") or 0) or (now + int(dsw.TOKEN_TTL_MS))
    device_id = str(acc.get("deviceId") or "")
    cookies = acc.get("cookies") or []

    # 1) 凭据池
    pool = dsw.read_credentials()
    hit = None
    for c in pool:
        if str(c.get("id")) == account_id or str(c.get("label")) == label:
            hit = c
            break
    if hit is None:
        hit = {"id": account_id, "label": label}
        pool.append(hit)
    hit["accessToken"] = token
    hit["deviceId"] = device_id
    hit["cookies"] = cookies
    hit["expiresAtMs"] = expires
    hit["obtainedAtMs"] = now
    cred = dict(hit.get("credential") or {})
    cred.update({"accessToken": token, "deviceId": device_id, "cookies": cookies,
                 "expiresAtMs": expires, "obtainedAtMs": now})
    hit["credential"] = cred
    dsw.write_credentials(pool)

    # 2) platform.json 账号行（行 id 口径与导入接口一致）
    aid = hashlib.sha256(f"{PLATFORM}:{account_id}/{label}".encode()).hexdigest()
    record = {
        "id": aid,
        "platform": PLATFORM,
        "account": label,
        "accountId": account_id,
        "present": True,
        "enabled": True,
        "healthy": True,
        "status": "active",
        "expiresAtMs": expires,
        "obtainedAtMs": now,
        "refreshable": True,
        "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
        "checkin": {"enabled": True, "intervalMs": 0, "lastRunAt": None,
                    "lastStatus": "never", "lastError": ""},
    }

    def _mut(data: dict) -> bool:
        rows = accounts_mod.accounts_for_platform(data, PLATFORM)
        existing = next((a for a in rows if str(a.get("accountId")) == account_id), None)
        if existing is None:
            existing = next((a for a in rows if str(a.get("id")) == aid), None)
        if existing is None:
            existing = next((a for a in rows if str(a.get("account")) == label), None)
        if existing is not None:
            existing.update({k: v for k, v in record.items() if k != "createdAt"})
            existing.pop("cooldownUntil", None)
            existing.pop("cooldownReason", None)
        else:
            record["createdAt"] = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
            data.setdefault("accounts", []).append(record)
        return True

    try:
        ps.update_platform(_mut)
    except Exception as exc:
        _log_error("deepseek_login_platform_sync_failed", exc, account=label, accountId=account_id)
        return {"ok": False, "error": f"凭据已写入，但平台账号行同步失败：{str(exc)[:120]}"}
    return {"ok": True, "platform": PLATFORM, "account": label, "accountId": account_id, "id": aid}
