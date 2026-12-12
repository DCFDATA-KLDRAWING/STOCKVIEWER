from http.server import BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs, urlencode
from urllib.request import Request, urlopen
import json
import re
import time
from datetime import date, datetime, timedelta, timezone
from concurrent.futures import ThreadPoolExecutor

TW = 'https://www.twse.com.tw/rwd/zh'
OT = 'https://www.tpex.org.tw/www/zh-tw'
MARKETS = ('上市', '上櫃')
EMPTY = '很抱歉，沒有符合條件的資料!'


def fetch_json(url, params=None):
    if params:
        url = f"{url}?{urlencode(params)}"
    time.sleep(0.05)
    req = Request(url, headers={'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'})
    with urlopen(req, timeout=20) as resp:
        raw = resp.read().decode('utf-8')
        return json.loads(raw)


def parse_num(val):
    if val is None:
        return None
    s = str(val).replace(',', '').strip()
    if not s or s in ('---', '--', 'X', '除息', '除權', '除權息'):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def fetch_roster():
    """取得上市與上櫃普通股名冊與實收資本額，回傳 {(市場, 代號): 股本}"""
    specs = [
        ('上市', 'https://openapi.twse.com.tw/v1/opendata/t187ap03_L', '公司代號', '公司簡稱', '實收資本額'),
        ('上櫃', 'https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O', 'SecuritiesCompanyCode', 'CompanyAbbreviation', 'Paidin.Capital.NTDollars'),
    ]
    universe = {}
    for market, url, code_k, name_k, cap_k in specs:
        rows = fetch_json(url)
        if not isinstance(rows, list) or not rows:
            raise ValueError(f'{market}公司名冊異常')
        for r in rows:
            code = str(r.get(code_k, '')).strip()
            name = str(r.get(name_k, '')).strip()
            cap = parse_num(r.get(cap_k))
            if not re.fullmatch(r'[1-9][0-9]{3}', code):
                continue
            if code.startswith('91'):
                continue
            if re.search(r'[-－]DR\s*$', name, flags=re.IGNORECASE):
                continue
            universe[(market, code)] = cap if cap is not None else 0.0
    return universe


def fetch_daily(market, day, funds=False):
    """抓取單日行情或法人資料，回傳 {(市場, 代號): dict}"""
    stamp = day.strftime('%Y%m%d')
    listed = (market == '上市')
    if listed:
        path = '/fund/T86' if funds else '/afterTrading/MI_INDEX'
        key = 'selectType' if funds else 'type'
        obj = fetch_json(TW + path, {'date': stamp, 'response': 'json', key: 'ALLBUT0999'})
    else:
        path = '/insti/dailyTrade' if funds else '/afterTrading/dailyQuotes'
        params = {'date': day.strftime('%Y/%m/%d'), 'response': 'json'}
        if funds:
            params.update({'type': 'Daily', 'sect': 'AL'})
        obj = fetch_json(OT + path, params)

    stat = obj.get('stat')
    if listed and stat == EMPTY:
        return None
    if str(stat).lower() != 'ok' or obj.get('date') != stamp:
        return None

    if listed and funds:
        table = obj
    elif listed:
        table = next((t for t in obj.get('tables', []) if {'證券代號', '收盤價'} <= set(t.get('fields', []))), None)
    else:
        title = '三大法人買賣明細資訊' if funds else '上櫃股票行情'
        table = next((t for t in obj.get('tables', []) if t.get('title') == title), None)

    if not table:
        return None
    fields = table.get('fields', [])
    rows = table.get('data', [])
    if not rows:
        return None

    result = {}
    if funds:
        if not listed:
            trio = ['買進股數', '賣出股數', '買賣超股數']
            if fields != ['代號', '名稱', *(trio * 7), '三大法人買賣超股數合計']:
                raise ValueError('上櫃法人欄位結構已變更')
            for r in rows:
                code = str(r[0]).strip()
                f_net = parse_num(r[4])
                t_net = parse_num(r[13])
                result[(market, code)] = {
                    'foreign': f_net / 1000.0 if f_net is not None else None,
                    'trust': t_net / 1000.0 if t_net is not None else None,
                }
        else:
            idx_code = fields.index('證券代號')
            idx_f = fields.index('外陸資買賣超股數(不含外資自營商)')
            idx_t = fields.index('投信買賣超股數')
            for r in rows:
                code = str(r[idx_code]).strip()
                f_net = parse_num(r[idx_f])
                t_net = parse_num(r[idx_t])
                result[(market, code)] = {
                    'foreign': f_net / 1000.0 if f_net is not None else None,
                    'trust': t_net / 1000.0 if t_net is not None else None,
                }
    else:
        if listed:
            idx_code = fields.index('證券代號')
            idx_name = fields.index('證券名稱')
            idx_o = fields.index('開盤價')
            idx_h = fields.index('最高價')
            idx_l = fields.index('最低價')
            idx_c = fields.index('收盤價')
            idx_v = fields.index('成交股數')
        else:
            idx_code = fields.index('代號')
            idx_name = fields.index('名稱')
            idx_o = fields.index('開盤')
            idx_h = fields.index('最高')
            idx_l = fields.index('最低')
            idx_c = fields.index('收盤')
            idx_v = fields.index('成交股數')

        for r in rows:
            code = str(r[idx_code]).strip()
            o = parse_num(r[idx_o])
            h = parse_num(r[idx_h])
            l = parse_num(r[idx_l])
            c = parse_num(r[idx_c])
            v = parse_num(r[idx_v])
            if None in (o, h, l, c, v) or v <= 0:
                continue
            result[(market, code)] = {
                'name': str(r[idx_name]).strip(),
                'open': o,
                'high': h,
                'low': l,
                'close': c,
                'vol': v / 1000.0,  # 股換張
            }
    return result


