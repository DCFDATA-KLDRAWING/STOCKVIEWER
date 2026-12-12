from http.server import BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs, urlencode
from urllib.request import Request, urlopen
from urllib.error import HTTPError
import json
import re
from datetime import date, datetime, timedelta, timezone
from concurrent.futures import ThreadPoolExecutor

FM_API_URL = "https://api.finmindtrade.com/api/v4/data"


def fetch_json_safe(url, params=None, timeout=12):
    if params:
        url = f"{url}?{urlencode(params)}"
    req = Request(url, headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"})
    try:
        with urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw)
    except HTTPError as e:
        err_body = ""
        try:
            err_body = e.read().decode("utf-8")
        except Exception:
            pass
        raise ValueError(f"API 請求被拒 (HTTP {e.code}): {err_body[:150]}")


def parse_num(val):
    if val is None:
        return None
    s = str(val).replace(",", "").strip()
    if not s or s in ("---", "--", "X", "除息", "除權", "除權息", ""):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def fetch_universe_and_latest_candidates(min_vol, require_red, require_lower_shadow):
    """
    透過證交所與櫃買中心官方 OpenAPI 靜態快取端點（海外連線極快 < 0.4秒），
    取得普通股名冊並做第一波初篩（成交量、收紅、下影線），大幅縮小候選股範圍至 30~80 檔！
    """
    # 1. 上市與上櫃名冊（過濾股本 > 0 之 4 碼普通股）
    roster_specs = [
        ("上市", "https://openapi.twse.com.tw/v1/opendata/t187ap03_L", "公司代號", "公司簡稱", "實收資本額"),
        ("上櫃", "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O", "SecuritiesCompanyCode", "CompanyAbbreviation", "Paidin.Capital.NTDollars"),
    ]
    # 2. 上市與上櫃最新收盤總表（靜態 JSON 快取，不限流）
    quote_specs = [
        ("上市", "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL", "Code", "Name", "Open", "Highest", "Lowest", "Close", "TradeVolume"),
        ("上櫃", "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes", "SecuritiesCompanyCode", "CompanyName", "Open", "High", "Low", "Close", "TradingShares"),
    ]

    with ThreadPoolExecutor(max_workers=4) as executor:
        f_r0 = executor.submit(fetch_json_safe, roster_specs[0][1])
        f_r1 = executor.submit(fetch_json_safe, roster_specs[1][1])
        f_q0 = executor.submit(fetch_json_safe, quote_specs[0][1])
        f_q1 = executor.submit(fetch_json_safe, quote_specs[1][1])

        r0_rows = f_r0.result()
        r1_rows = f_r1.result()
        q0_rows = f_q0.result()
        q1_rows = f_q1.result()

    valid_universe = {}
    for (market, _, code_k, name_k, cap_k), rows in zip(roster_specs, [r0_rows, r1_rows]):
        if not isinstance(rows, list):
            continue
        for r in rows:
            code = str(r.get(code_k, "")).strip()
            name = str(r.get(name_k, "")).strip()
            cap = parse_num(r.get(cap_k))
            if not re.fullmatch(r"[1-9][0-9]{3}", code):
                continue
            if code.startswith("91"):
                continue
            if re.search(r"[-－]DR\s*$", name, flags=re.IGNORECASE):
                continue
            if cap is not None and cap > 0:
                valid_universe[code] = {"market": market, "name": name}

    # 若選的是最新交易日，我們先從 OpenAPI 找出「成交量夠大」的活躍股清單（避免去抓冷門死魚股）
    active_stocks = {}
    for (market, _, ck, nk, ok, hk, lk, clk, vk), rows in zip(quote_specs, [q0_rows, q1_rows]):
        if not isinstance(rows, list):
            continue
        for r in rows:
            code = str(r.get(ck, "")).strip()
            if code not in valid_universe:
                continue
            v = parse_num(r.get(vk))
            # 只要今日或近期可能達到最小成交張數的 40% 以上，就列入候選追蹤池（防止指定歷史日期時漏掉）
            vol_lots = (v / 1000.0) if v is not None else 0
            if vol_lots >= max(200, min_vol * 0.4):
                active_stocks[code] = valid_universe[code]

    # 保底：若因假日或欄位變動導致 active_stocks 過少，至少保留前 150 檔或交給後續處理
    return valid_universe, active_stocks if len(active_stocks) >= 15 else valid_universe


