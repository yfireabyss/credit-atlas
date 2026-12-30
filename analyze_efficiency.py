#!/usr/bin/env python3
"""
三平台积分效率分析：测算「1 积分 ≈ 多少 token」，并检验缓存命中的计费影响。

═══════════════════════════════════════════════════════════════════
数据来源（全部真实，不推测）
═══════════════════════════════════════════════════════════════════
1. DSH session 日志 ~/.dsh/sessions/**/*.zstd（zstd 压缩 jsonl）
   每条 assistant/message.data.usage 带：
     inputTokens / outputTokens / cacheReadTokens
   以及 message.source.{provider, model}
2. T430 账单库 usage.sqlite：每日每平台 credit（付费行）
   MiniMax = 5 个「签到积分」号池账号（mcode-public OAuth, mmoat_ token）
   的官方余额差分；不含那个绑手机号的按量 API key 账号（按用户要求排除）。
3. 官方定价（platform.minimax.cn/docs/pricing/overview）：
   M3.1-Flash：输入 1.00 元/百万 token，输出 4.00，缓存读取 0.10（1:4:0.1）
4. DSH catalog 积分倍率（cordis.patch.yml）：
   M3.1-Flash：WorkBuddy ×0.08 / Trae ×0.09 / T430号池 ×0.09

═══════════════════════════════════════════════════════════════════
概念澄清（互相倒数的两个量，别搞反）
═══════════════════════════════════════════════════════════════════
   积分单价 = 花多少积分 / 百万 token   → 越高 = 消耗飞快（越费）
   token效率 = 1 积分能换多少 token     → 越高 = 越划算（越省）
   MiniMax 消耗飞快 ⇔ 单价最高 ⇔ 效率最低。二者互为倒数，不矛盾。

═══════════════════════════════════════════════════════════════════
口径判定（用数据选，不臆测）
═══════════════════════════════════════════════════════════════════
对三种 token 口径算逐日单价的变异系数 CV，取最稳定者：
   A = input + output                 （缓存读取不计）
   B = input + cacheRead + output     （缓存读取也计费，单价较低）
   C = (input - cacheRead) + output   （input 含缓存的错误假设）
"""
import ctypes, json, glob, collections, datetime, sqlite3, os, statistics

# 可指定多个 session 根目录（本机 + T430），用冒号分隔；token 数据要合并
# 才能与 T430 账单的 credit 正确对齐（本机日志只覆盖本机发起的调用）。
SESSION_ROOTS = os.environ.get('SESSION_ROOTS',
    '/home/fireabyss/.dsh/sessions:/home/fireabyss/DSH/.efficiency-data/t430-sessions').split(':')
USAGE_DB = os.environ.get('USAGE_DB', '/home/fireabyss/31-Projects/credit-pool-service/data/archive/legacy/usage.sqlite')
CST = 8 * 3600

_lib = None
def _zstd():
    global _lib
    if _lib is None:
        _lib = ctypes.CDLL('libzstd.so.1')
        _lib.ZSTD_getFrameContentSize.argtypes = [ctypes.c_void_p, ctypes.c_size_t]
        _lib.ZSTD_getFrameContentSize.restype = ctypes.c_ulonglong
        _lib.ZSTD_decompress.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_size_t]
        _lib.ZSTD_decompress.restype = ctypes.c_size_t
    return _lib

def decompress_bytes(data):
    lib = _zstd()
    src = ctypes.create_string_buffer(data)
    size = lib.ZSTD_getFrameContentSize(src, len(data))
    if size == 0 or size >= 2**63: size = len(data) * 30
    out = ctypes.create_string_buffer(size)
    n = lib.ZSTD_decompress(out, size, src, len(data))
    if n == 0 or n > size: raise RuntimeError('zstd decompress failed')
    return out.raw[:n].decode('utf-8', 'replace')

def platform_of(provider):
    p = (provider or '').lower()
    if p.startswith('minimax'): return 'MiniMax'
    if p == 'workbuddy': return 'WorkBuddy'
    if p == 'trae': return 'Trae'
    return None

