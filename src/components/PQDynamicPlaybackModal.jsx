import React, { useState, useEffect, useRef } from 'react';

/**
 * ==============================================================================
 * 5分K盤中供需動態軌跡播放器 (PQ Intra-day Dynamic Playback Modal - 5M Bar Edition)
 * ==============================================================================
 * 
 * 數學與推演原理：
 * 1. 抓取當日 5 分 K 棒（09:00 開盤至 13:30 收盤，全天共 54 根，細膩度極佳）。
 * 2. 基準錨定：
 *    - 昨收價 (PrevClose)：由日K前一天收盤價決定。
 *    - 昨全日總量 (PrevTotalVolume)：由日K前一天總成交量決定。
 * 3. 盤中各 5 分鐘切片推演：
 *    - P (價位漲跌幅 %) = ((當前5分K收盤價 - 昨收價) / 昨收價) * 100
 *    - Q (量能倍率增減) = ((累計至當前的盤中總成交量 / 昨全日總量) - 1) * 10
 * 4. 播放控制器：
 *    - 支援 播放 / 暫停 / 重播 / 54 根逐步滑桿。
 *    - ECharts 同步展示：平移供給線、平移需求線、當下交點與歷史行進軌跡線。
 */

export const PQDynamicPlaybackModal = ({
  isOpen,
  onClose,
  stockName,
  stockCode,
  targetDate,
  userApiKey,
  dailyData = []
}) => {
  const chartRef = useRef(null);
  const [intraData, setIntraData] = useState([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [currentStep, setCurrentStep] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playSpeed, setPlaySpeed] = useState(400);

  // 🌟 1. 判斷所選日期是否為「今天」(當日)
  const isToday = React.useMemo(() => {
    if (!targetDate) return true; // 未選日期時預設當日
    const todayStr = new Date().toISOString().split('T')[0];
    return targetDate === todayStr;
  }, [targetDate]);

  // 🌟 2. 計算歷史日的靜態 P 與 Q（原本的計算邏輯）
  const staticPQ = React.useMemo(() => {
    if (isToday || !targetDate || !dailyData || dailyData.length < 2) {
      return null;
    }
    const idx = dailyData.findIndex(d => d.date === targetDate);
    if (idx <= 0) return { p: 0, q: 0 };
    const cur = dailyData[idx];
    const prev = dailyData[idx - 1];
    const p = prev.close > 0 ? ((cur.close - prev.close) / prev.close) * 100 : 0;
    const q = prev.volume > 0 ? ((cur.volume / prev.volume) - 1) * 10 : 0;
    return {
      p: Number(p.toFixed(2)),
      q: Number(q.toFixed(2)),
      close: cur.close,
      volume: cur.volume
    };
  }, [isToday, targetDate, dailyData]);

  // 3. 找出昨收價與昨全日總成交量作為當日 5分K 錨定基準
  const baseline = React.useMemo(() => {
    if (!dailyData || dailyData.length < 2) {
      return { prevClose: 0, prevVolume: 0 };
    }
    const prevDay = dailyData[dailyData.length - 2];
    return {
      prevClose: Number(prevDay.close) || 1,
      prevVolume: Number(prevDay.volume) || 1
    };
  }, [dailyData]);

  // 4. 只有在「今天」時才抓取 5 分 K；歷史日則直接跳過不打 API
  useEffect(() => {
    if (!isOpen || !stockCode) return;

    if (!isToday) {
      // 歷史日：不抓分 K，直接使用靜態日 K 數據
      setIntraData([]);
      setLoading(false);
      setErrorMsg('');
      setIsPlaying(false);
      return;
    }

    let isMounted = true;
    setLoading(true);
    setErrorMsg('');
    setIsPlaying(false);
    setCurrentStep(0);

    const fetchToday5MinBars = async () => {
      try {
        const cleanCode = String(stockCode).trim().split(/\s+/)[0];
        const url = `https://api.fugle.tw/marketdata/v1.0/stock/intraday/candles/${cleanCode}?timeframe=5`;
        const res = await fetch(url, { 
          headers: { 'X-API-KEY': String(userApiKey || '').trim() } 
        });

        if (!res.ok) {
          throw new Error(`無法取得今日盤中 5分K 資料 (HTTP ${res.status})`);
        }

        const json = await res.json();
        const rawBars = json.data || [];

        if (rawBars.length === 0) {
          throw new Error('今日尚未產生盤中 5 分 K 資料（可能尚未開盤或今日非交易日）。');
        }

        const dayCandles = [...rawBars].sort((a, b) => a.date.localeCompare(b.date));

        // 🌟 判斷富果盤中分 K 傳回的量能單位是否為「股」（大盤或一般個股分K常為股數）
        // 若單根量普遍大於前日總量，或為加權指數，則需除以 1000 轉為張
        let cumulativeVol = 0;
        const prevVolLots = baseline.prevVolume > 0 ? baseline.prevVolume : 1;

        // 檢驗第一根樣本書量級
        const sampleVol = Number(dayCandles[0]?.volume) || 0;
        const isVolumeInShares = sampleVol > prevVolLots * 0.5 && sampleVol > 10000;

        const processed = dayCandles.map((bar) => {
          let rawBarVol = Number(bar.volume) || 0;
          // 若為股數則轉為張數，以對齊 dailyData 的昨總量(張)
          const barLots = isVolumeInShares ? Math.round(rawBarVol / 1000) : rawBarVol;
          cumulativeVol += barLots;

          const timeStr = bar.date.includes('T')
            ? bar.date.split('T')[1].substring(0, 5)
            : bar.date.substring(11, 16);

          // P值 (漲跌幅%)：(當前5分K收盤價 - 基準昨收價) / 基準昨收價 * 100
          const p = baseline.prevClose > 0
            ? ((bar.close - baseline.prevClose) / baseline.prevClose) * 100
            : 0;

          // 🌟 Q值 (量強度)：(今日 5分K 累計總量 / 前一日總量 - 1) * 10
          const qRatio = (cumulativeVol / prevVolLots) - 1;
          const q = qRatio * 10;

          return {
            time: timeStr,
            close: bar.close,
            barVolume: barLots,
            cumulativeVol,
            p: Number(p.toFixed(2)),
            q: Number(q.toFixed(2))
          };
        });

        if (isMounted) {
          setIntraData(processed);
          setCurrentStep(processed.length - 1);
        }
      } catch (err) {
        console.error('抓取今日分K失敗:', err);
        if (isMounted) {
          setErrorMsg(err.message || '抓取今日 5 分 K 失敗');
          setIntraData([]);
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    fetchToday5MinBars();
    return () => { isMounted = false; };
  }, [isOpen, stockCode, isToday, baseline, userApiKey]);

  // 5. 自動播放定時器 (僅當日有效)
  useEffect(() => {
    let timer = null;
    if (isPlaying && intraData.length > 0 && isToday) {
      timer = setInterval(() => {
        setCurrentStep((prev) => {
          if (prev >= intraData.length - 1) {
            setIsPlaying(false);
            return prev;
          }
          return prev + 1;
        });
      }, playSpeed);
    }
    return () => { if (timer) clearInterval(timer); };
  }, [isPlaying, intraData, playSpeed, isToday]);

  // 6. ECharts 渲染（雙模支援：歷史靜態點 vs 當日動態軌跡）
  useEffect(() => {
    if (!isOpen || !window.echarts || !chartRef.current) return;

    const chartInstance = window.echarts.getInstanceByDom(chartRef.current) || window.echarts.init(chartRef.current, 'dark');

    // ── 模式 A：歷史某一天（靜態圖，原汁原味） ──
    if (!isToday) {
      const qVal = staticPQ ? staticPQ.q : 0;
      const pVal = staticPQ ? staticPQ.p : 0;
      const cleanQ = Math.max(-10, Math.min(10, qVal));
      const cleanP = Math.max(-10, Math.min(10, pVal));

      chartInstance.setOption({
        backgroundColor: 'transparent',
        grid: { left: '8%', right: '12%', top: '15%', bottom: '14%', containLabel: true },
        xAxis: {
          type: 'value', min: -10, max: 10,
          axisLine: { onZero: true, lineStyle: { color: '#94a3b8', width: 2 } },
          splitLine: { show: true, lineStyle: { color: 'rgba(255,255,255,0.08)', type: 'dashed' } },
          axisLabel: { color: '#cbd5e1' },
          name: 'Q (量增減)'
        },
        yAxis: {
          type: 'value', min: -10, max: 10,
          axisLine: { onZero: true, lineStyle: { color: '#94a3b8', width: 2 } },
          splitLine: { show: true, lineStyle: { color: 'rgba(255,255,255,0.08)', type: 'dashed' } },
          axisLabel: { color: '#cbd5e1', formatter: '{value}%' },
          name: 'P (漲跌幅%)'
        },
        series: [
          { name: '基準供給線', type: 'line', data: [[-10, 10], [10, -10]], lineStyle: { color: '#ef4444', width: 2.5 }, symbol: 'none' },
          { name: '基準需求線', type: 'line', data: [[-10, -10], [10, 10]], lineStyle: { color: '#22c55e', width: 2.5 }, symbol: 'none' },
          { name: '平移供給', type: 'line', data: [[-10 + cleanQ, 10 + cleanP], [10 + cleanQ, -10 + cleanP]], lineStyle: { color: '#f472b6', type: 'dashed', width: 2 }, symbol: 'none' },
          { name: '平移需求', type: 'line', data: [[-10 + cleanQ, -10 + cleanP], [10 + cleanQ, 10 + cleanP]], lineStyle: { color: '#86efac', type: 'dashed', width: 2 }, symbol: 'none' },
          {
            name: '交點',
            type: 'scatter',
            data: [[cleanQ, cleanP]],
            symbolSize: 16,
            itemStyle: { color: '#fbbf24', shadowBlur: 15, shadowColor: 'rgba(251, 191, 36, 0.8)' },
            label: {
              show: true,
              formatter: () => `P: ${pVal > 0 ? '+' : ''}${pVal}%\nQ: ${qVal > 0 ? '+' : ''}${qVal}`,
              position: 'top',
              color: '#ffffff',
              fontWeight: 'bold',
              backgroundColor: 'rgba(15, 23, 42, 0.85)',
              borderColor: '#fbbf24',
              borderWidth: 1,
              padding: [4, 6],
              borderRadius: 4
            }
          },
          {
            type: 'scatter', symbolSize: 0, silent: true,
            label: { show: true, color: '#64748b', fontSize: 18, fontWeight: 'bold', opacity: 0.25 },
            data: [
              { value: [-5, 7.5], label: { formatter: '2' } },
              { value: [5, 7.5], label: { formatter: '3' } },
              { value: [5, 2.5], label: { formatter: '4' } },
              { value: [-5, 2.5], label: { formatter: '1' } },
              { value: [-5, -2.5], label: { formatter: '8' } },
              { value: [5, -2.5], label: { formatter: '5' } },
              { value: [5, -7.5], label: { formatter: '6' } },
              { value: [-5, -7.5], label: { formatter: '7' } }
            ]
          }
        ]
      });
      return;
    }

    // ── 模式 B：今天當日（動態 5 分 K 軌跡播放） ──
    if (intraData.length === 0) return;
    const cur = intraData[currentStep] || intraData[0];
    const cleanQ = Math.max(-10, Math.min(10, cur.q));
    const cleanP = Math.max(-10, Math.min(10, cur.p));

    const historyTrajectory = intraData.slice(0, currentStep + 1).map(d => [
      Math.max(-10, Math.min(10, d.q)),
      Math.max(-10, Math.min(10, d.p))
    ]);

    chartInstance.setOption({
      backgroundColor: 'transparent',
      animationDurationUpdate: 250,
      grid: { left: '8%', right: '12%', top: '15%', bottom: '14%', containLabel: true },
      xAxis: {
        type: 'value', min: -10, max: 10,
        axisLine: { onZero: true, lineStyle: { color: '#94a3b8', width: 2 } },
        splitLine: { show: true, lineStyle: { color: 'rgba(255,255,255,0.08)', type: 'dashed' } },
        axisLabel: { color: '#cbd5e1' },
        name: 'Q (量累計增減)'
      },
      yAxis: {
        type: 'value', min: -10, max: 10,
        axisLine: { onZero: true, lineStyle: { color: '#94a3b8', width: 2 } },
        splitLine: { show: true, lineStyle: { color: 'rgba(255,255,255,0.08)', type: 'dashed' } },
        axisLabel: { color: '#cbd5e1', formatter: '{value}%' },
        name: 'P (當日漲跌幅%)'
      },
      series: [
        { name: '基準供給線', type: 'line', data: [[-10, 10], [10, -10]], lineStyle: { color: '#ef4444', width: 2, opacity: 0.35 }, symbol: 'none' },
        { name: '基準需求線', type: 'line', data: [[-10, -10], [10, 10]], lineStyle: { color: '#22c55e', width: 2, opacity: 0.35 }, symbol: 'none' },
        { name: '動態平移供給', type: 'line', data: [[-10 + cleanQ, 10 + cleanP], [10 + cleanQ, -10 + cleanP]], lineStyle: { color: '#f472b6', type: 'dashed', width: 2.2 }, symbol: 'none' },
        { name: '動態平移需求', type: 'line', data: [[-10 + cleanQ, -10 + cleanP], [10 + cleanQ, 10 + cleanP]], lineStyle: { color: '#86efac', type: 'dashed', width: 2.2 }, symbol: 'none' },
        { name: '盤中行進軌跡', type: 'line', data: historyTrajectory, lineStyle: { color: '#38bdf8', width: 2.5, type: 'solid' }, symbol: 'circle', symbolSize: 6, itemStyle: { color: '#38bdf8' } },
        {
          name: '當前焦點',
          type: 'scatter',
          data: [[cleanQ, cleanP]],
          symbolSize: 18,
          itemStyle: { color: '#fbbf24', shadowBlur: 15, shadowColor: 'rgba(251, 191, 36, 0.8)' },
          label: {
            show: true,
            formatter: () => `⏱️ ${cur.time}\nP: ${cur.p > 0 ? '+' : ''}${cur.p}%\nQ: ${cur.q > 0 ? '+' : ''}${cur.q}\n量: ${cur.cumulativeVol}張`,
            position: 'top',
            color: '#ffffff',
            fontWeight: 'bold',
            fontSize: 11,
            backgroundColor: 'rgba(15, 23, 42, 0.88)',
            borderColor: '#fbbf24',
            borderWidth: 1,
            padding: [4, 8],
            borderRadius: 6
          }
        },
        {
          type: 'scatter', symbolSize: 0, silent: true,
          label: { show: true, color: '#64748b', fontSize: 18, fontWeight: 'bold', opacity: 0.25 },
          data: [
            { value: [-5, 7.5], label: { formatter: '2' } },
            { value: [5, 7.5], label: { formatter: '3' } },
            { value: [5, 2.5], label: { formatter: '4' } },
            { value: [-5, 2.5], label: { formatter: '1' } },
            { value: [-5, -2.5], label: { formatter: '8' } },
            { value: [5, -2.5], label: { formatter: '5' } },
            { value: [5, -7.5], label: { formatter: '6' } },
            { value: [-5, -7.5], label: { formatter: '7' } }
          ]
        }
      ]
    });

    const handleResize = () => chartInstance.resize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [isOpen, isToday, staticPQ, intraData, currentStep]);

  if (!isOpen) return null;

  const curData = isToday
    ? (intraData[currentStep] || { time: '09:00', p: 0, q: 0, close: 0, cumulativeVol: 0, barVolume: 0 })
    : { time: '全日', p: staticPQ?.p || 0, q: staticPQ?.q || 0, close: staticPQ?.close || 0, cumulativeVol: staticPQ?.volume || 0, barVolume: 0 };

  return (
    <div 
      className="fixed inset-0 z-[300] bg-black/80 backdrop-blur-md flex items-center justify-center p-3 pointer-events-auto"
      onClick={onClose}
    >
      <div 
        className="bg-[#0f172a] border border-cyan-800 shadow-[0_0_40px_rgba(8,145,178,0.35)] rounded-2xl p-4 w-full max-w-lg flex flex-col gap-3 relative animate-in fade-in zoom-in duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 頂部標題 */}
        <div className="flex justify-between items-center border-b border-slate-700/80 pb-2.5">
          <div className="flex items-center gap-2">
            <span className="text-xl">{isToday ? '⏱️' : '📊'}</span>
            <div>
              <h3 className="text-base font-bold text-cyan-300 flex items-center gap-2">
                <span>{stockName}</span>
                <span className={`text-xs px-2 py-0.5 rounded-full font-mono border ${
                  isToday 
                    ? 'bg-emerald-900/60 border-emerald-500/60 text-emerald-200' 
                    : 'bg-purple-900/60 border-purple-500/60 text-purple-200'
                }`}>
                  {isToday ? '今日盤中5分K動態回放' : `歷史日靜態結算 (${targetDate || '指定日'})`}
                </span>
              </h3>
              <p className="text-[11px] text-slate-400 mt-0.5">
                {isToday 
                  ? `基準昨收: ${baseline.prevClose} / 昨量: ${baseline.prevVolume} 張` 
                  : `日期: ${targetDate || '歷史日'} (點當日日期可開啟 5分K 播放)`}
              </p>
            </div>
          </div>
          <button 
            onClick={onClose} 
            className="text-slate-400 hover:text-white bg-slate-800 px-2.5 py-1 rounded-lg text-sm font-bold"
          >
            ✕
          </button>
        </div>

        {/* 即時數值儀表盤 */}
        <div className="grid grid-cols-4 gap-2 bg-slate-900/90 border border-slate-800 p-2.5 rounded-xl font-mono text-center">
          <div>
            <div className="text-[10px] text-slate-400">時段 / 狀態</div>
            <div className="text-sm font-black text-amber-300">{curData.time}</div>
          </div>
          <div>
            <div className="text-[10px] text-slate-400">當日收盤價</div>
            <div className="text-sm font-black text-white">{curData.close || '-'}</div>
          </div>
          <div>
            <div className="text-[10px] text-slate-400">P值 (漲跌幅)</div>
            <div className={`text-sm font-black ${curData.p >= 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
              {curData.p > 0 ? '+' : ''}{curData.p}%
            </div>
          </div>
          <div>
            <div className="text-[10px] text-slate-400">Q值 (量強度)</div>
            <div className={`text-sm font-black ${curData.q >= 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
              {curData.q > 0 ? '+' : ''}{curData.q}
            </div>
          </div>
        </div>

        {/* ECharts 畫布 */}
        <div 
          ref={chartRef} 
          className="h-64 sm:h-72 w-full bg-slate-950/60 rounded-xl border border-slate-800/80 relative"
        >
          {loading && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950/70 z-10">
              <span className="text-2xl animate-spin">⏳</span>
              <span className="text-xs text-cyan-300 font-bold">正在抓取今日 5 分 K 資料...</span>
            </div>
          )}

          {!loading && errorMsg && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950/90 z-10 p-4 text-center">
              <span className="text-3xl">⚠️</span>
              <span className="text-xs text-rose-400 font-bold">{errorMsg}</span>
            </div>
          )}
        </div>

        {/* 播放控制列 (🌟 僅在「今天」時展示，歷史日不出現控制器，乾淨俐落) */}
        {isToday && intraData.length > 0 && (
          <div className="bg-slate-900/90 border border-slate-700/80 p-3 rounded-xl flex flex-col gap-2.5">
            <div className="flex items-center gap-2">
              <span className="text-[10px] text-slate-400 font-bold font-mono w-10">09:05</span>
              <input 
                type="range"
                min="0"
                max={Math.max(0, intraData.length - 1)}
                value={currentStep}
                onChange={(e) => {
                  setIsPlaying(false);
                  setCurrentStep(Number(e.target.value));
                }}
                className="w-full accent-cyan-500 cursor-pointer h-1.5"
              />
              <span className="text-[10px] text-slate-400 font-bold font-mono w-10 text-right">
                {intraData[intraData.length - 1]?.time || '13:30'}
              </span>
            </div>

            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    if (currentStep >= intraData.length - 1) setCurrentStep(0);
                    setIsPlaying(!isPlaying);
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1 ${
                    isPlaying 
                      ? 'bg-rose-600 hover:bg-rose-500 text-white shadow-[0_0_10px_rgba(244,63,94,0.4)]'
                      : 'bg-cyan-600 hover:bg-cyan-500 text-white shadow-[0_0_10px_rgba(6,182,212,0.4)]'
                  }`}
                >
                  <span>{isPlaying ? '⏸ 暫停' : '▶ 播放動態'}</span>
                </button>

                <button
                  onClick={() => {
                    setIsPlaying(false);
                    setCurrentStep(0);
                  }}
                  className="bg-slate-800 hover:bg-slate-700 text-slate-300 px-2.5 py-1.5 rounded-lg text-xs font-bold transition"
                >
                  ⏮ 09:05
                </button>

                <button
                  onClick={() => {
                    setIsPlaying(false);
                    setCurrentStep(p => Math.min(intraData.length - 1, p + 1));
                  }}
                  className="bg-slate-800 hover:bg-slate-700 text-slate-300 px-2.5 py-1.5 rounded-lg text-xs font-bold transition"
                  title="單步前進 5 分鐘"
                >
                  ⏭ 下一刻
                </button>
              </div>

              <div className="flex items-center gap-1 text-[11px]">
                <span className="text-slate-400 font-bold mr-0.5">速:</span>
                {[
                  { label: '1x', ms: 500 },
                  { label: '2x', ms: 250 },
                  { label: '4x', ms: 120 }
                ].map(s => (
                  <button
                    key={s.label}
                    onClick={() => setPlaySpeed(s.ms)}
                    className={`px-2 py-0.5 rounded font-mono font-bold transition ${
                      playSpeed === s.ms 
                        ? 'bg-amber-600 text-white shadow'
                        : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

      </div>
    </div>
  );
};

export default PQDynamicPlaybackModal;