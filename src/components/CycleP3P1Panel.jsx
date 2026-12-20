import React, { useMemo } from 'react';
import { computeP3Signals, computeP1Momentum } from '../utils/cycleSignals';

/**
 * 策略股寶寶：循環課整合第一批（P3 合約負債與存貨結構 ＋ P1 動能拆解標籤）
 * - 手機版支援橫向捲動，標籤不溢出
 * - 無新增 AI 呼叫，所有燈號與標籤皆附觸發數值與季別供核對
 */
const BarSeriesChart = ({ title, subtitle, data = [], valueKey, unit = '', color = '#38bdf8', highlightLast = false }) => {
  const validVals = data.map((d) => d[valueKey]).filter((v) => v !== null && Number.isFinite(v));
  const maxVal = validVals.length ? Math.max(...validVals, 0) : 1;

  return (
    <div className="bg-slate-900/80 border border-slate-700/70 rounded-xl p-3 flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <span className="text-xs font-bold text-slate-200">{title}</span>
        {subtitle && <span className="text-[10px] text-slate-400">{subtitle}</span>}
      </div>
      <div className="overflow-x-auto pb-1">
        <div className="flex items-end gap-1.5 min-w-[420px] h-28 pt-3 px-1">
          {data.map((d, i) => {
            const v = d[valueKey];
            const isLast = i === data.length - 1;
            const hPct = v !== null && maxVal > 0 ? Math.max(4, (v / maxVal) * 100) : 0;
            return (
              <div key={d.quarter} className="flex-1 flex flex-col items-center gap-1 min-w-[28px]">
                <span className="text-[9px] text-slate-400 font-mono truncate max-w-full">
                  {v === null ? '-' : v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v}
                  {v !== null && unit}
            {/* 2. 存貨結構：FinMind 無細項，誠實標示不顯示假 0 */}
            <div className="bg-slate-900/80 border border-slate-700/70 rounded-xl p-3 flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <span className="text-xs font-bold text-slate-200">2. 存貨結構（原料／在製／製成品）</span>
                <span className="text-[10px] px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-400">
                  FinMind 無此細項
                </span>
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                FinMind 資產負債表僅提供「存貨總額（Inventories）」，不含原料／在製品／製成品細項（位於財報附註），故本版不顯示該訊號與假 0。
              </p>
            </div>
                <span className={`text-[9px] font-mono ${isLast ? 'text-amber-300 font-bold' : 'text-slate-500'}`}>
                  {String(d.quarter).replace(/^20/, '')}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export default function CycleP3P1Panel({
  quarterlyData = [], // 至少 12 季：合約負債、原料/在製/製成品、單季營收
  monthlyRev = [],    // 至少 6 月：[{ ym, yoy }]
  quarterlyGM = [],   // 至少 8 季：[{ quarter, grossMargin, highEndShare? }]
  onSignalsComputed,  // 可選 callback：回傳整合後的 signals[] 給供需派標籤／維度 B 使用
}) {
  const p3 = useMemo(() => computeP3Signals(quarterlyData), [quarterlyData]);
  const p1 = useMemo(() => computeP1Momentum({ monthlyRev, quarterlyGM }), [monthlyRev, quarterlyGM]);

  const allSignals = useMemo(() => [...p3.signals, ...p1.signals], [p3.signals, p1.signals]);

  React.useEffect(() => {
    if (typeof onSignalsComputed === 'function') {
      onSignalsComputed({
        p3,
        p1,
        catalystBActive: p3.catalystBActive,
        signals: allSignals, // 預留介面供第二批 P4 / P2 直接沿用
      });
    }
  }, [p3, p1, allSignals, onSignalsComputed]);

  const quadBadgeStyle =
    p1.quadrant === 'DUAL'
      ? 'bg-emerald-900/60 border-emerald-500 text-emerald-200'
      : p1.quadrant === 'VOLUME_ONLY'
      ? 'bg-sky-900/60 border-sky-500 text-sky-200'
      : p1.quadrant === 'UPGRADE_ONLY'
      ? 'bg-amber-900/60 border-amber-500 text-amber-200'
      : 'bg-slate-800 border-slate-600 text-slate-400';

  return (
    <div className="flex flex-col gap-3 text-slate-200">
      {/* ───────── P1 動能拆解標籤（量 × 升級） ───────── */}
      <div className="bg-slate-950/70 border border-slate-700/80 rounded-xl p-3 flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-bold text-cyan-300 flex items-center gap-1.5">
            <span>⚡</span> P1 雙動能拆解（量 × 升級）
          </div>
          <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold border break-words ${quadBadgeStyle}`}>
            {p1.quadrantLabel}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
          {/* 銷量動能 */}
          <div className="bg-slate-900/80 border border-slate-700/60 rounded-lg p-2.5 flex flex-col gap-1">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-300">銷量動能（月營收 YoY）</span>
              <span className={p1.volume.active ? 'text-emerald-400 font-bold' : 'text-slate-500 font-bold'}>
                {p1.volume.status === 'insufficient' ? '資料不足' : p1.volume.active ? '● 亮燈' : '○ 未亮'}
              </span>
            </div>
            {p1.volume.status === 'ok' ? (
              <div className="text-[11px] text-slate-400 font-mono leading-relaxed">
                <div>最新 ({p1.volume.latestYM}) YoY：{p1.volume.latestYoY}%</div>
                <div>
                  近 3 月均 <span className="text-slate-200 font-bold">{p1.volume.recent3Avg}%</span> vs 前 3 月均{' '}
                  <span className="text-slate-200 font-bold">{p1.volume.prev3Avg}%</span>
                </div>
              </div>
            ) : (
              <div className="text-[11px] text-slate-500">需至少近 6 個月營收 YoY</div>
            )}
          </div>

          {/* 升級動能 */}
          <div className="bg-slate-900/80 border border-slate-700/60 rounded-lg p-2.5 flex flex-col gap-1">
            <div className="flex items-center justify-between gap-1">
              <span className="font-bold text-slate-300">升級動能（毛利率代理）</span>
              <span className={p1.upgrade.active ? 'text-emerald-400 font-bold' : 'text-slate-500 font-bold'}>
                {p1.upgrade.status === 'insufficient' ? '資料不足' : p1.upgrade.active ? '● 亮燈' : '○ 未亮'}
              </span>
            </div>
            {p1.upgrade.status === 'ok' ? (
              <div className="text-[11px] text-slate-400 font-mono leading-relaxed">
                <div>
                  近 4 季均 <span className="text-slate-200 font-bold">{p1.upgrade.recent4GM}%</span> vs 前 4 季均{' '}
                  <span className="text-slate-200 font-bold">{p1.upgrade.prev4GM}%</span>
                </div>
                <div className="text-amber-300/90 text-[10px] font-sans mt-0.5">
                  ※ {p1.upgrade.proxyNote}（非 AI 判斷）
                </div>
              </div>
            ) : (
              <div className="text-[11px] text-slate-500">需至少近 8 季毛利率資料</div>
            )}
          </div>
        </div>
      </div>

      {/* ───────── P3 合約負債與存貨結構（近 12 季） ───────── */}
      <div className="bg-slate-950/70 border border-slate-700/80 rounded-xl p-3 flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-bold text-amber-300 flex items-center gap-1.5">
            <span>📦</span> P3 合約負債與存貨結構（近 12 季）
          </div>
          {p3.catalystBActive && (
            <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-900/60 border border-rose-500 text-rose-200">
              維度 B 催化劑亮起
            </span>
          )}
        </div>

        {p3.status === 'insufficient' ? (
          <div className="p-4 text-center text-xs text-slate-400 bg-slate-900/60 rounded-lg border border-slate-800">
            {p3.message}（目前 {p3.quarterCount} 季，依規格不補值、不產生假標籤）
          </div>
        ) : (
          <>
            {/* 規則訊號標籤列（每項附觸發數值與季別） */}
            <div className="flex flex-wrap gap-1.5">
              {p3.signals.length > 0 ? (
                p3.signals.map((sig) => (
                  <div
                    key={sig.type}
                    className="bg-slate-900 border border-cyan-700/70 rounded-lg px-2.5 py-1 text-[11px] flex flex-col max-w-full"
                  >
                    <span className="font-bold text-cyan-300">
                      {sig.label} <span className="text-slate-400 font-mono font-normal">({sig.quarter})</span>
                    </span>
                    <span className="text-[10px] text-slate-400 font-mono break-words">{sig.detail}</span>
                  </div>
                ))
              ) : (
                <span className="text-[11px] text-slate-500">本季暫無觸發 P3 規則標籤</span>
              )}
            </div>

            {/* 1. 合約負債季線 */}
            <BarSeriesChart
              title="1. 合約負債"
              subtitle={`最新 ${p3.latest?.quarter}：${p3.latest?.contractLiab?.toLocaleString() ?? '無'}｜QoQ ${p3.latest?.contractLiabQoQ ?? 'N/A'}%｜YoY ${p3.latest?.contractLiabYoY ?? 'N/A'}%`}
              data={p3.series}
              valueKey="contractLiab"
              color="#f472b6"
              highlightLast={p3.flags.contractLiabNewHigh}
            />

            {/* 2. 存貨結構：原料 / 在製品 / 製成品占比 */}
            <div className="bg-slate-900/80 border border-slate-700/70 rounded-xl p-3 flex flex-col gap-2">
              <div className="flex flex-wrap items-baseline justify-between gap-1">
                <span className="text-xs font-bold text-slate-200">2. 存貨結構（原料／在製／製成品）</span>
                <span className="text-[10px] text-slate-400 font-mono">
                  {p3.latest?.quarter} 原料 {p3.latest?.rawShare ?? '-'}% / 在製 {p3.latest?.wipShare ?? '-'}% / 製成品 {p3.latest?.finShare ?? '-'}%
                </span>
              </div>
              <div className="overflow-x-auto pb-1">
                <div className="flex items-end gap-1.5 min-w-[420px] h-24 pt-2 px-1">
                  {p3.series.map((d) => {
                    const r = d.rawShare || 0;
                    const w = d.wipShare || 0;
                    const f = d.finShare || 0;
                    return (
                      <div key={d.quarter} className="flex-1 flex flex-col items-center gap-1 min-w-[28px]">
                        <div className="w-full h-16 flex flex-col justify-end rounded overflow-hidden bg-slate-800">
                          <div style={{ height: `${f}%` }} className="bg-emerald-500/85" title={`製成品 ${f}%`} />
                          <div style={{ height: `${w}%` }} className="bg-amber-400/85" title={`在製品 ${w}%`} />
                          <div style={{ height: `${r}%` }} className="bg-sky-400/85" title={`原料 ${r}%`} />
                        </div>
                        <span className="text-[9px] text-slate-500 font-mono">
                          {String(d.quarter).replace(/^20/, '')}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
              <div className="flex gap-3 text-[10px] text-slate-400">
                <span className="flex items-center gap-1"><i className="w-2 h-2 rounded-sm bg-sky-400 inline-block" />原料</span>
                <span className="flex items-center gap-1"><i className="w-2 h-2 rounded-sm bg-amber-400 inline-block" />在製品</span>
                <span className="flex items-center gap-1"><i className="w-2 h-2 rounded-sm bg-emerald-500 inline-block" />製成品</span>
              </div>
            </div>

            {/* 3. 存貨銷售比 + 12 季 min-max / 中位數 / 百分位 */}
            <BarSeriesChart
              title="3. 存貨銷售比（存貨 ÷ 單季營收）"
              subtitle={
                p3.invSalesStats
                  ? `區間 ${p3.invSalesStats.min.toFixed(2)}–${p3.invSalesStats.max.toFixed(2)}｜中位數 ${p3.invSalesStats.median.toFixed(2)}｜目前 PR${p3.invSalesStats.percentile}`
                  : '資料不足'
              }
              data={p3.series}
              valueKey="invToSales"
              color="#38bdf8"
              highlightLast={p3.flags.invToSalesBackHealthy}
            />
          </>
        )}
      </div>
    </div>
  );
}