def run_screener(params_dict):
    taipei_today = datetime.now(timezone(timedelta(hours=8))).date()
    end_date_str = params_dict.get('date')
    end = date.fromisoformat(end_date_str) if end_date_str else taipei_today
    if end > taipei_today:
        raise ValueError('查詢日期不可晚於台灣今天')

    # 讀取前端傳入的可調式參數（具備預設值防呆）
    ma_days = max(2, min(20, int(params_dict.get('maDays', 5))))
    min_vol_ratio = float(params_dict.get('volRatio', 1.5))
    min_vol = float(params_dict.get('minVol', 1000))
    max_bias = float(params_dict.get('maxBias', 12.0))
    min_prev_val = float(params_dict.get('minPrevVal', 500000))  # 500,000 千元 = 5億
    inst_mode = params_dict.get('instMode', 'either')  # 'either' | 'both' | 'foreign' | 'trust' | 'none'
    require_red = params_dict.get('requireRed', 'true') == 'true'
    require_lower_shadow = params_dict.get('requireLowerShadow', 'true') == 'true'

    need_days = ma_days + 2  # 算今日 MA 與昨日 MA 所需最少交易日數

    universe = fetch_roster()

    # 併發偵測最近曆日找出所需交易日數
    candidate_days = [end - timedelta(days=offset) for offset in range(35)]

    def fetch_pair(d):
        return d, [fetch_daily(m, d, funds=False) for m in MARKETS]

    dates = []
    daily_quotes = []  # list of dict {(market, code): quote}
    with ThreadPoolExecutor(max_workers=6) as executor:
        for day, pair in executor.map(fetch_pair, candidate_days):
            if all(q is None for q in pair):
                continue
            if any(q is None for q in pair):
                raise ValueError(f'{day} 只有單一市場有行情（可能盤後資料尚未公布完成）')
            merged_day = {}
            merged_day.update(pair[0])
            merged_day.update(pair[1])
            dates.append(day)
            daily_quotes.append(merged_day)
            if len(dates) == need_days:
                break

    if len(dates) < need_days:
        raise ValueError(f'往前查 35 個曆日仍不足 {need_days} 個交易日')

    # 併發抓取最近兩日法人報表
    fund_tasks = [(m, d) for d in dates[:2] for m in MARKETS]
    with ThreadPoolExecutor(max_workers=4) as executor:
        reports = list(executor.map(lambda args: fetch_daily(args[0], args[1], funds=True), fund_tasks))

    if any(r is None for r in reports):
        raise ValueError('最近兩個交易日的三大法人報表尚未齊全，請稍後再試')

    day0_funds = {**reports[0], **reports[1]}
    day1_funds = {**reports[2], **reports[3]}

    today_map = daily_quotes[0]
    yest_map = daily_quotes[1]
    records = []

    for key, cap in universe.items():
        if cap <= 0 or key not in today_map or key not in yest_map:
            continue

        t_q = today_map[key]
        y_q = yest_map[key]

        # 1. 前日成交金額門檻 (收盤價 * 張數 >= 500,000 千元)
        if (y_q['close'] * y_q['vol']) < min_prev_val:
            continue

        # 2. 最小成交張數
        if t_q['vol'] < min_vol:
            continue

        # 3. 檢查最近 ma_days + 1 天是否完整無停牌
        closes = []
        vols = []
        missing = False
        for d_idx in range(ma_days + 1):
            q_item = daily_quotes[d_idx].get(key)
            if not q_item:
                missing = True
                break
            closes.append(q_item['close'])
            vols.append(q_item['vol'])
        if missing:
            continue

        ma_today = sum(closes[:ma_days]) / ma_days
        ma_prev = sum(closes[1:ma_days + 1]) / ma_days
        avg_vol = sum(vols[:ma_days]) / ma_days

        # 4. 均線上揚
        if not (ma_today > ma_prev):
            continue

        # 5. 量比門檻
        vol_ratio = t_q['vol'] / avg_vol if avg_vol > 0 else 0
        if not (vol_ratio > min_vol_ratio):
            continue

        # 6. 乖離率上限
        bias = ((t_q['close'] - ma_today) / ma_today) * 100.0
        if not (bias <= max_bias):
            continue

        # 7. 收紅 K 與 下影線 > 上影線
        if require_red and not (t_q['close'] > t_q['open']):
            continue
        if require_lower_shadow and not ((t_q['close'] - t_q['low']) > (t_q['high'] - t_q['close'])):
            continue

        # 8. 兩日法人買賣超計算 (兩日皆須有值)
        f0 = day0_funds.get(key)
        f1 = day1_funds.get(key)
        if not f0 or not f1 or f0['foreign'] is None or f1['foreign'] is None or f0['trust'] is None or f1['trust'] is None:
            continue

        foreign_2d = f0['foreign'] + f1['foreign']
        trust_2d = f0['trust'] + f1['trust']

        if inst_mode == 'either' and not (foreign_2d > 0 or trust_2d > 0):
            continue
        elif inst_mode == 'both' and not (foreign_2d > 0 and trust_2d > 0):
            continue
        elif inst_mode == 'foreign' and not (foreign_2d > 0):
            continue
        elif inst_mode == 'trust' and not (trust_2d > 0):
            continue

        records.append({
            'name': t_q['name'],
            'symbol': key[1],
            'market': key[0],
            'close': round(t_q['close'], 2),
            'volume': int(round(t_q['vol'])),
            'volRatio': round(vol_ratio, 2),
            'bias': round(bias, 2),
            'foreignNet': int(round(foreign_2d)),
            'trustNet': int(round(trust_2d)),
        })

    # 依成交量(張)由大到小排序
    records.sort(key=lambda x: x['volume'], reverse=True)
    return str(dates[0]), records


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        raw_qs = parse_qs(urlparse(self.path).query)
        params_dict = {k: v[0] for k, v in raw_qs.items() if v}

        try:
            asof_date, items = run_screener(params_dict)
            payload = {
                'ok': True,
                'asof': asof_date,
                'count': len(items),
                'data': items
            }
            self.send_response(200)
        except Exception as e:
            payload = {
                'ok': False,
                'error': f'{type(e).__name__}: {str(e)}'
            }
            self.send_response(400)

        self.send_header('Content-type', 'application/json; charset=utf-8')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.end_headers()
        self.wfile.write(json.dumps(payload, ensure_ascii=False).encode('utf-8'))