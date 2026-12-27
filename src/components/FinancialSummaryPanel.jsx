import React, { useMemo, useEffect } from 'react';
import {
  computeP1Momentum,
  computeP3Signals,
  computeP4DepCalendar,
} from '../utils/cycleSignals';

/**
 * 財報分析總結：整合存銷比 / ROIC / 循環位階 / P1 / P3 / P4 燈號
 * - 100% 規則計算，零 AI 呼叫；資料不足灰燈不計分
 * - props: result = Modal 的 fetchFinMindInventoryData 回傳物件
 * -        p1/p3/p4 可選，有傳就用傳入的，沒傳就用既有引擎現算（純函數）
 */
const LIGHT = {
  GREEN: { icon: '🟢', score: 2, cls: 'bg-emerald-900/60 border-emerald-500 text-emerald-200' },
  YELLOW: { icon: '🟡', score: 1, cls: 'bg-amber-900/60 border-amber-500 text-amber-200' },
  RED: { icon: '🔴', score: 0, cls: 'bg-rose-900/60 border-rose-500 text-rose-200' },
  GRAY: { icon: '⚪', score: null, cls: 'bg-slate-800 border-slate-600 text-slate-400' },
};

const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);
const fmt = (v, d = 1) => (num(v) === null ? 'N/A' : Number(v).toFixed(d));
const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);