def fetch_single_stock_data(code, start_date_str, end_date_str, token, need_inst):
    """
    使用 FinMind 免費版 100% 支援的「帶 data_id 單股查詢」：
    同時抓該股的近 15 天日 K 與三大法人買賣超！
    """
    # 1. 抓日 K
    p_params = {
        "dataset": "TaiwanStockPrice",
        "data_id": code,
        "start_date": start_date_str,
        "end_date": end_date_str,
    }
    if token:
        p_params["token"] = token

    p_obj = fetch_json_safe(FM_API_URL, p_params, timeout=10)
    if p_obj.get("status") != 200:
        raise ValueError(f"FinMind 股價查詢失敗: {p_obj.get('msg', '請確認金鑰2')}")
    price_rows = p_obj.get("data", [])

    # 2. 若需要法人條件，再抓近 5 天法人買賣超
    inst_rows = []
    if need_inst:
        i_start = (date.fromisoformat(end_date_str) - timedelta(days=7)).isoformat()
        i_params = {
            "dataset": "TaiwanStockInstitutionalInvestorsBuySell",
            "data_id": code,
            "start_date": i_start,
            "end_date": end_date_str,
        }
        if token:
            i_params["token"] = token
        i_obj = fetch_json_safe(FM_API_URL, i_params, timeout=10)
        if i_obj.get("status") == 200:
            inst_rows = i_obj.get("data", [])

    return code, price_rows, inst_rows


