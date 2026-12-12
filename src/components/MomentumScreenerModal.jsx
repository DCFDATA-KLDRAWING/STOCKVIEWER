import React, { useState, useEffect } from 'react';

const DEFAULT_FILTERS = {
  maDays: 5,
  volRatio: 1.5,
  minVol: 1000,
  maxBias: 12,
  minPrevValYi: 5, // 單位：億元 (5億 = 500,000 千元)
  instMode: 'either', // 'either' | 'both' | 'foreign' | 'trust' | 'none'
  requireRed: true,
  requireLowerShadow: true,
};

export const MomentumScreenerModal = ({
  isOpen,
  onClose,
  onSelectStock,
  finmindApiKey = '' // 🌟 接收前端使用者自己的 FinMind 金鑰
}) => {
  const getTaipeiToday = () => {
    const now = new Date();
    const taipeiTime = new Date(now.getTime() + 8 * 60 * 60 * 1000);
    return taipeiTime.toISOString().split('T')[0];
  };

  const [selectedDate, setSelectedDate] = useState(getTaipeiToday);
  const [showSettings, setShowSettings] = useState(true); // 預設展開條件微調面板
  const [filters, setFilters] = useState(() => {
    try {
      const saved = localStorage.getItem('MY_STOCK_MOMENTUM_FILTERS');
      return saved ? { ...DEFAULT_FILTERS, ...JSON.parse(saved) } : DEFAULT_FILTERS;
    } catch (e) {
      return DEFAULT_FILTERS;
    }
  });

  useEffect(() => {
    localStorage.setItem('MY_STOCK_MOMENTUM_FILTERS', JSON.stringify(filters));
  }, [filters]);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [asofDate, setAsofDate] = useState('');
  const [results, setResults] = useState([]);

  if (!isOpen) return null;

  const handleResetFilters = () => {
    setFilters(DEFAULT_FILTERS);
  };

  const handleRunScreener = async () => {
    if (!selectedDate) return;
    setLoading(true);
    setErrorMsg('');
    setResults([]);

    try {
      const query = new URLSearchParams({
        date: selectedDate,
        token: finmindApiKey || '', // 🌟 帶上使用者自己的 FinMind Token
        maDays: String(filters.maDays || 5),
        volRatio: String(filters.volRatio ?? 1.5),
        minVol: String(filters.minVol ?? 1000),
        maxBias: String(filters.maxBias ?? 12),
        minPrevVal: String((Number(filters.minPrevValYi) || 0) * 100000),
        instMode: filters.instMode || 'either',
        requireRed: String(filters.requireRed),
        requireLowerShadow: String(filters.requireLowerShadow),
      });

      const res = await fetch(`/api/momentum?${query.toString()}`);
      const rawText = await res.text();

      let json;
      try {
        json = JSON.parse(rawText);
      } catch (parseErr) {
        throw new Error(`後端伺服器發生異常 (${res.status})：${rawText.slice(0, 80)}`);
      }

      if (!res.ok || !json.ok) {
        throw new Error(json.error || `伺服器回應錯誤 (${res.status})`);
      }

      setAsofDate(json.asof);
      setResults(json.data || []);
    } catch (err) {
      console.error('動能選股執行失敗:', err);
      setErrorMsg(err.message || '資料擷取失敗，請確認盤後資料是否已公布');
    } finally {
      setLoading(false);
    }
  };

  const handleClickStock = (symbol) => {
    const allCodes = results.map(item => item.symbol);
    if (onSelectStock) {
      onSelectStock(symbol, allCodes);
    }
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[300] bg-black/80 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4 pointer-events-auto"
      onClick={onClose}
    >
      <div
        className="bg-[#0f172a] border border-cyan-700/80 shadow-[0_0_40px_rgba(6,182,212,0.35)] rounded-2xl w-full max-w-4xl flex flex-col h-[90vh] sm:h-[85vh] overflow-hidden animate-in fade-in zoom-in duration-200"
        onClick={e => e.stopPropagation()}
      >
        {/* 頂部標題列 */}
        <div className="p-3.5 border-b border-slate-700/80 bg-slate-900 flex justify-between items-center shrink-0">
          <div>
            <h3 className="text-base sm:text-lg font-bold text-cyan-300 flex items-center gap-2">
              <span>⚡</span> 盤後動能多條件選股器 (TWSE/TPEx)
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              即時串接證交所與櫃買中心官方盤後行情與三大法人數據，點擊股號直接開啟 K 線圖
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-white bg-slate-800 px-3 py-1.5 rounded-lg text-xs font-bold border border-slate-700"
          >
            ✕ 關閉
          </button>
        </div>

        {/* 日期與執行控制列 */}
        <div className="p-3 bg-slate-800/90 border-b border-slate-700 flex flex-wrap items-center gap-2.5 shrink-0">
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-bold text-slate-300">📅 基準日：</span>
            <input
              type="date"
              value={selectedDate}
              onChange={e => setSelectedDate(e.target.value)}
              className="bg-slate-950 border border-cyan-800 text-cyan-300 px-2.5 py-1.5 rounded-lg text-xs sm:text-sm font-mono font-bold outline-none focus:border-cyan-400"
            />
          </div>

          <button
            onClick={handleRunScreener}
            disabled={loading}
            className="bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white px-4 py-1.5 rounded-lg text-xs sm:text-sm font-bold shadow-[0_0_15px_rgba(6,182,212,0.4)] transition-all flex items-center gap-1.5 cursor-pointer"
          >
            {loading ? (
              <>
                <span className="animate-spin">⏳</span> 篩選運算中...
              </>
            ) : (
              <>
                <span>🔍</span> 執行選股篩選
              </>
            )}
          </button>

          <button
            onClick={() => setShowSettings(s => !s)}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors flex items-center gap-1 cursor-pointer ${
              showSettings
                ? 'bg-amber-900/50 border-amber-500/70 text-amber-200'
                : 'bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-700'
            }`}
          >
            <span>⚙️</span> {showSettings ? '收起條件設定' : '調整篩選條件'}
          </button>

          {asofDate && !loading && (
            <div className="ml-auto text-xs font-bold text-emerald-400 bg-emerald-950/50 border border-emerald-800/60 px-3 py-1 rounded-full">
              交易日：{asofDate} ｜ 符合 {results.length} 檔
            </div>
          )}
        </div>

        {/* ⚙️ 可調整條件參數面板 */}
        {showSettings && (
          <div className="p-3 bg-slate-900/95 border-b border-slate-700/80 flex flex-col gap-2.5 shrink-0 text-xs">
            <div className="flex justify-between items-center">
              <span className="text-amber-300 font-bold flex items-center gap-1.5">
                <span>🎛️</span> 自訂動能篩選參數（數值可自由微調）：
              </span>
              <button
                onClick={handleResetFilters}
                className="text-[11px] text-slate-400 hover:text-cyan-300 underline"
              >
                恢復預設九大條件
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
              <div className="bg-slate-950/80 border border-slate-700/80 p-2 rounded-lg">
                <label className="text-[10px] text-slate-400 block mb-1">均線上揚週期 (日)</label>
                <input
                  type="number"
                  min="2"
                  max="20"
                  value={filters.maDays ?? ''}
                  onChange={e => setFilters({ ...filters, maDays: e.target.value === '' ? '' : Number(e.target.value) })}
                  className="w-full bg-slate-900 border border-slate-600 rounded px-2 py-1 text-center text-cyan-300 font-mono font-bold outline-none focus:border-cyan-400"
                />
              </div>

              <div className="bg-slate-950/80 border border-slate-700/80 p-2 rounded-lg">
                <label className="text-[10px] text-slate-400 block mb-1">量比倍數 (&gt; 倍)</label>
                <input
                  type="number"
                  step="0.1"
                  min="0.1"
                  value={filters.volRatio ?? ''}
                  onChange={e => setFilters({ ...filters, volRatio: e.target.value === '' ? '' : Number(e.target.value) })}
                  className="w-full bg-slate-900 border border-slate-600 rounded px-2 py-1 text-center text-pink-400 font-mono font-bold outline-none focus:border-pink-400"
                />
              </div>

              <div className="bg-slate-950/80 border border-slate-700/80 p-2 rounded-lg">
                <label className="text-[10px] text-slate-400 block mb-1">最小成交量 (≥ 張)</label>
                <input
                  type="number"
                  step="100"
                  min="0"
                  value={filters.minVol ?? ''}
                  onChange={e => setFilters({ ...filters, minVol: e.target.value === '' ? '' : Number(e.target.value) })}
                  className="w-full bg-slate-900 border border-slate-600 rounded px-2 py-1 text-center text-amber-300 font-mono font-bold outline-none focus:border-amber-400"
                />
              </div>

              <div className="bg-slate-950/80 border border-slate-700/80 p-2 rounded-lg">
                <label className="text-[10px] text-slate-400 block mb-1">均線正乖離 (≤ %)</label>
                <input
                  type="number"
                  step="0.5"
                  min="1"
                  value={filters.maxBias ?? ''}
                  onChange={e => setFilters({ ...filters, maxBias: e.target.value === '' ? '' : Number(e.target.value) })}
                  className="w-full bg-slate-900 border border-slate-600 rounded px-2 py-1 text-center text-emerald-400 font-mono font-bold outline-none focus:border-emerald-400"
                />
              </div>

              <div className="bg-slate-950/80 border border-slate-700/80 p-2 rounded-lg">
                <label className="text-[10px] text-slate-400 block mb-1">前日成交額 (≥ 億)</label>
                <input
                  type="number"
                  step="1"
                  min="0"
                  value={filters.minPrevValYi ?? ''}
                  onChange={e => setFilters({ ...filters, minPrevValYi: e.target.value === '' ? '' : Number(e.target.value) })}
                  className="w-full bg-slate-900 border border-slate-600 rounded px-2 py-1 text-center text-slate-200 font-mono font-bold outline-none focus:border-cyan-400"
                />
              </div>

              <div className="bg-slate-950/80 border border-slate-700/80 p-2 rounded-lg">
                <label className="text-[10px] text-slate-400 block mb-1">兩日法人買超條件</label>
                <select
                  value={filters.instMode}
                  onChange={e => setFilters({ ...filters, instMode: e.target.value })}
                  className="w-full bg-slate-900 border border-slate-600 rounded px-1.5 py-1 text-purple-300 font-bold outline-none cursor-pointer"
                >
                  <option value="either">外資 或 投信買超</option>
                  <option value="both">外資 與 投信同買</option>
                  <option value="foreign">僅限 外資兩日買超</option>
                  <option value="trust">僅限 投信兩日買超</option>
                  <option value="none">不限制法人買賣</option>
                </select>
              </div>
            </div>

            {/* K棒形態勾選列 */}
            <div className="flex flex-wrap items-center gap-4 pt-1">
              <label className="flex items-center gap-1.5 cursor-pointer text-slate-300 font-bold">
                <input
                  type="checkbox"
                  checked={filters.requireRed}
                  onChange={e => setFilters({ ...filters, requireRed: e.target.checked })}
                  className="accent-rose-500 w-3.5 h-3.5 cursor-pointer"
                />
                <span>必須收紅 K（收盤價 &gt; 開盤價）</span>
              </label>

              <label className="flex items-center gap-1.5 cursor-pointer text-slate-300 font-bold">
                <input
                  type="checkbox"
                  checked={filters.requireLowerShadow}
                  onChange={e => setFilters({ ...filters, requireLowerShadow: e.target.checked })}
                  className="accent-cyan-500 w-3.5 h-3.5 cursor-pointer"
                />
                <span>下影線大於上影線（收盤-最低 &gt; 最高-收盤）</span>
              </label>
            </div>
          </div>
        )}

        {/* 結果表格區 */}
        <div className="flex-1 overflow-auto bg-[#020617] p-2">
          {loading ? (
            <div className="flex flex-col items-center justify-center h-full gap-4 text-cyan-300">
              <span className="text-5xl animate-bounce">📡</span>
              <div className="font-bold text-base">正在向證交所與櫃買中心同步行情與法人籌碼...</div>
              <div className="text-xs text-slate-400">（純 Python 零依賴高速引擎運算中，約需 2 ~ 3 秒）</div>
            </div>
          ) : errorMsg ? (
            <div className="flex flex-col items-center justify-center h-full gap-3 p-6 text-center">
              <span className="text-4xl">⚠️</span>
              <div className="text-rose-400 font-bold text-sm bg-rose-950/40 border border-rose-800/60 px-4 py-3 rounded-xl max-w-lg break-all">
                {errorMsg}
              </div>
              <p className="text-xs text-slate-500">提示：請確認查詢日期之盤後三大法人資料是否已公布（通常於交易日 16:30 後齊全）。</p>
            </div>
          ) : results.length > 0 ? (
            <table className="w-full text-left border-collapse text-xs sm:text-sm">
              <thead className="sticky top-0 bg-slate-800 text-slate-300 font-bold border-b border-slate-700 z-10">
                <tr>
                  <th className="p-2.5">代號 / 名稱 (點擊看K線)</th>
                  <th className="p-2.5 text-center">市場</th>
                  <th className="p-2.5 text-right">收盤價</th>
                  <th className="p-2.5 text-right">成交量(張)</th>
                  <th className="p-2.5 text-right">量比</th>
                  <th className="p-2.5 text-right">乖離%</th>
                  <th className="p-2.5 text-right">外資2日(張)</th>
                  <th className="p-2.5 text-right">投信2日(張)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 font-mono">
                {results.map((item) => (
                  <tr
                    key={`${item.market}-${item.symbol}`}
                    onClick={() => handleClickStock(item.symbol)}
                    className="hover:bg-cyan-950/40 cursor-pointer transition-colors group"
                  >
                    <td className="p-2.5 font-sans">
                      <div className="flex items-center gap-2">
                        <span className="bg-cyan-900/70 group-hover:bg-cyan-600 text-cyan-200 group-hover:text-white border border-cyan-700/60 px-2 py-0.5 rounded font-mono font-bold transition-colors">
                          {item.symbol}
                        </span>
                        <span className="font-bold text-slate-200 group-hover:text-cyan-300 transition-colors">
                          {item.name}
                        </span>
                      </div>
                    </td>
                    <td className="p-2.5 text-center font-sans">
                      <span className={`text-[11px] px-1.5 py-0.5 rounded ${item.market === '上市' ? 'bg-blue-950 text-blue-300' : 'bg-purple-950 text-purple-300'}`}>
                        {item.market}
                      </span>
                    </td>
                    <td className="p-2.5 text-right font-bold text-amber-300">
                      {item.close.toFixed(2)}
                    </td>
                    <td className="p-2.5 text-right text-slate-200 font-bold">
                      {item.volume.toLocaleString()}
                    </td>
                    <td className="p-2.5 text-right font-bold text-pink-400">
                      {item.volRatio.toFixed(2)}x
                    </td>
                    <td className="p-2.5 text-right text-emerald-400 font-bold">
                      {item.bias !== undefined ? `${item.bias.toFixed(1)}%` : '-'}
                    </td>
                    <td className={`p-2.5 text-right font-bold ${item.foreignNet > 0 ? 'text-rose-400' : item.foreignNet < 0 ? 'text-emerald-400' : 'text-slate-400'}`}>
                      {item.foreignNet > 0 ? `+${item.foreignNet.toLocaleString()}` : item.foreignNet.toLocaleString()}
                    </td>
                    <td className={`p-2.5 text-right font-bold ${item.trustNet > 0 ? 'text-rose-400' : item.trustNet < 0 ? 'text-emerald-400' : 'text-slate-400'}`}>
                      {item.trustNet > 0 ? `+${item.trustNet.toLocaleString()}` : item.trustNet.toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="flex flex-col items-center justify-center h-full gap-3 text-slate-500">
              <span className="text-4xl">📋</span>
              <span className="font-bold">請選擇日期並點擊「執行選股篩選」</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default MomentumScreenerModal;