from http.server import BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs, urlencode
from urllib.request import Request, urlopen
import json
import re
from datetime import date, datetime, timedelta, timezone
from concurrent.futures import ThreadPoolExecutor

# 內建預設 FinMind Token（若前端有傳 token 則優先使用前端的）
DEFAULT_FM_TOKEN = "eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9.eyJ1c2VyX2lkIjoiMDkzNzkzNzk5NSIsImVtYWlsIjoiejA5Mzc5Mzc5OTVAZ21haWwuY29tIiwidG9rZW5fdmVyc2lvbiI6MH0.6UR61zb7qQDPC5tZVxforC9BmeR39vQirXh0vy9mZVM"
FM_API_URL = "https://api.finmindtrade.com/api/v4/data"


def fetch_fm_dataset(dataset, target_date_str, token):
    """透過 FinMind 全球 CDN 單次抓取「全市場單日」所有股票資料（極速 < 0.3秒）"""
    params = {
        "dataset": dataset,
        "start_date": target_date_str,
        "end_date": target_date_str,
    }
    if token:
        params["token"] = token

    url = f"{FM_API_URL}?{urlencode(params)}"
    req = Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urlopen(req, timeout=12) as resp:
        raw = resp.read().decode("utf-8")
        obj = json.loads(raw)
        if obj.get("status") != 200:
            raise ValueError(f"FinMind 回應異常 ({dataset}): {obj.get('msg', '未知錯誤')}")
        return obj.get("data", [])


def fetch_stock_info_map(token):
    """取得全市場股票基本資料（對應股票名稱與上市/上櫃別，並過濾非4碼普通股）"""
    params = {"dataset": "TaiwanStockInfo"}
    if token:
        params["token"] = token
    url = f"{FM_API_URL}?{urlencode(params)}"
    req = Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urlopen(req, timeout=12) as resp:
        obj = json.loads(resp.read().decode("utf-8"))
        rows = obj.get("data", [])

    info_map = {}
    for r in rows:
        code = str(r.get("stock_id", "")).strip()
        name = str(r.get("stock_name", "")).strip()
        m_type = str(r.get("type", "")).strip().lower()

        # 只保留 4 碼一般普通股（排除 ETF 00開頭、TDR 91開頭、特別股等）
        if not re.fullmatch(r"[1-9][0-9]{3}", code):
            continue
        if code.startswith("91"):
            continue
        if re.search(r"[-－]DR\s*$", name, flags=re.IGNORECASE):
            continue
        if m_type not in ("twse", "tpex"):
            continue

        info_map[code] = {
            "name": name,
            "market": "上市" if m_type == "twse" else "上櫃",
        }
    return info_map


