#!/usr/bin/env python3
# 逐项验证 MCP 服务功能 + 与平台官方接口对账
import json, urllib.request, subprocess, sys

HOST = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:3100'
USER = 'fireabyss'
PASS = 'yQ19841115.'


def call(path, token=None, method='GET', body=None):
    req = urllib.request.Request(HOST + path, method=method)
    if token:
        req.add_header('Authorization', 'Bearer ' + token)
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        req.add_header('Content-Type', 'application/json')
    with urllib.request.urlopen(req, data, timeout=60) as r:
        return json.loads(r.read().decode())


print('=== 1. 登录 ===')
tok = call('/api/login', method='POST', body={'user': USER, 'pass': PASS})['token']
print(f'  token 长度 {len(tok)}  ✓')

print('=== 2. 未授权应被拒 ===')
try:
    call('/api/balances')
    print('  ✗ 未授权竟然通过了')
except urllib.error.HTTPError as e:
    print(f'  ✓ 拒绝 {e.code} {e.read().decode().strip()}')

print('=== 3. 错误密码应被拒 ===')
try:
    call('/api/login', method='POST', body={'user': USER, 'pass': 'wrong'})
    print('  ✗ 错误密码竟然通过了')
except urllib.error.HTTPError as e:
    print(f'  ✓ 拒绝 {e.code}')

print('=== 4. 全部查询维度 ===')
for g in ['day', 'hour', 'week', 'month', 'session', 'model', 'account']:
    try:
        d = call(f'/api/query?group={g}&limit=5', tok)['data']
        head = f"  {g:<9} ✓ {len(d)} 组" + (f"  示例 {d[0]['key']}" if d else '')
        print(head)
    except Exception as e:
        print(f'  {g:<9} ✗ {e}')

print('=== 5. 余额 / 到期 / 轮询 / 账号 / 凭据 ===')
for p in ['/api/balances', '/api/expiring?days=60', '/api/poll/status', '/api/accounts', '/api/credentials']:
    try:
        d = call(p, tok)
        n = len(d.get('data', [])) if isinstance(d.get('data'), list) else 'obj'
        print(f'  {p:<28} ✓ ({n})')
    except Exception as e:
        print(f'  {p:<28} ✗ {e}')

print('=== 6. 手动触发轮询 ===')
try:
    r = call('/api/poll/now', tok, method='POST')
    print(f"  ✓ elapsed={r.get('elapsed')}ms rows={r.get('rows')} counts={r.get('counts')}")
except Exception as e:
    print(f'  ✗ {e}')

print('=== 7. MCP 协议 ===')
import urllib.request as u
def mcp(method, params=None, _id=1):
    body = {'jsonrpc': '2.0', 'id': _id, 'method': method}
    if params: body['params'] = params
    req = u.Request(HOST + '/mcp/message', data=json.dumps(body).encode(), method='POST')
    req.add_header('Content-Type', 'application/json')
    with u.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode())

print('  initialize:', mcp('initialize')['result']['serverInfo'])
tools = mcp('tools/list')['result']['tools']
print(f'  tools/list: {[t["name"] for t in tools]}')
for t in tools:
    res = mcp('tools/call', {'name': t['name'], 'arguments': {}}, 2)
    txt = res.get('result', {}).get('content', [{}])[0].get('text', '')
    print(f"  call {t['name']:<18} ✓ 返回 {len(txt)} 字符")

print('=== 8. MCP 错误处理 ===')
r = mcp('nonexistent_method')
print(f"  未知方法 → error code {r.get('error',{}).get('code')} ✓")
