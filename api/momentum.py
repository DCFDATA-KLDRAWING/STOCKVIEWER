from http.server import BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs, urlencode
from urllib.request import Request, urlopen
import json
import re
import time
from datetime import date, datetime, timedelta, timezone

TW = 'https://www.twse.com.tw/rwd/zh'
OT = 'https://www.tpex.org.tw/www/zh-tw'
MARKETS = ('上市', '上櫃')
EMPTY = '很抱歉，沒有符合條件的資料!'


def get_json(url, params=None):
    """禮貌性單線程請求台灣證交所/櫃買中心官方接口，避開海外IP併發限流"""
    if params:
        url = f"{url}?{urlencode(params)}"
    time.sleep(0.22)  # 適度間隔，既不觸發官方防火牆限流，又能確保總耗時 < 7 秒
    req = Request(url, headers={
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept': 'application/json, text/plain, */*',
        'Referer': 'https://www.twse.com.tw/'
    })
    with urlopen(req, timeout=10) as resp:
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
        rows = get_json(url)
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
        obj = get_json(TW + path, {'date': stamp, 'response': 'json', key: 'ALLBUT0999'})
    else:
        path = '/insti/dailyTrade' if funds else '/afterTrading/dailyQuotes'
        params = {'date': day.strftime('%Y/%m/%d'), 'response': 'json'}
        if funds:
            params.update({'type': 'Daily', 'sect': 'AL'})
        obj = get_json(OT + path, params)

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
                'vol': v / 1000.0,
            }
    return result


def run_screener(params_dict):
    taipei_today = datetime.now(timezone(timedelta(hours=8))).date()
    end_date_str = params_dict.get('date')
    end = date.fromisoformat(end_date_str) if end_date_str else taipei_today
    if end > taipei_today:
        raise ValueError('查詢日期不可晚於台灣今天')

    # 讀取前端可調式參數
    ma_days = max(2, min(15, int(params_dict.get('maDays', 5))))
    min_vol_ratio = float(params_dict.get('volRatio', 1.5))
    min_vol = float(params_dict.get('minVol', 1000))
    max_bias = float(params_dict.get('maxBias', 12.0))
    min_prev_val = float(params_dict.get('minPrevVal', 500000))
    inst_mode = params_dict.get('instMode', 'either')
    require_red = params_dict.get('requireRed', 'true') == 'true'
    require_lower_shadow = params_dict.get('requireLowerShadow', 'true') == 'true'

    need_days = ma_days + 1  # 例如 5MA 只需要今天+前5天 = 6 個交易日（足以算今日5MA與昨日5MA）

    universe = fetch_roster()

    dates = []
    daily_quotes = []
    for offset in range(25):
        day = end - timedelta(days=offset)
        if day.weekday() >= 5:  # 跳過週六日
            continue
        q_tw = fetch_daily('上市', day, funds=False)
        q_ot = fetch_daily('上櫃', day, funds=False)
        if q_tw is None and q_ot is None:
            continue
        if q_tw is None or q_ot is None:
            raise ValueError(f'{day} 只有單一市場有行情，請確認盤後資料是否已公布')
        merged = {**q_tw, **q_ot}
        dates.append(day)
        daily_quotes.append(merged)
        if len(dates) == need_days:
            break

    if len(dates) < need_days:
        raise ValueError(f'往前查 25 個曆日仍不足 {need_days} 個交易日')

    # 抓取最近兩日法人報表（僅當有設定法人條件時才抓，更省時間）
    need_inst = (inst_mode != 'none')
    day0_funds, day1_funds = {}, {}
    if need_inst:
        f0_tw = fetch_daily('上市', dates[0], funds=True)
        f0_ot = fetch_daily('上櫃', dates[0], funds=True)
        f1_tw = fetch_daily('上市', dates[1], funds=True)
        f1_ot = fetch_daily('上櫃', dates[1], funds=True)
        if any(r is None for r in (f0_tw, f0_ot, f1_tw, f1_ot)):
            raise ValueError('最近兩個交易日的三大法人報表尚未齊全（通常於交易日 16:30 後公布），請稍後再試')
        day0_funds = {**f0_tw, **f0_ot}
        day1_funds = {**f1_tw, **f1_ot}

    today_map = daily_quotes[0]
    yest_map = daily_quotes[1]
    records = []

    for key, cap in universe.items():
        if cap <= 0 or key not in today_map or key not in yest_map:
            continue

        t_q = today_map[key]
        y_q = yest_map[key]

        if (y_q['close'] * y_q['vol']) < min_prev_val:
            continue
        if t_q['vol'] < min_vol:
            continue

        closes = []
        vols = []
        missing = False
        for d_idx in range(need_days):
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

        if not (ma_today > ma_prev):
            continue

        vol_ratio = t_q['vol'] / avg_vol if avg_vol > 0 else 0
        if not (vol_ratio > min_vol_ratio):
            continue

        bias = ((t_q['close'] - ma_today) / ma_today) * 100.0
        if not (bias <= max_bias):
            continue

        if require_red and not (t_q['close'] > t_q['open']):
            continue
        if require_lower_shadow and not ((t_q['close'] - t_q['low']) > (t_q['high'] - t_q['close'])):
            continue

        foreign_2d = 0.0
        trust_2d = 0.0
        if need_inst:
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
                'data': items,
            }
            self.send_response(200)
        except Exception as e:
            payload = {
                'ok': False,
                'error': f'{type(e).__name__}: {str(e)}',
            }
            self.send_response(400)

        self.send_header('Content-type', 'application/json; charset=utf-8')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.end_headers()
        self.wfile.write(json.dumps(payload, ensure_ascii=False).encode('utf-8'))