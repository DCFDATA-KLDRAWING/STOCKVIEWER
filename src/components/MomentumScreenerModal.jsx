import React, { useState } from 'react';

export const MomentumScreenerModal = ({
  isOpen,
  onClose,
  onSelectStock // 傳入 (symbol, listCodes) 联动主圖 K 線與左右鍵導航
}) => {
  // 預設為台灣今天日期 (YYYY-MM-DD)
  const getTaipeiToday = () => {
    const now = new Date();
    const taipeiTime = new Date(now.getTime() + 8 * 60 * 60 * 1000);
    return taipeiTime.toISOString().split('T')[0];
  };

  const [selectedDate, setSelectedDate] = useState(getTaipeiToday);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [asofDate, setAsofDate] = useState('');
  const [results, setResults] = useState([]);

  if (!isOpen) return null;

  const handleRunScreener = async () => {
    if (!selectedDate) return;
    setLoading(true);
    setErrorMsg('');
    setResults([]);

    try {
      const res = await fetch(`/api/momentum?date=${encodeURIComponent(selectedDate)}`);
      const json = await res.json();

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
        className="bg-[#0f172a] border border-cyan-700/80 shadow-[0_0_40px_rgba(6,182,212,0.35)] rounded-2xl w-full max-w-3xl flex flex-col h-[88vh] sm:h-[82vh] overflow-hidden animate-in fade-in zoom-in duration-200"
        onClick={e => e.stopPropagation()}
      >
        {/* 頂部標題列 */}
        <div className="p-3.5 border-b border-slate-700/80 bg-slate-900 flex justify-between items-center shrink-0">
          <div>
            <h3 className="text-base sm:text-lg font-bold text-cyan-300 flex items-center gap-2">
              <span>⚡</span> 盤後動能九大條件選股器 (TWSE/TPEx)
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              5MA上揚 · 量比&gt;1.5 · 成交≥1000張 · 外資或投信兩日買超 · 乖離≤12% · 收紅且下影線&gt;上影線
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
        <div className="p-3 bg-slate-800/80 border-b border-slate-700 flex flex-wrap items-center gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-slate-300">📅 查詢基準日：</span>
            <input
              type="date"
              value={selectedDate}
              onChange={e => setSelectedDate(e.target.value)}
              className="bg-slate-950 border border-cyan-800 text-cyan-300 px-3 py-1.5 rounded-lg text-sm font-mono font-bold outline-none focus:border-cyan-400"
            />
          </div>

          <button
            onClick={handleRunScreener}
            disabled={loading}
            className="bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white px-5 py-1.5 rounded-lg text-sm font-bold shadow-[0_0_15px_rgba(6,182,212,0.4)] transition-all flex items-center gap-1.5 cursor-pointer"
          >
            {loading ? (
              <>
                <span className="animate-spin">⏳</span> 雲端運算篩選中...
              </>
            ) : (
              <>
                <span>🔍</span> 執行選股篩選
              </>
            )}
          </button>

          {asofDate && !loading && (
            <div className="ml-auto text-xs font-bold text-emerald-400 bg-emerald-950/50 border border-emerald-800/60 px-3 py-1 rounded-full">
              交易日：{asofDate} ｜ 符合 {results.length} 檔
            </div>
          )}
        </div>

        {/* 結果表格區 */}
        <div className="flex-1 overflow-auto bg-[#020617] p-2">
          {loading ? (
            <div className="flex flex-col items-center justify-center h-full gap-4 text-cyan-300">
              <span className="text-5xl animate-bounce">📡</span>
              <div className="font-bold text-base">正在向證交所與櫃買中心同步近 10 日行情與法人籌碼...</div>
              <div className="text-xs text-slate-400">（雲端多執行緒加速運算中，約需 2 ~ 4 秒）</div>
            </div>
          ) : errorMsg ? (
            <div className="flex flex-col items-center justify-center h-full gap-3 p-6 text-center">
              <span className="text-4xl">⚠️</span>
              <div className="text-rose-400 font-bold text-sm bg-rose-950/40 border border-rose-800/60 px-4 py-3 rounded-xl max-w-md">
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