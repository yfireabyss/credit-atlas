#!/usr/bin/env python3
"""导出 账号 -> 完整手机号 映射表（T430 的 dsh_credentials.auth_store 是权威源）

用法：python3 dump_phone_map.py   # 在 T430 上跑，输出 JSON
"""
import json
import subprocess
import sys

SQL = ("SELECT provider, account_key, phone FROM dsh_credentials.auth_store "
       "WHERE phone REGEXP '^[0-9]{11}$'")

remote = (
    "MPWD=$(echo 'yY19841115.' | sudo -S -p '' sqlite3 "
    "/www/server/panel/data/default.db 'SELECT mysql_root FROM config LIMIT 1;' 2>/dev/null); "
    f"mysql -uroot -p\"$MPWD\" -N -e \"{SQL}\" 2>/dev/null | grep -v Warning"
)

r = subprocess.run(['ssh', '-F', '/home/fireabyss/DSH/.ssh/config',
                    'fireabyss@192.168.188.11', remote],
                   capture_output=True, text=True, timeout=90)
rows = [ln.split('\t') for ln in r.stdout.strip().splitlines() if '\t' in ln]
out = {}
for provider, key, phone in rows:
    out.setdefault(provider, {})[key] = phone
# 补上 WorkBuddy 的 uid -> 手机号（uid 在 vault 文件里，与哈希账号ID不同）
import glob, json as _j, os
vault = os.path.expanduser('~/.dsh/workbuddy-vault/cn')
uidmap = {}
for f in glob.glob(vault + '/*.json'):
    try:
        d = _j.load(open(f))
    except Exception:
        continue
    nick = (d.get('account') or {}).get('nickname') or ''
    uid = (d.get('account') or {}).get('uid') or ''
    key = os.path.basename(f).split('.')[0]
    phone = (out.get('workbuddy') or {}).get(key)
    if nick and uid and phone:
        uidmap[uid] = phone
        uidmap[nick] = phone
out['workbuddy'].update(uidmap)
print(json.dumps(out, ensure_ascii=False, indent=1))
