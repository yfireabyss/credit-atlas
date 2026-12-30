#!/usr/bin/env python3
"""建立 WorkBuddy/Trae 账号 -> 完整手机号 映射表

来源：本机 DSH 的 workbuddy-vault 里存的未脱敏手机号（nickname 是脱敏的，
但凭据文件里保留了完整手机号）。

用法：python3 build_phone_map.py
输出：/home/fireabyss/DSH/phone-map.json
"""
import json
import glob
import os
import re

VAULT = os.path.expanduser('~/.dsh/workbuddy-vault/cn')
OUT = '/home/fireabyss/DSH/phone-map.json'
PHONE = re.compile(r'1[3-9]\d{9}')

m = {}

# 1) 扫描 WorkBuddy vault 目录中的账号信息
for f in sorted(glob.glob(VAULT + '/*.json')):
    try:
        d = json.load(open(f))
    except Exception:
        continue
    nick = (d.get('account') or {}).get('nickname') or ''
    s = json.dumps(d, ensure_ascii=False)
    phones = sorted(set(PHONE.findall(s)))
    if nick and phones:
        # 排除明显不是本人手机号的（uin/expires 之类）：取出现最多且不等于 uin 的
        uin = str((d.get('account') or {}).get('uin') or '')
        cand = [p for p in phones if p != uin]
        if cand:
            m.setdefault('WorkBuddy', {})[nick] = cand[0]
            print(f'  WorkBuddy  {nick:<14} -> {cand[0]}')

# 2) MiniMax pool（label 就是手机号）——用于交叉参考
pool = os.path.expanduser('~/.dsh/.minimax-code-pool.json')
try:
    p = json.load(open(pool))
    for a in (p.get('accounts') or []):
        lab = a.get('label') or ''
        if PHONE.fullmatch(lab):
            m.setdefault('MiniMax', {})[lab] = lab
except Exception:
    pass

# 3) Trae：accountName 是「用户+尾号」，只有尾号，没有完整手机号
trae = os.path.expanduser('~/.dsh/.trae-auth.cn.json')
try:
    t = json.load(open(trae))
    for c in (t.get('credentials') or []):
        nm = c.get('accountName') or ''
        mm = re.match(r'^用户(\d{6})$', nm)
        if mm:
            m.setdefault('Trae', {})[nm] = '尾号' + mm.group(1)
except Exception:
    pass

json.dump(m, open(OUT, 'w'), ensure_ascii=False, indent=1)
print('\n已写入', OUT)
for plat, d in m.items():
    print(f'  {plat}: {len(d)} 条')