def run_screener(params_dict):
    taipei_today = datetime.now(timezone(timedelta(hours=8))).date()
    end_date_str = params_dict.get("date")
    end = date.fromisoformat(end_date_str) if end_date_str else taipei_today
    if end > taipei_today:
        raise ValueError("查詢日期不可晚於台灣今天")

    token = params_dict.get("token") or DEFAULT_FM_TOKEN

    # 讀取前端傳入的可調式參數
    ma_days = max(2, min(20, int(params_dict.get("maDays", 5))))
    min_vol_ratio = float(params_dict.get("volRatio", 1.5))
    min_vol = float(params_dict.get("minVol", 1000))
    max_bias = float(params_dict.get("maxBias", 12.0))
    min_prev_val = float(params_dict.get("minPrevVal", 500000))  # 千元 (500,000 = 5億)
    inst_mode = params_dict.get("instMode", "either")
    require_red = params_dict.get("requireRed", "true") == "true"
    require_lower_shadow = params_dict.get("requireLowerShadow", "true") == "true"

    need_days = ma_days + 2

    # 1. 取得股票名稱與市場別對照表
    info_map = fetch_stock_info_map(token)

    # 2. 併發抓取最近 16 個曆日（排除週末）的全市場股價，找出最近 need_days 個交易日
    candidate_days = []
    for offset in range(25):
        d = end - timedelta(days=offset)
        if d.weekday() < 5:  # 先跳過週六日加速
            candidate_days.append(d)
        if len(candidate_days) >= need_days + 5:
            break

    def fetch_day_prices(d):
        d_str = d.isoformat()
        rows = fetch_fm_dataset("TaiwanStockPrice", d_str, token)
        return d_str, rows

    trading_days = []
    daily_price_maps = []  # list of dict {code: quote}

    with ThreadPoolExecutor(max_workers=6) as executor:
        for d_str, rows in executor.map(fetch_day_prices, candidate_days):
            if not rows:
                continue
            day_map = {}
            for r in rows:
                code = str(r.get("stock_id", "")).strip()
                if code not in info_map:
                    continue
                vol_shares = float(r.get("Trading_Volume") or 0)
                if vol_shares <= 0:
                    continue
                o = float(r.get("open") or 0)
                h = float(r.get("max") or 0)
                l = float(r.get("min") or 0)
                c = float(r.get("close") or 0)
                if o <= 0 or h <= 0 or l <= 0 or c <= 0:
                    continue
                day_map[code] = {
                    "open": o,
                    "high": h,
                    "low": l,
                    "close": c,
                    "vol": vol_shares / 1000.0,  # 股換張
                }
            if len(day_map) > 100:  # 確認為有效完整交易日
                trading_days.append(d_str)
                daily_price_maps.append(day_map)
            if len(trading_days) == need_days:
                break

    if len(trading_days) < need_days:
        raise ValueError(f"往前查詢仍不足 {need_days} 個完整交易日（可能今日盤後資料尚未更新）")

    # 3. 併發抓取最近兩個交易日的「全市場三大法人買賣超」
    with ThreadPoolExecutor(max_workers=2) as executor:
        inst_results = list(executor.map(
            lambda d_str: fetch_fm_dataset("TaiwanStockInstitutionalInvestorsBuySell", d_str, token),
            trading_days[:2]
        ))

    if not inst_results[0] or not inst_results[1]:
        raise ValueError(f"交易日 {trading_days[0]} 或 {trading_days[1]} 的三大法人資料尚未公布齊全，請稍後再試")

    def parse_inst_rows(rows):
        f_map = {}
        for r in rows:
            code = str(r.get("stock_id", "")).strip()
            if code not in info_map:
                continue
            if code not in f_map:
                f_map[code] = {"foreign": 0.0, "trust": 0.0, "has_f": False, "has_t": False}
            name = str(r.get("name", "")).upper()
            net_lots = (float(r.get("buy") or 0) - float(r.get("sell") or 0)) / 1000.0
            if "FOREIGN_INVESTOR" in name or "外資" in name:
                if "DEALER" not in name and "自營" not in name:
                    f_map[code]["foreign"] += net_lots
                    f_map[code]["has_f"] = True
            elif "INVESTMENT_TRUST" in name or "投信" in name:
                f_map[code]["trust"] += net_lots
                f_map[code]["has_t"] = True
        return f_map

    day0_funds = parse_inst_rows(inst_results[0])
    day1_funds = parse_inst_rows(inst_results[1])

    today_map = daily_price_maps[0]
    yest_map = daily_price_maps[1]
    records = []

    for code, meta in info_map.items():
        if code not in today_map or code not in yest_map:
            continue

        t_q = today_map[code]
        y_q = yest_map[code]

        # 1. 前日成交金額門檻 (收盤價 * 張數 >= 500,000 千元)
        if (y_q["close"] * y_q["vol"]) < min_prev_val:
            continue

        # 2. 最小成交張數
        if t_q["vol"] < min_vol:
            continue

        # 3. 檢查最近 ma_days + 1 天是否完整無缺漏
        closes = []
        vols = []
        missing = False
        for d_idx in range(ma_days + 1):
            q_item = daily_price_maps[d_idx].get(code)
            if not q_item:
                missing = True
                break
            closes.append(q_item["close"])
            vols.append(q_item["vol"])
        if missing:
            continue

        ma_today = sum(closes[:ma_days]) / ma_days
        ma_prev = sum(closes[1:ma_days + 1]) / ma_days
        avg_vol = sum(vols[:ma_days]) / ma_days

        # 4. 均線上揚
        if not (ma_today > ma_prev):
            continue

        # 5. 量比門檻
        vol_ratio = t_q["vol"] / avg_vol if avg_vol > 0 else 0
        if not (vol_ratio > min_vol_ratio):
            continue

        # 6. 正乖離上限
        bias = ((t_q["close"] - ma_today) / ma_today) * 100.0
        if not (bias <= max_bias):
            continue

        # 7. 收紅 K 與 下影線 > 上影線
        if require_red and not (t_q["close"] > t_q["open"]):
            continue
        if require_lower_shadow and not ((t_q["close"] - t_q["low"]) > (t_q["high"] - t_q["close"])):
            continue

        # 8. 兩日法人買賣超檢驗
        f0 = day0_funds.get(code)
        f1 = day1_funds.get(code)
        if inst_mode != "none":
            if not f0 or not f1 or not (f0["has_f"] and f1["has_f"] and f0["has_t"] and f1["has_t"]):
                continue

        foreign_2d = (f0["foreign"] if f0 else 0.0) + (f1["foreign"] if f1 else 0.0)
        trust_2d = (f0["trust"] if f0 else 0.0) + (f1["trust"] if f1 else 0.0)

        if inst_mode == "either" and not (foreign_2d > 0 or trust_2d > 0):
            continue
        elif inst_mode == "both" and not (foreign_2d > 0 and trust_2d > 0):
            continue
        elif inst_mode == "foreign" and not (foreign_2d > 0):
            continue
        elif inst_mode == "trust" and not (trust_2d > 0):
            continue

        records.append({
            "name": meta["name"],
            "symbol": code,
            "market": meta["market"],
            "close": round(t_q["close"], 2),
            "volume": int(round(t_q["vol"])),
            "volRatio": round(vol_ratio, 2),
            "bias": round(bias, 2),
            "foreignNet": int(round(foreign_2d)),
            "trustNet": int(round(trust_2d)),
        })

    records.sort(key=lambda x: x["volume"], reverse=True)
    return trading_days[0], records


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        raw_qs = parse_qs(urlparse(self.path).query)
        params_dict = {k: v[0] for k, v in raw_qs.items() if v}

        try:
            asof_date, items = run_screener(params_dict)
            payload = {
                "ok": True,
                "asof": asof_date,
                "count": len(items),
                "data": items,
            }
            self.send_response(200)
        except Exception as e:
            payload = {
                "ok": False,
                "error": f"{type(e).__name__}: {str(e)}",
            }
            self.send_response(400)

        self.send_header("Content-type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(json.dumps(payload, ensure_ascii=False).encode("utf-8"))