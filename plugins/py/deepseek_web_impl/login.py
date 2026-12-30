"""DeepSeek web 端「手机号 + 密码」登录（容器内无头 chromium 跑完网页登录）+ 凭据落库。

为什么必须用浏览器：DeepSeek 网页端的 userToken 与 deviceId、风控 cookie 三者绑定，
登录接口带 shumei 图形点选与设备指纹，纯 HTTP POST 拿不到会话。只有真实 chromium
把登录页跑完，才能取出可复用的凭据。

⚠️ 执行模型约束（本插件踩过的坑，务必遵守）：
**插件钩子在独立子进程里执行，每次调用都是新进程**（实测两次调用拿到的
``app.account_login`` 模块 id 不同）。因此：
1. 插件内**不能有跨请求的内存态**（模块全局变量、asyncio 任务一律不可靠）；
2. 登录流程必须在**一次调用内同步 await 跑完**（浏览器开着的时候把结果落盘）；
3. 需要人工介入（短信验证码）时，把状态写磁盘，由**下一次 start 调用**带着验证码重跑。

流程：
- ``start_login(payload)``：入参 ``{phone, password, code?}``；同步跑完登录，
  成功则落库并写状态文件；需要短信验证码则写状态文件并返回 ``needSms``。
- ``poll_login(login_id)``：读状态文件返回 pending / done（带 account+persisted）/ error。
- ``submit_code(session, code)``：把验证码写进状态文件（主流程用再次 start 代替）。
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
BROWSER_WAIT_MS = 180000

PROFILE_ROOT = (os.environ.get("DEEPSEEK_WEB_PROFILE_DIR") or "").strip() or os.path.join(
    os.environ.get("DATA_DIR") or "/app/data", "deepseek-web-profiles")
HEADLESS = (os.environ.get("DEEPSEEK_WEB_HEADLESS") or "1").strip().lower() not in (
    "0", "false", "no", "off")

SEND_CODE_LABELS = ("发送验证码", "获取验证码")


class NeedSms(Exception):
    """需要短信验证码：把提示抛给上层，由上层落状态并回前端。"""


# ==================== 状态落盘 ====================


def _state_dir() -> str:
    try:
        base = str(core("config").settings.data_dir)
    except Exception:
        base = os.environ.get("DATA_DIR") or "/app/data"
    path = os.path.join(base, "deepseek-web-login")
    try:
        os.makedirs(path, exist_ok=True)
    except Exception as exc:
        _log_error("deepseek_login_state_dir_failed", exc, path=path)
    return path


def _state_path(login_id: str) -> str:
    safe = re.sub(r"[^A-Za-z0-9_.-]", "_", str(login_id or "unknown"))
    return os.path.join(_state_dir(), f"{safe}.json")


def _save_state(login_id: str, data: dict) -> None:
    path = _state_path(login_id)
    try:
        tmp = f"{path}.tmp-{os.getpid()}"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False)
        os.replace(tmp, path)
    except Exception as exc:
        _log_error("deepseek_login_state_write_failed", exc, loginId=login_id)


def _load_state(login_id: str) -> dict:
    try:
        with open(_state_path(login_id), encoding="utf-8") as f:
            doc = json.load(f)
        return doc if isinstance(doc, dict) else {}
    except Exception:
        return {}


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
    try:
        os.makedirs(path, exist_ok=True)
    except Exception as exc:
        _log_error("deepseek_login_profile_dir_failed", exc, phone=phone)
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


async def _click_send_code(page) -> bool:
    for label in SEND_CODE_LABELS:
        if await _click_exact(page, label):
            return True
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


async def _wait_login(page, task: dict, code: str = "") -> None:
    """等登录完成；中途可能需要图形点选或短信验证码。

    - 传了 ``code``：验证码框一出现就填入并「验证并登录」。
    - 没传 ``code``：遇到验证码框就发一次短信验证码，然后抛 NeedSms 让用户填码后重来。
    """
    deadline = time.time() + BROWSER_WAIT_MS / 1000.0
    sms_sent = False
    filled = False
    while time.time() < deadline:
        url = page.url  # playwright async API：url 是属性，不是方法
        if "/sign_in" not in url:
            task["pendingMessage"] = "登录成功，正在读取凭据…"
            return
        body = await _body_text(page)
        if not body:
            await page.wait_for_timeout(1200)
            continue
        if re.search(r"密码错误|账号不存在|手机号或密码不正确|请输入正确的密码|账号已存在|登录失败", body):
            raise RuntimeError("DeepSeek 拒绝了这次密码登录：手机号或密码不正确")
        m = re.search(r"点击图中最小的(.)色([\u4e00-\u9fa5]+)", body)
        if m:
            await _solve_captcha(page, m.group(1), m.group(2), task)
            continue
        has_code_box = await page.locator("input[placeholder*='验证码']").count() > 0
        if has_code_box:
            if code and not filled:
                await page.locator("input[placeholder*='验证码']").first.fill(code)
                filled = True
                task["pendingMessage"] = "已提交短信验证码，正在登录…"
                if not await _click_exact(page, "验证并登录"):
                    await _click_exact(page, "登录")
                await page.wait_for_timeout(5000)
                continue
            if not sms_sent:
                if await _click_send_code(page):
                    sms_sent = True
                    task["pendingMessage"] = "验证码已发送，请把短信验证码填入上方输入框"
                    await page.wait_for_timeout(2000)
                    continue
            if not code:
                raise NeedSms("验证码已发送到该手机号，请把短信验证码填入上方输入框，再点一次「登录并添加」。")
            task["pendingMessage"] = "等待短信验证码…"
            await page.wait_for_timeout(1500)
            continue
        if "发送验证码" in body and not sms_sent:
            if await _click_send_code(page):
                sms_sent = True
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


_BROWSER_LOCK_FD = None


def _acquire_browser_lock():
    """全局并发上限=1：同一时间只允许一个无头 Chromium（跨 worker，文件锁）。"""
    global _BROWSER_LOCK_FD
    try:
        import fcntl
        base = os.path.join(core("config").settings.data_dir, ".deepseek-web-login.lock")
        os.makedirs(os.path.dirname(base), exist_ok=True)
        fd = os.open(base, os.O_CREAT | os.O_RDWR, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            os.close(fd)
            return None
        _BROWSER_LOCK_FD = fd
        return fd
    except Exception:
        return None


def _release_browser_lock(fd) -> None:
    global _BROWSER_LOCK_FD
    try:
        import fcntl
        if fd is not None:
            fcntl.flock(fd, fcntl.LOCK_UN)
            os.close(fd)
    except Exception:
        pass
    if _BROWSER_LOCK_FD == fd:
        _BROWSER_LOCK_FD = None


async def _browser_login(phone: str, password: str, code: str, task: dict) -> dict[str, Any]:
    """在无头 chromium 里跑完 DeepSeek 登录，返回凭据。同一时间仅允许 1 个浏览器实例。"""
    from playwright.async_api import async_playwright
    lock_fd = _acquire_browser_lock()
    if lock_fd is None:
        raise RuntimeError("已有另一个无头浏览器登录正在进行，请等它结束后再试（同一时间只允许 1 个）")
    task["pendingMessage"] = "正在启动无头浏览器…"
    try:
        return await _browser_login_inner(phone, password, code, task)
    finally:
        _release_browser_lock(lock_fd)


async def _browser_login_inner(phone: str, password: str, code: str, task: dict) -> dict[str, Any]:
    from playwright.async_api import async_playwright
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
            if await pwd_box.count():
                await pwd_box.first.fill(password)
                await page.wait_for_timeout(400)
                if not await _click_exact(page, "登录"):
                    raise RuntimeError("找不到「登录」按钮（页面结构变了），请重试")
                task["pendingMessage"] = "正在登录 DeepSeek 网页端…"
                await page.wait_for_timeout(3500)
            else:
                # 已经是验证码表单：先让平台把验证码发到这个手机号
                await _click_send_code(page)
                await page.wait_for_timeout(2000)
            await _wait_login(page, task, code)
            return await _extract_credentials(ctx, page, phone)
        finally:
            try:
                await ctx.close()
            except Exception as exc:
                _log_error("deepseek_login_ctx_close_failed", exc)


# ==================== 核心钩子 ====================


def _new_login_id() -> str:
    try:
        return str(core("account_login")._new_login_id("dsw"))
    except Exception:
        return f"dsw_{int(time.time() * 1000):x}"


async def start_login(payload: Any = None) -> dict[str, Any]:
    """开始「手机号 + 密码」登录（一次调用内跑完浏览器流程）。

    payload：``{"phone": ..., "password": ..., "code": ...}``。
    - 登录成功 → 落库 + 写状态文件，返回 ok 与 loginId（随后 poll 会给出 account）。
    - 需要短信验证码 → 返回 ``needSms``，前端把验证码填回再调一次本钩子。
    """
    data = payload if isinstance(payload, dict) else {}
    phone = _digits(data.get("phone")) or _digits(data.get("phoneField"))
    if not phone:
        phone = _digits(data.get("account")) or _digits(data.get("accountId"))
    password = str(data.get("password") or "")
    code = str(data.get("code") or "").strip()
    if not phone:
        return {"ok": False, "error": "请填写手机号（11 位）"}
    if not password:
        return {"ok": False, "error": "请填写该手机号的登录密码"}

    login_id = _new_login_id()
    task: dict[str, Any] = {"pendingMessage": "正在启动无头浏览器…"}
    try:
        acc = await _browser_login(phone, password, code, task)
    except NeedSms as exc:
        msg = str(exc.message or exc)
        _save_state(login_id, {"phone": phone, "done": False, "needSms": True,
                               "error": "", "account": None, "pendingMessage": msg,
                               "updatedAtMs": _now_ms()})
        return {"ok": True, "loginId": login_id, "platform": PLATFORM, "authMode": "password",
                "needSms": True, "pendingMessage": msg, "instruction": msg,
                "expiresInSec": 600}
    except Exception as exc:
        msg = str(exc)[:200] or exc.__class__.__name__
        _log_error("deepseek_login_failed", exc, phone=phone)
        _save_state(login_id, {"phone": phone, "done": True, "needSms": False,
                               "error": msg, "account": None,
                               "pendingMessage": msg, "updatedAtMs": _now_ms()})
        return {"ok": True, "loginId": login_id, "platform": PLATFORM, "authMode": "password",
                "error": msg, "pendingMessage": msg, "expiresInSec": 600}

    saved = persist_account(acc)
    _save_state(login_id, {"phone": phone, "done": True, "needSms": False, "error": "",
                           "account": acc, "persisted": saved,
                           "pendingMessage": "登录成功", "updatedAtMs": _now_ms()})
    return {"ok": True, "loginId": login_id, "platform": PLATFORM, "authMode": "password",
            "state": "done", "needSms": False, "pendingMessage": "登录成功",
            "instruction": "登录成功，正在写入账号池…", "expiresInSec": 600}


async def poll_login(session: Any) -> dict[str, Any]:
    """轮询钩子：session 可能是核心会话 dict，也可能是 loginId 字符串（插件自持路径）。"""
    if isinstance(session, dict):
        login_id = str(session.get("loginId") or "")
    else:
        login_id = str(session or "")
    st = _load_state(login_id)
    if not st:
        return {"state": "error", "error": "登录会话不存在或已过期，请重新发起登录。"}
    if st.get("needSms"):
        return {"state": "pending", "pendingMessage": str(st.get("pendingMessage") or
                                                         "请填写短信验证码后再次提交。")}
    if st.get("done"):
        if st.get("account"):
            out = {"state": "done", "account": st.get("account")}
            if isinstance(st.get("persisted"), dict):
                out["persisted"] = st["persisted"]
            return out
        return {"state": "error", "error": str(st.get("error") or "登录失败")}
    return {"state": "pending", "pendingMessage": str(st.get("pendingMessage") or "正在登录 DeepSeek 网页端…")}


def submit_code(session: Any, code: str) -> dict[str, Any]:
    """记录短信验证码（主流程用「再次调用 start 带 code」代替，这里只做状态留痕）。"""
    if isinstance(session, dict):
        login_id = str(session.get("loginId") or "")
    else:
        login_id = str(session or "")
    st = _load_state(login_id)
    if not st:
        return {"ok": False, "error": "登录会话不存在或已过期，请重新发起登录。"}
    value = str(code or "").strip()
    if not value:
        return {"ok": False, "error": "请填写短信验证码。"}
    st.update({"smsCode": value, "needSms": False, "done": False, "error": "",
               "pendingMessage": "验证码已收到，正在重新登录…", "updatedAtMs": _now_ms()})
    _save_state(login_id, st)
    return {"ok": True, "message": "验证码已提交"}


def get_session_info(login_id: str) -> dict[str, Any]:
    """给核心 GET /account-login/{id} 用的会话快照。"""
    st = _load_state(str(login_id or ""))
    if not st:
        return {}
    return {"loginId": str(login_id), "platform": PLATFORM, "authUrl": "", "authMode": "password",
            "done": bool(st.get("done")), "error": str(st.get("error") or ""),
            "pendingMessage": str(st.get("pendingMessage") or "")}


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
