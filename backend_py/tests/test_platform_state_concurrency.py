"""跨进程写 platform.json 不能丢更新（多 worker 场景）。

服务是 uvicorn 多 worker：每个 worker 一个进程，进程内的 RLock 管不到另一个进程。
实测（未加跨进程锁时）两个进程各自「读→改→写」60 次，最终只剩 30 条 —— 这就是
设置被写回吃掉、账号级失效记录复活的机制。加 flock 后应一条不丢。
"""
import json
import os
import subprocess
import sys
import textwrap

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _child_src():
    return textwrap.dedent(r"""
        import json, os, sys, time
        sys.path.insert(0, sys.argv[3])
        os.environ['PLATFORM_FILE'] = sys.argv[1]
        os.environ['SETTINGS_FILE'] = sys.argv[2]
        os.environ['DATA_DIR'] = sys.argv[4]
        from app import platform_state as ps
        key = sys.argv[5]
        for i in range(10):
            def mut(data):
                data.setdefault('accounts', []).append({'id': key, 'n': i})
            ps.update_platform(mut)
            time.sleep(0.001)
    """)


def test_two_processes_do_not_lose_updates(tmp_path):
    platform_file = tmp_path / "platform.json"
    settings_file = tmp_path / "settings.json"
    platform_file.write_text('{"version":2,"settings":{},"accounts":[]}', encoding="utf-8")

    script = tmp_path / "child.py"
    script.write_text(_child_src(), encoding="utf-8")

    procs = [subprocess.Popen([sys.executable, str(script), str(platform_file), str(settings_file),
                               ROOT, str(tmp_path), key]) for key in ("A", "B")]
    for p in procs:
        assert p.wait(timeout=120) == 0

    saved = json.loads(platform_file.read_text(encoding="utf-8"))
    assert len(saved["accounts"]) == 20, "两个进程各写 10 条，一条都不能丢"
