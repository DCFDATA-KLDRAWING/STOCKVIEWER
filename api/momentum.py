from http.server import BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs
import json
import time
from datetime import date, datetime, timedelta, timezone
from concurrent.futures import ThreadPoolExecutor
import pandas as pd
import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

TW = 'https://www.twse.com.tw/rwd/zh'
OT = 'https://www.tpex.org.tw/www/zh-tw'
MARKETS = ('上市', '上櫃')
EMPTY = '很抱歉，沒有符合條件的資料!'
KEY = ['市場', '代號']
PRICE = ['開盤', '最高', '最低', '收盤']
VOL = '成交量(張)'
NET = ['外資兩日買賣超(張)', '投信兩日買賣超(張)']
OUT = ['名稱', '代號', '市場', '收盤價', VOL, '量比', *NET]


def create_session():
    session = requests.Session()
    retry = Retry(total=2, backoff_factor=0.5, status_forcelist=(429, 500, 502, 503, 504))
    session.mount('https://', HTTPAdapter(max_retries=retry, pool_connections=20, pool_maxsize=20))
    session.headers.update({'User-Agent': 'Mozilla/5.0'})
    return session


def get_json(session, url, **params):
    time.sleep(0.05)  # Vercel 高速併發微幅間隔，防止觸發 10 秒超時
    response = session.get(url, params=params, timeout=(8, 25))
    response.raise_for_status()
    return response.json()


def number(series):
    return pd.to_numeric(series.astype('string').str.replace(',', '', regex=False).str.strip(), errors='coerce')


def fetch_roster(session):
    specs = [
        ('https://openapi.twse.com.tw/v1/opendata/t187ap03_L', '公司代號', '公司簡稱', '實收資本額'),
        ('https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O', 'SecuritiesCompanyCode', 'CompanyAbbreviation', 'Paidin.Capital.NTDollars'),
    ]
    frames = []
    for market, (url, code, name, capital) in zip(MARKETS, specs):
        rows = get_json(session, url)
        if not isinstance(rows, list) or not rows:
            raise ValueError(f'{market}公司名冊異常')
        frame = pd.DataFrame(rows)[[code, name, capital]].set_axis(['代號', '簡稱', '股本'], axis=1)
        frame['代號'] = frame['代號'].astype('string').str.strip()
        frame['股本'] = number(frame['股本'])
        keep = frame['代號'].str.fullmatch(r'[1-9][0-9]{3}', na=False)
        keep &= ~frame['代號'].str.startswith('91', na=False)
        keep &= ~frame['簡稱'].astype('string').str.contains(r'[-－]DR\s*$', case=False, na=False)
        frames.append(frame.loc[keep, ['代號', '股本']].assign(市場=market))
    return pd.concat(frames, ignore_index=True).set_index(KEY, verify_integrity=True)


def fetch_daily(session, market, day, funds=False):
    stamp = day.strftime('%Y%m%d')
    listed = market == '上市'
    if listed:
        path = '/fund/T86' if funds else '/afterTrading/MI_INDEX'
        key = 'selectType' if funds else 'type'
        obj = get_json(session, TW + path, date=stamp, response='json', **{key: 'ALLBUT0999'})
    else:
        path = '/insti/dailyTrade' if funds else '/afterTrading/dailyQuotes'
        extra = {'type': 'Daily', 'sect': 'AL'} if funds else {}
        obj = get_json(session, OT + path, date=day.strftime('%Y/%m/%d'), response='json', **extra)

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
    fields, rows = table['fields'], table['data']
    if rows == []:
        return None

    if funds and not listed:
        trio = ['買進股數', '賣出股數', '買賣超股數']
        if fields != ['代號', '名稱', *(trio * 7), '三大法人買賣超股數合計']:
            raise ValueError('上櫃法人欄位結構已變更')
        frame = pd.DataFrame(rows, columns=fields).iloc[:, [0, 4, 13]].copy()
        frame.columns = ['代號', *NET]
    else:
        if funds:
            source = ['證券代號', '外陸資買賣超股數(不含外資自營商)', '投信買賣超股數']
            target = ['代號', *NET]
        else:
            source = (['證券代號', '證券名稱', '開盤價', '最高價', '最低價', '收盤價', '成交股數']
                      if listed else ['代號', '名稱', *PRICE, '成交股數'])
            target = ['代號', '名稱', *PRICE, VOL]
        frame = pd.DataFrame(rows, columns=fields)[source].set_axis(target, axis=1)

    frame['代號'] = frame['代號'].astype('string').str.strip()
    for col in NET if funds else [*PRICE, VOL]:
        frame[col] = number(frame[col])
        if col not in PRICE:
            frame[col] = frame[col] / 1000
    if not funds:
        frame = frame.dropna(subset=[*PRICE, VOL]).loc[lambda x: x[VOL] > 0]
    return frame.assign(市場=market, 日期=day)


