#!/usr/bin/env python3
# v2 完整验证：登录（两种字段名）、鉴权、API Key、权限、凭据更新、MCP、审计、移动端
import json, urllib.request, urllib.error, sys

HOST = sys.argv[1] if len(sys.argv) > 1 else 'http://192.168.188.11:3100'
USER, PASS = 'fireabyss', 'yQ19841115.'
ok_all = True


def req(path, token=None, method='GET', body=None, headers=None):
    r = urllib.request.Request(HOST + path, method=method)
    if token:
        r.add_header('Authorization', 'Bearer ' + token)
    for k, v in (headers or {}).items():
        r.add_header(k, v)
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        r.add_header('Content-Type', 'application/json')
    try:
        with urllib.request.urlopen(r, data, timeout=90) as resp:
            return resp.status, json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode() or '{}')


def check(label, cond, extra=''):
    global ok_all
    if not cond:
        ok_all = False
    print(f"  {'OK ' if cond else 'FAIL'}  {label}{('  ' + extra) if extra else ''}")


print('=== 1. 登录（Web 用 {u,p}，脚本用 {user,pass}）===')
s, b = req('/api/login', method='POST', body={'u': USER, 'p': PASS})
check('旧字段名 {u,p}', s == 200 and 'token' in b, f'status={s}')
s, b = req('/api/login', method='POST', body={'user': USER, 'pass': PASS})
check('新字段名 {user,pass}', s == 200 and 'token' in b, f'status={s}')
TOK = b.get('token')
s, b = req('/api/login', method='POST', body={'user': USER, 'pass': 'bad'})
check('错误密码被拒', s == 401, f'status={s}')

print('=== 2. 未授权拦截 ===')
s, b = req('/api/balances')
check('无 token 被拒', s == 401, f'status={s}')
s, b = req('/api/balances', 'garbage-token')
check('无效 token 被拒', s == 401, f'status={s}')

print('=== 3. 核心查询 ===')
for grp in ['day', 'hour', 'week', 'month', 'session', 'model', 'account']:
    s, b = req(f'/api/query?group={grp}&limit=5', TOK)
    check(f'查询维度 {grp}', s == 200 and isinstance(b.get('data'), list),
          f"{len(b.get('data', []))} 组")
for p in ['/api/balances', '/api/expiring?days=30', '/api/poll/status',
          '/api/poll/history', '/api/accounts', '/api/credentials', '/api/audit?limit=10']:
    s, b = req(p, TOK)
    check(f'{p}', s == 200)

print('=== 4. 移动端适配 ===')
with urllib.request.urlopen(HOST + '/', timeout=30) as r:
    html = r.read().decode()
check('viewport meta', 'width=device-width' in html)
check('safe-area 适配', 'safe-area-inset' in html)
check('默认用户名 fireabyss', 'value="fireabyss"' in html)
check('媒体查询断点', '@media' in html)

print('=== 5. API Key 生命周期 ===')
s, b = req('/api/keys', TOK, 'POST', {'name': 'verify-test', 'scopes': ['read']})
check('创建 API Key', s == 200 and 'secret' in b, b.get('id', ''))
b_id = b.get('id')
KEY = b.get('secret')
s, b = req('/api/balances', KEY)
check('Key 可查询', s == 200)
s, b = req('/api/poll/now', KEY, 'POST')
check('只读 Key 写操作被拒', s == 403, f'status={s}')
s, b = req('/api/keys', TOK)
check('Key 列表', s == 200 and isinstance(b.get('data'), list))
# 按本次创建返回的 id 吊销（列表里可能有历史同名 Key）
s, b = req(f'/api/keys/{b_id}', TOK, 'DELETE')
check('吊销 Key', s == 200)
s, b = req('/api/balances', KEY)
check('吊销后失效', s == 401, f'status={s}')

print('=== 6. MCP 协议 + 鉴权 ===')
s, b = req('/mcp/message', method='POST',
           body={'jsonrpc': '2.0', 'id': 1, 'method': 'initialize'})
check('MCP 无鉴权被拒', s == 401, f'status={s}')
s, b = req('/mcp/message', TOK, 'POST',
           body={'jsonrpc': '2.0', 'id': 1, 'method': 'initialize'})
check('initialize', s == 200 and 'credit-mcp' in json.dumps(b))
s, b = req('/mcp/message', TOK, 'POST',
           body={'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'})
tools = [t['name'] for t in b.get('result', {}).get('tools', [])]
check('tools/list', s == 200 and len(tools) >= 6, str(tools))
for t in tools:
    s, b = req('/mcp/message', TOK, 'POST',
               body={'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call',
                     'params': {'name': t, 'arguments': {}}})
    txt = json.dumps(b)
    check(f'MCP 调用 {t}', s == 200 and '"error"' not in txt.replace('"error":"需要 write 权限"', ''))
s, b = req('/mcp/message', TOK, 'POST',
           body={'jsonrpc': '2.0', 'id': 4, 'method': 'nonexistent'})
check('未知方法返回 -32601', isinstance(b, dict) and b.get('error', {}).get('code') == -32601,
      str(b)[:60])

print('=== 7. 凭据管理 ===')
s, b = req('/api/credentials', TOK)
check('凭据列表', s == 200 and len(b['data']) > 0, f"{len(b.get('data', []))} 条")
leak = [x for x in b['data'] if isinstance(x.get('masked'), str) and len(x['masked']) > 120]
check('无明文 token 泄漏', len(leak) == 0)
pool = json.load(open('/home/fireabyss/.dsh/.minimax-code-pool.json'))
real = pool['accounts'][0]['credential']['accessToken']
s, b = req('/api/credentials/verify', TOK, 'POST',
           {'platform': 'MiniMax', 'accessToken': real})
check('凭据有效性校验(真 token)', b.get('ok') is True, str(b.get('free')))
s, b = req('/api/credentials/verify', TOK, 'POST',
           {'platform': 'MiniMax', 'accessToken': 'bad-token'})
check('凭据有效性校验(假 token)', b.get('ok') is False)

print('=== 8. 审计 ===')
s, b = req('/api/audit?limit=200', TOK)
check('审计记录', s == 200 and len(b['data']) > 0, f"{len(b.get('data', []))} 条")
actors = set(x.get('actor') for x in b['data'])
check('审计含 actor', len(actors) > 0, str(list(actors)[:3]))

print()
print('总体: ' + ('全部通过 OK' if ok_all else '存在失败项'))
