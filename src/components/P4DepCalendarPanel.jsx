import React, { useMemo } from 'react';
import { computeP4DepCalendar } from '../utils/cycleSignals';

/**
 * P4 折舊日曆（月標記）退場雷達
 * 原則：100% 規則計算，零 AI API 呼叫；手機版可橫向捲動且右緣標籤不截斷
 */
export default function P4DepCalendarPanel({
  quarterlyData = [],
  monthlyRev = [],
  onSignalsComputed,
}) {
  const p4 = useMemo(
    () => computeP4DepCalendar({ quarterlyData, monthlyRev }),
    [quarterlyData, monthlyRev]
  );

  React.useEffect(() => {
    if (typeof onSignalsComputed === 'function') {
      onSignalsComputed(p4);
    }
  }, [p4, onSignalsComputed]);

  const lightStyles = {
    SAFE: 'bg-emerald-900/60 border-emerald-500 text-emerald-200',
    WATCH: 'bg-amber-900/60 border-amber-500 text-amber-200',
    DANGER: 'bg-rose-900/60 border-rose-500 text-rose-200',
    INSUFFICIENT: 'bg-slate-800 border-slate-600 text-slate-400',
  };

  const lightIcon = {
    SAFE: '🟢',
    WATCH: '🟡',
    DANGER: '🔴',
    INSUFFICIENT: '⚪',
  };

  const maxAbsRev = useMemo(() => {
    const vals = p4.monthlyTimeline.map((m) => Math.abs(m.revYoY || 0));
    return Math.max(...vals, 10);
  }, [p4.monthlyTimeline]);

  const maxRatio = useMemo(() => {
    const vals = p4.capexDepSeries.map((x) => x.capexDepRatio || 0);
    return Math.max(...vals, 2);
  }, [p4.capexDepSeries]);

  return (
    <div className="bg-slate-950/70 border border-slate-700/80 rounded-xl p-3 flex flex-col gap-3 text-slate-200">
      {/* 標題列 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-bold text-rose-300 flex items-center gap-1.5">
          <span>🗓️</span> P4 折舊日曆（月標記）
        </div>
        <span className="text-[10px] px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-400">
          折舊月值＝季值÷3 估算，非公司公布
        </span>
      </div>

      {p4.status === 'insufficient' ? (
        <div className="p-4 text-center text-xs text-slate-400 bg-slate-900/60 rounded-lg border border-slate-800">
          {p4.message}（目前折舊 {p4.counts.depQ} 季、CapEx {p4.counts.capexQ} 季、月營收 {p4.counts.months} 個月，不補值、不產生假燈號）
        </div>
      ) : (
        <>
          {/* 上：燈號大標籤 ＋ gap 數值 */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-slate-900/80 border border-slate-700/70 rounded-xl p-3">
            <div className="flex flex-col gap-1">
              <div className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs sm:text-sm font-bold border w-fit ${lightStyles[p4.light]}`}>
                <span>{lightIcon[p4.light]}</span>
                <span>{p4.lightLabel}</span>
              </div>
              {p4.downgradeHint && (
                <div className="text-[11px] text-rose-300 font-bold">
                  ※ 供需派標籤降級提示：建議檢視退場風險（僅提示，不自動改評級）
                </div>
              )}
              <div className="text-[11px] text-slate-400 font-mono leading-relaxed">
                營收增速(近3月均)：<span className="text-slate-200 font-bold">{p4.revGrowth3M}%</span>
                {' ｜ '}折舊增速(4季合計YoY)：<span className="text-slate-200 font-bold">{p4.depGrowth4Q ?? 'N/A'}%</span>
                {' ｜ '}最新單季折舊YoY：<span className="text-slate-200 font-bold">{p4.depGrowthSingleQ ?? 'N/A'}%</span>
              </div>
              <div className="text-[10px] text-slate-500 font-mono">
                基準月：{p4.latestMonth}｜最新季報：{p4.latestQuarter}（折舊估月值 {p4.latestDepMonthlyEst ?? '-'} 百萬）
              </div>
            </div>

            <div className="flex flex-col items-start sm:items-end shrink-0 bg-slate-950/70 px-3 py-2 rounded-lg border border-slate-800">
              <span className="text-[10px] text-slate-400">gap = 營收增速 − 折舊增速</span>
              <span
                className={`text-xl font-black font-mono ${
                  p4.gap === null
                    ? 'text-slate-500'
                    : p4.gap >= 0
                    ? 'text-emerald-400'
                    : p4.gap >= -10
                    ? 'text-amber-400'
                    : 'text-rose-400'
                }`}
              >
                {p4.gap === null ? 'N/A' : `${p4.gap > 0 ? '+' : ''}${p4.gap} pp`}
              </span>
            </div>
          </div>

          {/* 中：近 12 個月月標記時間軸（營收 YoY 柱 ＋ 折舊跳升期底色） */}
          <div className="bg-slate-900/80 border border-slate-700/70 rounded-xl p-3 flex flex-col gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-1">
              <span className="text-xs font-bold text-slate-200">1. 近 12 個月壓力時間軸（營收 YoY 柱）</span>
              <span className="text-[10px] text-slate-400">粉底＝折舊跳升期</span>
            </div>
            <div className="overflow-x-auto pb-1">
              <div className="flex items-end gap-1.5 min-w-[540px] h-32 pt-3 px-2 pr-4">
                {p4.monthlyTimeline.map((m) => {
                  const hPct = Math.max(6, (Math.abs(m.revYoY) / maxAbsRev) * 100);
                  const dotColor =
                    m.light === 'SAFE'
                      ? 'bg-emerald-400'
                      : m.light === 'DANGER'
                      ? 'bg-rose-400'
                      : 'bg-amber-400';
                  return (
                    <div
                      key={m.ym}
                      className={`flex-1 min-w-[38px] shrink-0 flex flex-col items-center gap-1 rounded px-0.5 py-1 ${
                        m.isJump ? 'bg-rose-950/40 border border-rose-900/50' : ''
                      }`}
                    >
                      <span className="text-[9px] font-mono text-slate-300">
                        {m.revYoY > 0 ? '+' : ''}
                        {m.revYoY.toFixed(0)}%
                      </span>
                      <div className="w-full h-14 flex items-end justify-center">
                        <div
                          className="w-full rounded-t"
                          style={{
                            height: `${hPct}%`,
                            backgroundColor: m.revYoY >= 0 ? '#38bdf8' : '#f43f5e',
                            opacity: 0.85,
                          }}
                        />
                      </div>
                      <span className={`w-2 h-2 rounded-full ${dotColor}`} title={`gap: ${m.gap ?? 'N/A'} pp`} />
                      <span className="text-[9px] font-mono text-slate-400 whitespace-nowrap">
                        {m.ym.replace(/^20/, '')}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 下：CapEx／折舊比季線（近 12 季） */}
          <div className="bg-slate-900/80 border border-slate-700/70 rounded-xl p-3 flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="text-xs font-bold text-slate-200">2. CapEx／折舊比（近 4 季合計比）</span>
              <span className="text-[11px] font-mono text-amber-300 font-bold">
                目前 {p4.latestCapexDepRatio ?? 'N/A'}
                {p4.capexDepStatus ? `｜${p4.capexDepStatus}` : ''}
              </span>
            </div>
            {p4.capexDepLowWarn && (
              <div className="text-[11px] text-rose-300 font-bold">
                ⚠️ 警示：CapEx／折舊比連 2 季下滑且跌破 1.0
              </div>
            )}
            <div className="overflow-x-auto pb-1">
              <div className="flex items-end gap-1.5 min-w-[460px] h-28 pt-3 px-2 pr-4 relative">
                {p4.capexDepSeries.map((q) => {
                  const hPct = Math.max(6, (q.capexDepRatio / maxRatio) * 100);
                  const barColor =
                    q.capexDepRatio > 1.5
                      ? '#a855f7'
                      : q.capexDepRatio >= 1.0
                      ? '#38bdf8'
                      : '#f43f5e';
                  return (
                    <div key={q.quarter} className="flex-1 min-w-[34px] shrink-0 flex flex-col items-center gap-1">
                      <span className="text-[9px] font-mono text-slate-300">
                        {q.capexDepRatio.toFixed(2)}
                      </span>
                      <div className="w-full h-16 flex items-end justify-center">
                        <div
                          className="w-full rounded-t"
                          style={{ height: `${hPct}%`, backgroundColor: barColor }}
                        />
                      </div>
                      <span className="text-[9px] font-mono text-slate-400 whitespace-nowrap">
                        {String(q.quarter).replace(/^20/, '')}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}