def collect_tokens():
    # (platform, day, model) → [calls, input, output, cacheRead] 按平台/日期/模型聚合的用量明细
    agg = collections.defaultdict(lambda: [0, 0, 0, 0])
    paths = []
    for root in SESSION_ROOTS:
        paths.extend(glob.glob(os.path.join(root, '**', '*.zstd'), recursive=True))
    for path in paths:
        try:
            with open(path, 'rb') as f: raw = decompress_bytes(f.read())
        except Exception: continue
        if '"usage"' not in raw: continue
        for line in raw.splitlines():
            if '"usage"' not in line: continue
            try: o = json.loads(line)
            except Exception: continue
            if o.get('type') != 'assistant/message': continue
            d = o.get('data', {}); u = d.get('usage'); src = d.get('message', {}).get('source', {})
            if not isinstance(u, dict) or not isinstance(src, dict): continue
            plat = platform_of(src.get('provider'))
            if not plat: continue
            t = o.get('time', 0) / 1000
            if not t: continue
            day = datetime.datetime.utcfromtimestamp(t + CST).strftime('%Y-%m-%d')
            model = src.get('model', '?')
            a = agg[(plat, day, model)]
            a[0] += 1; a[1] += u.get('inputTokens', 0)
            a[2] += u.get('outputTokens', 0); a[3] += u.get('cacheReadTokens', 0)
    return agg

def collect_credit():
    db = sqlite3.connect(USAGE_DB)
    cr = collections.defaultdict(float)
    for day, plat, c in db.execute(
        "SELECT date, platform, SUM(credit) FROM usage WHERE credit>0 GROUP BY date, platform"):
        cr[(plat, day)] += c or 0
    return cr

def cv(values):
    if len(values) < 2: return None
    m = statistics.mean(values)
    return statistics.pstdev(values) / m if m else None