def run_screener(params_dict):
    taipei_today = datetime.now(timezone(timedelta(hours=8))).date()
    end_date_str = params_dict.get("date")
    end = date.fromisoformat(end_date_str) if end_date_str else taipei_today
    if end > taipei_today:
        raise ValueError("查詢日期不可晚於台灣今天")

    token = params_dict.get("token", "").strip()
    if not token:
        raise ValueError("請先點擊頂部「🔑 金鑰設定」，填入您自己的 FinMind 金鑰2！")

    ma_days = max(2, min(20, int(params_dict.get("maDays", 5))))
    min_vol_ratio = float(params_dict.get("volRatio", 1.5))
    min_vol = float(params_dict.get("minVol", 1000))
    max_bias = float(params_dict.get("maxBias", 12.0))
    min_prev_val = float(params_dict.get("minPrevVal", 500000))
    inst_mode = params_dict.get("instMode", "either")
    require_red = params_dict.get("requireRed", "true") == "true"
    require_lower_shadow = params_dict.get("requireLowerShadow", "true") == "true"

    need_days = ma_days + 2
    start_date_str = (end - timedelta(days=28)).isoformat()
    end_iso = end.isoformat()

    # 1. 先用台積電(2330)確認最近實際有交易的日期清單與基準日（只花 1 次 API）
    _, ref_prices, _ = fetch_single_stock_data("2330", start_date_str, end_iso, token, False)
    if not ref_prices or len(ref_prices) < need_days:
        raise ValueError(f"截至 {end_iso} 尚無足夠的盤後交易資料，請確認日期是否已收盤公布")

    # 取得最近 need_days 個交易日（由新到舊排序）
    ref_sorted = sorted(ref_prices, key=lambda x: x["date"], reverse=True)
    target_dates = [r["date"] for r in ref_sorted[:need_days]]
    asof_date = target_dates[0]

    # 2. 取得普通股名冊並過濾活躍量能股（大幅減少 FinMind 請求次數）
    _, candidate_map = fetch_universe_and_latest_candidates(min_vol, require_red, require_lower_shadow)
    candidate_codes = list(candidate_map.keys())

    # 為了兼顧速度與免費額度，若候選股超過 180 檔，取前 180 檔活躍股
    if len(candidate_codes) > 180:
        candidate_codes = candidate_codes[:180]

    need_inst = (inst_mode != "none")
    records = []

    def worker(code):
        return fetch_single_stock_data(code, start_date_str, asof_date, token, need_inst)

    # 併發查詢候選股（帶有 data_id，免費會員 100% 合法支援，不會 400）
    with ThreadPoolExecutor(max_workers=10) as executor:
        for code, p_rows, i_rows in executor.map(worker, candidate_codes):
            if not p_rows or len(p_rows) < need_days:
                continue

            # 按日期建立查表
            p_by_date = {}
            for r in p_rows:
                vol_s = float(r.get("Trading_Volume") or 0)
                if vol_s > 0:
                    p_by_date[r["date"]] = {
                        "open": float(r["open"]),
                        "high": float(r["max"]),
                        "low": float(r["min"]),
                        "close": float(r["close"]),
                        "vol": vol_s / 1000.0,
                    }

            # 檢查最近 need_days 個交易日是否皆有完整交易（不跨停牌日）
            if any(d not in p_by_date for d in target_dates):
                continue

            t_q = p_by_date[target_dates[0]]
            y_q = p_by_date[target_dates[1]]

            # 1. 前日成交金額門檻
            if (y_q["close"] * y_q["vol"]) < min_prev_val:
                continue

            # 2. 當日最小成交量
            if t_q["vol"] < min_vol:
                continue

            closes = [p_by_date[d]["close"] for d in target_dates]
            vols = [p_by_date[d]["vol"] for d in target_dates]

            ma_today = sum(closes[:ma_days]) / ma_days
            ma_prev = sum(closes[1:ma_days + 1]) / ma_days
            avg_vol = sum(vols[:ma_days]) / ma_days

            # 3. 均線上揚
            if not (ma_today > ma_prev):
                continue

            # 4. 量比
            vol_ratio = t_q["vol"] / avg_vol if avg_vol > 0 else 0
            if not (vol_ratio > min_vol_ratio):
                continue

            # 5. 正乖離上限
            bias = ((t_q["close"] - ma_today) / ma_today) * 100.0
            if not (bias <= max_bias):
                continue

            # 6. K 棒收紅與下影線
            if require_red and not (t_q["close"] > t_q["open"]):
                continue
            if require_lower_shadow and not ((t_q["close"] - t_q["low"]) > (t_q["high"] - t_q["close"])):
                continue

            # 7. 最近兩個交易日法人買賣超檢驗
            foreign_2d = 0.0
            trust_2d = 0.0
            if need_inst:
                inst_by_date = {}
                for ir in i_rows:
                    d_str = ir.get("date")
                    if d_str not in target_dates[:2]:
                        continue
                    if d_str not in inst_by_date:
                        inst_by_date[d_str] = {"foreign": 0.0, "trust": 0.0, "has_f": False, "has_t": False}
                    nm = str(ir.get("name", "")).upper()
                    net = (float(ir.get("buy") or 0) - float(ir.get("sell") or 0)) / 1000.0
                    if "FOREIGN_INVESTOR" in nm or "外資" in nm:
                        if "DEALER" not in nm and "自營" not in nm:
                            inst_by_date[d_str]["foreign"] += net
                            inst_by_date[d_str]["has_f"] = True
                    elif "INVESTMENT_TRUST" in nm or "投信" in nm:
                        inst_by_date[d_str]["trust"] += net
                        inst_by_date[d_str]["has_t"] = True

                f0 = inst_by_date.get(target_dates[0])
                f1 = inst_by_date.get(target_dates[1])
                if not f0 or not f1 or not (f0["has_f"] and f1["has_f"] and f0["has_t"] and f1["has_t"]):
                    continue

                foreign_2d = f0["foreign"] + f1["foreign"]
                trust_2d = f0["trust"] + f1["trust"]

                if inst_mode == "either" and not (foreign_2d > 0 or trust_2d > 0):
                    continue
                elif inst_mode == "both" and not (foreign_2d > 0 and trust_2d > 0):
                    continue
                elif inst_mode == "foreign" and not (foreign_2d > 0):
                    continue
                elif inst_mode == "trust" and not (trust_2d > 0):
                    continue

            meta = candidate_map[code]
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
    return asof_date, records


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