export default function FinancialSummaryPanel({ result, p1: p1Prop, p3: p3Prop, p4: p4Prop }) {
  const summary = useMemo(() => {
    if (!result) return null;

    const p1 = p1Prop || computeP1Momentum({
      monthlyRev: result.monthlyRevYoY || [],
      quarterlyGM: result.p1QuarterlyGM || [],
    });
    const p3 = p3Prop || computeP3Signals(result.p3QuarterlyData || []);
    const p4 = p4Prop || computeP4DepCalendar({
      quarterlyData: result.p3QuarterlyData || [],
      monthlyRev: result.monthlyRevYoY || [],
    });

    const modules = []; // { key, name, light, reason }
    const risks = [];
    const watches = [];

    // 1. 存銷比（沿用 Modal 算法：最新季存貨 ÷ 近3月營收合計）
    const md = result.monthlyData || [];
    const qd = (result.quarterlyData || []).filter((q) => num(q.inventory) > 0);
    if (md.length >= 6 && qd.length >= 2) {
      const rev3 = md.slice(-3).reduce((s, m) => s + (num(m.revenue) || 0), 0);
      const revPrev3 = md.slice(-6, -3).reduce((s, m) => s + (num(m.revenue) || 0), 0);
      const ratio = rev3 > 0 ? (qd[qd.length - 1].inventory / rev3) * 100 : null;
      const prevRatio = revPrev3 > 0 ? (qd[qd.length - 2].inventory / revPrev3) * 100 : null;
      const revGrowth = revPrev3 > 0 ? ((rev3 - revPrev3) / revPrev3) * 100 : null;
      let light = 'YELLOW';
      if (ratio !== null && prevRatio !== null && ratio < prevRatio && revGrowth >= 0) light = 'GREEN';
      else if (ratio !== null && prevRatio !== null && ratio > prevRatio && revGrowth < 0) light = 'RED';
      modules.push({
        key: 'inv',
        name: '存銷比',
        light,
        reason: `存銷比 ${fmt(prevRatio)}% → ${fmt(ratio)}%，營收季增 ${fmt(revGrowth)}%`,
      });
      if (light === 'RED') risks.push(`存銷比上升且營收轉弱（${fmt(prevRatio)}% → ${fmt(ratio)}%），留意滯銷`);
      if (light === 'GREEN') watches.push('存銷比是否續降、營收季增是否維持正成長');
      if (light === 'YELLOW') watches.push('存銷比方向是否轉降（去化是否啟動）');
    } else {
      modules.push({ key: 'inv', name: '存銷比', light: 'GRAY', reason: '資料不足' });
    }

    // 2. ROIC（近8季：最新值 + 近4季均 vs 前4季均）
    const roics = (result.quarterlyData || []).map((q) => num(q.roic)).filter((v) => v !== null);
    if (roics.length >= 4) {
      const latest = roics[roics.length - 1];
      const recent4 = avg(roics.slice(-4));
      const prev4 = roics.length >= 8 ? avg(roics.slice(-8, -4)) : null;
      let light = 'YELLOW';
      if (latest > 0 && prev4 !== null && recent4 > prev4) light = 'GREEN';
      else if (latest <= 0 || (prev4 !== null && recent4 < prev4 - 2)) light = 'RED';
      modules.push({
        key: 'roic',
        name: 'ROIC',
        light,
        reason: `最新 ${fmt(latest, 2)}%${prev4 !== null ? `，近4季均 ${fmt(recent4, 2)}% vs 前4季均 ${fmt(prev4, 2)}%` : ''}`,
      });
      if (light === 'RED') risks.push(`ROIC 轉弱（最新 ${fmt(latest, 2)}%），資本效率下滑`);
      if (light !== 'GREEN') watches.push('ROIC 是否止跌回升（獲利效率是否修復）');
    } else {
      modules.push({ key: 'roic', name: 'ROIC', light: 'GRAY', reason: '資料不足' });
    }

    // 3. 循環位階
    const stageMap = {
      1: ['GREEN', '谷底復甦'],
      2: ['GREEN', '景氣擴張'],
      3: ['YELLOW', '景氣高峰'],
      4: ['RED', '收縮衰退'],
    };
    const stage = stageMap[result.cycleStage];
    if (stage) {
      modules.push({ key: 'cycle', name: '循環位階', light: stage[0], reason: stage[1] });
      if (result.cycleStage === 4) risks.push('循環位階在收縮衰退，基本面逆風');
      if (result.cycleStage === 3) watches.push('位階是否由高峰轉向（存銷比止升、營收止跌）');
    } else {
      modules.push({ key: 'cycle', name: '循環位階', light: 'GRAY', reason: '資料不足' });
    }

    // 4. P1 雙動能
    if (p1.quadrant === 'INSUFFICIENT') {
      modules.push({ key: 'p1', name: 'P1 雙動能', light: 'GRAY', reason: '資料不足' });
    } else {
      const light = p1.quadrant === 'DUAL' ? 'GREEN' : p1.quadrant === 'NONE' ? 'RED' : 'YELLOW';
      modules.push({
        key: 'p1',
        name: 'P1 雙動能',
        light,
        reason: `${p1.quadrantLabel}（量${p1.volume.active ? '亮' : '未亮'}、升級${p1.upgrade.active ? '亮' : '未亮'}）`,
      });
      if (p1.quadrant === 'UPGRADE_ONLY') watches.push('下月營收 YoY 是否止跌回升（銷量動能補亮，持續性驗證）');
      if (p1.quadrant === 'VOLUME_ONLY') watches.push('下季毛利率是否跟上（升級動能補亮，避免只有量沒有價）');
      if (p1.quadrant === 'NONE') risks.push('量與升級動能皆未亮，成長動能缺席');
    }

    // 5. P3 合約負債
    if (p3.status === 'insufficient') {
      modules.push({ key: 'p3', name: 'P3 合約負債', light: 'GRAY', reason: '資料不足（需近12季）' });
    } else {
      const clYoY = num(p3.latest?.contractLiabYoY);
      const anySignal = p3.flags.contractLiabNewHigh || p3.flags.rawUpFinishedDown || p3.flags.invToSalesBackHealthy;
      let light = 'YELLOW';
      if (anySignal) light = 'GREEN';
      else if (clYoY !== null && clYoY < -20) light = 'RED';
      modules.push({
        key: 'p3',
        name: 'P3 合約負債',
        light,
        reason: p3.flags.contractLiabNewHigh
          ? `合約負債創高 ${fmt(p3.latest?.contractLiab)} 百萬（YoY ${fmt(clYoY)}%），維度B催化劑亮起`
          : `最新 ${fmt(p3.latest?.contractLiab)} 百萬（YoY ${fmt(clYoY)}%），未創高`,
      });
      if (p3.flags.contractLiabNewHigh) watches.push('下季合約負債是否續創高／至少守住高檔（訂單能見度）');
      if (light === 'RED') risks.push(`合約負債 YoY ${fmt(clYoY)}%，訂單能見度轉弱`);
    }

    // 6. P4 折舊日曆（黃燈分因：gap為正但比值低 ≠ 折舊吃毛利）
    if (p4.status === 'insufficient') {
      modules.push({ key: 'p4', name: 'P4 折舊日曆', light: 'GRAY', reason: '資料不足' });
    } else {
      const light = p4.light === 'SAFE' ? 'GREEN' : p4.light === 'DANGER' ? 'RED' : 'YELLOW';
      let reason = `${p4.lightLabel}（gap ${fmt(p4.gap)}pp、CapEx/折舊比 ${fmt(p4.latestCapexDepRatio, 2)}）`;
      if (light === 'YELLOW' && num(p4.gap) >= 0 && num(p4.latestCapexDepRatio) < 1) {
        reason = `折舊已被營收吸收（gap +${fmt(p4.gap)}pp），黃燈來自 CapEx/折舊比 ${fmt(p4.latestCapexDepRatio, 2)} 偏低，擴產待跟上`;
        watches.push('CapEx／折舊比是否回升至 1.0 以上（擴產是否跟上訂單）');
      } else if (light === 'YELLOW') {
        watches.push('下月營收增速是否追上折舊增速（gap 是否轉正）、毛利率是否被吃');
      }
      modules.push({ key: 'p4', name: 'P4 折舊日曆', light, reason });
      if (light === 'RED') risks.push(`折舊壓力（gap ${fmt(p4.gap)}pp），退場雷達觸發，檢視毛利與位階`);
    }

    // 總評
    const valid = modules.filter((m) => LIGHT[m.light].score !== null);
    const reds = modules.filter((m) => m.light === 'RED');
    const greens = modules.filter((m) => m.light === 'GREEN');
    const yellows = modules.filter((m) => m.light === 'YELLOW');
    const grays = modules.filter((m) => m.light === 'GRAY');

    let grade = null;
    let pct = null;
    if (valid.length >= 3) {
      pct = Math.round((valid.reduce((s, m) => s + LIGHT[m.light].score, 0) / (valid.length * 2)) * 100);
      grade = pct >= 75 ? '基本面偏強' : pct >= 55 ? '中性偏正' : pct >= 40 ? '中性觀察' : '基本面偏弱';
      if (reds.length >= 2) grade = '風險升高';
      else if (reds.length === 1 && (grade === '基本面偏強' || grade === '中性偏正')) grade = '中性觀察';
    }

    // 一句結論：綠燈理由（最多2）＋最需要注意的黃/紅燈（1）
    const pos = greens.slice(0, 2).map((m) => m.reason.split('（')[0]).join('、');
    const caution = (reds[0] || yellows[0])?.reason;
    const conclusion = grade
      ? `${pos ? `${pos}，` : ''}${grade}${caution ? `；但${caution}，持續性待驗` : '，各模組燈號一致'}。`
      : '有效模組不足 3 項，資料不足無法總結。';

    return {
      modules,
      risks,
      watches: [...new Set(watches)],
      grade,
      pct,
      validCount: valid.length,
      grays,
      conclusion,
    };
  }, [result, p1Prop, p3Prop, p4Prop]);

  useEffect(() => {
  if (summary) window.__financialSummary = summary;
}, [summary]);
  if (!summary) return null;

  const gradeCls = !summary.grade
    ? LIGHT.GRAY.cls
    : summary.grade === '基本面偏強' || summary.grade === '中性偏正'
    ? LIGHT.GREEN.cls
    : summary.grade === '中性觀察'
    ? LIGHT.YELLOW.cls
    : LIGHT.RED.cls;

  return (
    <div className="bg-slate-950/70 border border-slate-700/80 rounded-xl p-3 flex flex-col gap-3 text-slate-200">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-bold text-cyan-300">🧾 財報燈號總結</div>
        <span className="text-[10px] px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-400">
          規則計算，非 AI 判斷
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className={`px-3 py-1 rounded-full text-sm font-bold border ${gradeCls}`}>
          {summary.grade || '資料不足'}
        </span>
        {summary.pct !== null && (
          <span className="text-[11px] text-slate-400 font-mono">
            燈號分數 {summary.pct}%｜{summary.validCount}/6 模組有效
            {summary.grays.length > 0 && `（${summary.grays.map((m) => m.name).join('、')}資料不足）`}
          </span>
        )}
      </div>

      <p className="text-xs leading-relaxed bg-slate-900/80 border border-slate-700/70 rounded-lg p-2.5 break-words">
        {summary.conclusion}
      </p>

      <div className="flex flex-col gap-1.5">
        {summary.modules.map((m) => (
          <div
            key={m.key}
            className="flex items-start gap-2 text-[11px] bg-slate-900/60 border border-slate-800 rounded-lg px-2.5 py-1.5"
          >
            <span className="shrink-0">{LIGHT[m.light].icon}</span>
            <span className="font-bold shrink-0 w-20">{m.name}</span>
            <span className="text-slate-400 break-words min-w-0 flex-1">{m.reason}</span>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
        <div className="bg-rose-950/30 border border-rose-900/50 rounded-lg p-2.5">
          <div className="font-bold text-rose-300 mb-1">⚠️ 風險</div>
          {summary.risks.length
            ? summary.risks.map((r, i) => <div key={i} className="text-slate-300 break-words">・{r}</div>)
            : <div className="text-slate-400">目前無紅燈風險</div>}
        </div>
        <div className="bg-slate-900/80 border border-slate-700/70 rounded-lg p-2.5">
          <div className="font-bold text-amber-300 mb-1">👀 觀察點（下一個驗證）</div>
          {summary.watches.length
            ? summary.watches.map((w, i) => <div key={i} className="text-slate-300 break-words">・{w}</div>)
            : <div className="text-slate-400">各模組一致，依月營收與季報例行追蹤</div>}
        </div>
      </div>

      <div className="text-[10px] text-slate-500">
        規則計算總結，非投資建議。基本面燈號與介入時機分開看，進出仍以粗細折轉折為準。
      </div>
    </div>
  );
}