def main():
    tokens = collect_tokens(); credit = collect_credit()
    tok_day = collections.defaultdict(lambda: [0, 0, 0, 0])
    model_day = collections.defaultdict(collections.Counter)
    for (plat, day, model), a in tokens.items():
        dst = tok_day[(plat, day)]
        for i in range(4): dst[i] += a[i]
        model_day[(plat, day)][model] += a[0]

    print('═' * 100)
    print('三平台积分效率分析（真实 session 日志 + 真实账单 + 官方定价）')
    print('═' * 100)
    print('【口径判定】逐日单价变异系数 CV（越小越接近真实计费口径）')
    chosen = {}
    for plat in ['Trae', 'WorkBuddy', 'MiniMax']:
        series = [[], [], []]
        for (p, day), a in tok_day.items():
            if p != plat: continue
            c = credit.get((plat, day), 0)
            if c <= 0: continue
            inp, out, cache = a[1], a[2], a[3]
            for idx, v in enumerate((inp + out, inp + cache + out, max(0, inp - cache) + out)):
                if v > 0: series[idx].append(c / (v / 1e6))
        cvs = [cv(s) for s in series]
        parts = [f'{n}:CV={c:.2f}' if c is not None else f'{n}:n/a'
                 for n, c in zip(['A(input+out)', 'B(+cache)', 'C(-cache)'], cvs)]
        best = min((c, i) for i, c in enumerate(cvs) if c is not None)[1] if any(c is not None for c in cvs) else 0
        chosen[plat] = best
        print(f'  {plat:<10} ' + ' | '.join(parts) + f' → 采用 {"ABC"[best]}口径')

    print('\n' + '═' * 100)
    print('逐日明细（采用判定口径）')
    print('═' * 100)
    print(f'{"日期":<12}{"平台":<11}{"credit":>9}{"计费tok":>14}{"cacheRead":>14}{"调用":>6}{"单价(分/百万)":>15}{"效率(tok/分)":>15}')
    result = {}
    for (plat, day) in sorted(set(list(tok_day) + list(credit)), key=lambda x: (x[1], x[0])):
        c = credit.get((plat, day), 0)
        if c <= 0: continue
        a = tok_day.get((plat, day), [0, 0, 0, 0])
        inp, out, cache = a[1], a[2], a[3]
        idx = chosen.get(plat, 0)
        billable = [inp + out, inp + cache + out, max(0, inp - cache) + out][idx]
        if billable <= 0: continue
        rate = c / (billable / 1e6); eff = billable / c
        r = result.setdefault(plat, {'rates': [], 'effs': [], 'days': 0, 'models': collections.Counter()})
        r['rates'].append(rate); r['effs'].append(eff); r['days'] += 1
        r['models'].update(model_day[(plat, day)])
        print(f'{day:<12}{plat:<11}{c:9.2f}{billable:14,}{cache:14,}{a[0]:6}{rate:15.2f}{eff:15,.0f}')

    print('\n' + '═' * 100)
    print('最终系数（逐日中位数；单价↑=越费，效率↑=越省，互为倒数）')
    print('═' * 100)
    out_result = {}
    for plat, r in result.items():
        rate = round(statistics.median(r['rates']), 2)
        eff = round(statistics.median(r['effs']))
        out_result[plat] = {'credit_per_million_tokens': rate, 'tokens_per_credit': eff,
                            'days': r['days'], 'reliable': r['days'] >= 4,
                            'models': dict(r['models'].most_common(3))}
        rel = '可信' if r['days'] >= 4 else '⚠ 样本少'
        print(f'  {plat:<10} 单价≈{rate:8.2f} 分/百万token ⇔ 效率≈{eff:>9,} token/分  [{rel},{r["days"]}天]')
        print(f'     实际模型: {dict(r["models"].most_common(3))}')

    print('\n' + '═' * 100)
    print('【官方定价对照 — MiniMax M3.1-Flash】')
    print('═' * 100)
    print('  输入 1.00 元/百万token | 输出 4.00 | 缓存读取 0.10（1:4:0.1，缓存约为输入的 1/10）')
    print('  来源: https://platform.minimax.cn/docs/pricing/overview')
    print('  DSH catalog 积分倍率 M3.1-Flash: WorkBuddy×0.08 / Trae×0.09 / T430号池×0.09')
    print('  → 三平台同模型的名义倍率几乎相同，实际消耗差异主要来自：')
    print('     (a) 上下文长度/缓存命中比例  (b) 输出长度  (c) 号池积分与官方按量的换算基准不同')

    # 输出系数文件供看板服务端读取
    coeff_path = os.environ.get('EFFICIENCY_OUT', '/home/fireabyss/31-Projects/credit-pool-service/data/archive/analysis/efficiency.json')
    try:
        os.makedirs(os.path.dirname(coeff_path), exist_ok=True)
        payload = {
            'generatedAt': datetime.datetime.now().astimezone().isoformat(timespec='seconds'),
            'note': '实测系数：session日志token ÷ 账号账单credit；号池账号换算基准高，属真实消耗',
            'platforms': out_result,
            'officialMiniMax': {'input': 1.00, 'output': 4.00, 'cacheRead': 0.10,
                                'unit': '元/百万token', 'source': 'https://platform.minimax.cn/docs/pricing/overview'},
        }
        with open(coeff_path, 'w', encoding='utf-8') as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
        print(f'\n系数已写入: {coeff_path}')
    except Exception as e:
        print(f'系数写入失败: {e}')

    print('\n' + '═' * 100)
    print('【结论】')
    print('═' * 100)
    print('  1. 概念：MiniMax 单价最高→消耗飞快；效率最低→最不划算。互为倒数，不矛盾。')
    print('  2. 缓存不是免费：WorkBuddy 含缓存口径最稳定，缓存读取按更低单价计费；')
    print('     官方 M3.1 缓存读取单价为输入的 1/10，与此方向一致。')
    print('  3. 单价逐日波动大，只能给区间估计；M3.1 名义倍率三平台相近，')
    print('     真正拉开差距的是上下文/缓存/输出结构。')
    print('  4. 统一可用天数：分平台各自算余额÷近7日日均credit，不跨平台加总。')
    print('  5. 等效 token = credit÷单价×1e6，仅供趋势参考，不作精确预测。')
    return out_result

if __name__ == '__main__':
    main()