def run_screener(end_date_str):
    taipei_today = datetime.now(timezone(timedelta(hours=8))).date()
    end = date.fromisoformat(end_date_str) if end_date_str else taipei_today
    if end > taipei_today:
        raise ValueError('查詢日期不可晚於台灣今天')

    session = create_session()
    universe = fetch_roster(session)

    # 併發偵測最近 20 個曆日找出 10 個交易日，大幅縮短執行時間至 2~3 秒
    candidate_days = [end - timedelta(days=offset) for offset in range(22)]

    def fetch_pair(d):
        return d, [fetch_daily(session, m, d, funds=False) for m in MARKETS]

    dates, quotes = [], []
    with ThreadPoolExecutor(max_workers=6) as executor:
        for day, pair in executor.map(fetch_pair, candidate_days):
            if all(q is None for q in pair):
                continue
            if any(q is None for q in pair):
                raise ValueError(f'{day} 只有單一市場有行情（可能盤後資料尚未公布完成）')
            dates.append(day)
            quotes.extend(pair)
            if len(dates) == 10:
                break

    if len(dates) < 10:
        raise ValueError('往前查 22 個曆日仍不足 10 個交易日')

    # 併發抓取最近兩日法人報表
    fund_tasks = [(m, d) for d in dates[:2] for m in MARKETS]
    with ThreadPoolExecutor(max_workers=4) as executor:
        reports = list(executor.map(lambda args: fetch_daily(session, args[0], args[1], funds=True), fund_tasks))

    if any(r is None for r in reports):
        raise ValueError('最近兩個交易日的三大法人報表尚未齊全，請稍後再試')

    flows = pd.concat(reports, ignore_index=True).merge(universe.reset_index()[KEY], on=KEY, validate='many_to_one')
    flows = flows.set_index([*KEY, '日期'], verify_integrity=True)
    totals = flows.groupby(level=KEY)[NET].sum(min_count=2)

    prices = pd.concat(quotes, ignore_index=True).merge(universe.reset_index(), on=KEY, validate='many_to_one')
    prices = prices.set_index([*KEY, '日期'], verify_integrity=True)
    close = prices['收盤'].unstack('日期').reindex(columns=dates)
    volume = prices[VOL].unstack('日期').reindex(columns=dates)
    ma = close.iloc[:, :5].mean(axis=1, skipna=False)
    prev_ma = close.iloc[:, 1:6].mean(axis=1, skipna=False)
    avg_vol = volume.iloc[:, :5].mean(axis=1, skipna=False)

    today = prices.loc[prices.index.get_level_values('日期') == dates[0]].droplevel('日期').join(totals)
    today['量比'] = today[VOL] / avg_vol.reindex(today.index)
    bias = (today['收盤'] - ma.reindex(today.index)) / ma.reindex(today.index) * 100
    prev_value = close[dates[1]] * volume[dates[1]]

    keep = (
        (today['股本'] > 0)
        & (prev_value.reindex(today.index) >= 500_000)
        & (ma.gt(prev_ma).reindex(today.index))
        & (today['量比'] > 1.5)
        & (today[VOL] >= 1000)
        & ((today[NET[0]] > 0) | (today[NET[1]] > 0))
        & (bias.reindex(today.index) <= 12)
        & ((today['收盤'] - today['最低']) > (today['最高'] - today['收盤']))
        & (today['收盤'] > today['開盤'])
    )

    result = today.loc[keep.fillna(False)].reset_index().rename(columns={'收盤': '收盤價'})
    final_df = result[OUT].sort_values(VOL, ascending=False, kind='stable').copy()

    # 格式化數值便於前端直接顯示
    records = []
    for _, row in final_df.iterrows():
        records.append({
            'name': str(row['名稱']).strip(),
            'symbol': str(row['代號']).strip(),
            'market': str(row['市場']).strip(),
            'close': round(float(row['收盤價']), 2),
            'volume': int(round(float(row[VOL]))),
            'volRatio': round(float(row['量比']), 2),
            'foreignNet': int(round(float(row['外資兩日買賣超(張)']))),
            'trustNet': int(round(float(row['投信兩日買賣超(張)']))),
        })

    return str(dates[0]), records


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        query = parse_qs(urlparse(self.path).query)
        target_date = query.get('date', [None])[0]

        try:
            asof_date, items = run_screener(target_date)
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