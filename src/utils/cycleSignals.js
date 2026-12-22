/**
 * ============================================================================
 * 策略股寶寶：循環課整合第一批（P3＋P1）純規則計算引擎
 * 原則：100% 規則計算，零 AI API 呼叫；資料不足不補值，誠實標示「資料不足」
 * 預留：signals[] 陣列 (type, quarter, value, source) 供第二批 P4 / P2 直接沿用
 * ============================================================================
 */

const safeNum = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const pctChange = (curr, prev) => {
  if (curr === null || prev === null || prev === 0) return null;
  return Number((((curr - prev) / Math.abs(prev)) * 100).toFixed(2));
};

const median = (arr) => {
  const sorted = arr.filter((v) => v !== null && Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0
    ? sorted[mid]
    : Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(4));
};

/**
 * 計算數值在陣列中的百分位 (0 ~ 100)
 */
const percentileRank = (arr, target) => {
  const valid = arr.filter((v) => v !== null && Number.isFinite(v));
  if (valid.length === 0 || target === null) return null;
  const countBelowOrEqual = valid.filter((v) => v <= target).length;
  return Number(((countBelowOrEqual / valid.length) * 100).toFixed(1));
};

/**
 * ----------------------------------------------------------------------------
 * P3：合約負債、存貨結構（原料／在製品／製成品）、存貨銷售比（近 12 季）
 * ----------------------------------------------------------------------------
 * @param {Array} quarterlyData 由舊到新排序的季報陣列，每筆格式：
 *   {
 *     quarter: '2026Q3',
 *     contractLiab: Number|null,   // 合約負債金額
 *     rawMaterial: Number|null,    // 原料金額
 *     wip: Number|null,            // 在製品金額
 *     finishedGoods: Number|null,  // 製成品金額
 *     inventoryTotal: Number|null, // 存貨總額（若無則自動由三者加總，全缺則 null）
 *     revenue: Number|null,        // 單季營收
 *   }
 */
export function computeP3Signals(quarterlyData = []) {
  const signals = [];
  const validLen = quarterlyData.length;
  const has12Q = validLen >= 12;

  if (!has12Q) {
    return {
      status: 'insufficient',
      message: '資料不足（需至少近 12 季）',
      quarterCount: validLen,
      series: quarterlyData,
      flags: {
        contractLiabNewHigh: false,
        rawUpFinishedDown: false,
        invToSalesBackHealthy: false,
      },
      latest: null,
      invSalesStats: null,
      catalystBActive: false, // 連動供需派標籤（維度 B 催化劑）
      signals,
    };
  }

  const recent12 = quarterlyData.slice(-12).map((q, idx, arr) => {
    const prevQ = idx > 0 ? arr[idx - 1] : null;
    // 找去年同季 (往回 4 季)
    const yoyQ = idx >= 4 ? arr[idx - 4] : null;

    const cl = safeNum(q.contractLiab);
    const clPrev = prevQ ? safeNum(prevQ.contractLiab) : null;
    const clYoY = yoyQ ? safeNum(yoyQ.contractLiab) : null;

    const raw = safeNum(q.rawMaterial);
    const wip = safeNum(q.wip);
    const fin = safeNum(q.finishedGoods);

    const hasAllParts = raw !== null || wip !== null || fin !== null;
    const invTotal =
      safeNum(q.inventoryTotal) !== null
        ? safeNum(q.inventoryTotal)
        : hasAllParts
        ? (raw || 0) + (wip || 0) + (fin || 0)
        : null;

    const rawShare = raw !== null && invTotal > 0 ? Number(((raw / invTotal) * 100).toFixed(1)) : null;
    const wipShare = wip !== null && invTotal > 0 ? Number(((wip / invTotal) * 100).toFixed(1)) : null;
    const finShare = fin !== null && invTotal > 0 ? Number(((fin / invTotal) * 100).toFixed(1)) : null;

    const rev = safeNum(q.revenue);
    const invToSales = invTotal !== null && rev !== null && rev > 0 ? Number((invTotal / rev).toFixed(4)) : null;

    return {
      quarter: q.quarter,
      contractLiab: cl,
      contractLiabQoQ: pctChange(cl, clPrev),
      contractLiabYoY: pctChange(cl, clYoY),
      rawMaterial: raw,
      wip,
      finishedGoods: fin,
      inventoryTotal: invTotal,
      rawShare,
      wipShare,
      finShare,
      rawQoQ: prevQ ? pctChange(raw, safeNum(prevQ.rawMaterial)) : null,
      finishedQoQ: prevQ ? pctChange(fin, safeNum(prevQ.finishedGoods)) : null,
      revenue: rev,
      invToSales,
    };
  });

  const latest = recent12[recent12.length - 1];
  const prev = recent12[recent12.length - 2];

  // 1. 合約負債是否創近 12 季新高（必須 > 0，避免全為 0 時誤觸發 0 >= 0）
  const clValues = recent12.map((d) => d.contractLiab).filter((v) => v !== null);
  const clMax = clValues.length > 0 ? Math.max(...clValues) : null;
  const contractLiabNewHigh =
    latest.contractLiab !== null &&
    latest.contractLiab > 0 &&
    clMax !== null &&
    clMax > 0 &&
    latest.contractLiab >= clMax &&
    clValues.length >= 12;

  if (contractLiabNewHigh) {
    signals.push({
      type: 'CONTRACT_LIAB_NEW_HIGH',
      label: '合約負債創高',
      quarter: latest.quarter,
      value: latest.contractLiab,
      detail: `絕對值 ${latest.contractLiab.toLocaleString()}｜QoQ ${latest.contractLiabQoQ ?? 'N/A'}%｜YoY ${latest.contractLiabYoY ?? 'N/A'}%`,
      source: 'P3_RULE_ENGINE',
    });
  }

  // 2. 原料季增且製成品季減（FinMind 資產負債表無細項，僅在未來有資料時才觸發，避免假訊號）
  const rawUpFinishedDown =
    latest.rawQoQ !== null && latest.finishedQoQ !== null && latest.rawQoQ > 0 && latest.finishedQoQ < 0;

  if (rawUpFinishedDown) {
    signals.push({
      type: 'RAW_UP_FINISHED_DOWN',
      label: '原料增製成品降',
      quarter: latest.quarter,
      value: { rawQoQ: latest.rawQoQ, finishedQoQ: latest.finishedQoQ },
      detail: `原料季增 ${latest.rawQoQ > 0 ? '+' : ''}${latest.rawQoQ}%｜製成品季減 ${latest.finishedQoQ}%`,
      source: 'P3_RULE_ENGINE',
    });
  }

  // 3. 存貨銷售比：近 12 季 min / max / median 與百分位
  const isrValues = recent12.map((d) => d.invToSales).filter((v) => v !== null);
  const invSalesStats =
    isrValues.length >= 12
      ? {
          min: Math.min(...isrValues),
          max: Math.max(...isrValues),
          median: median(isrValues),
          current: latest.invToSales,
          percentile: percentileRank(isrValues, latest.invToSales),
        }
      : null;

  // 存銷比由高檔回落至中位數以下（前一季 > 中位數，且最新季 <= 中位數）
  const invToSalesBackHealthy =
    invSalesStats !== null &&
    prev.invToSales !== null &&
    latest.invToSales !== null &&
    prev.invToSales > invSalesStats.median &&
    latest.invToSales <= invSalesStats.median;

  if (invToSalesBackHealthy) {
    signals.push({
      type: 'INV_TO_SALES_HEALTHY',
      label: '存銷比回健康區',
      quarter: latest.quarter,
      value: latest.invToSales,
      detail: `由 ${prev.invToSales.toFixed(2)} 回落至 ${latest.invToSales.toFixed(2)}（中位數 ${invSalesStats.median.toFixed(2)}，PR${invSalesStats.percentile}）`,
      source: 'P3_RULE_ENGINE',
    });
  }

  return {
    status: 'ok',
    message: null,
    quarterCount: recent12.length,
    series: recent12,
    flags: {
      contractLiabNewHigh,
      rawUpFinishedDown,
      invToSalesBackHealthy,
    },
    latest,
    invSalesStats,
    catalystBActive: contractLiabNewHigh, // 供需派標籤（維度 B 催化劑）連動旗標
    signals,
  };
}

/**
 * ----------------------------------------------------------------------------
 * P1：動能拆解標籤（量 × 升級）四象限
 * ----------------------------------------------------------------------------
 * @param {Object} params
 * @param {Array} params.monthlyRev 由舊到新排序的月營收 YoY 陣列: [{ ym: '2026-11', yoy: 15.2 }, ...] (至少需 6 個月)
 * @param {Array} params.quarterlyGM 由舊到新排序的季毛利率陣列: [{ quarter: '2026Q3', grossMargin: 42.1, highEndShare?: 30.5 }, ...] (至少需 8 季)
 */
export function computeP1Momentum({ monthlyRev = [], quarterlyGM = [] }) {
  const signals = [];

  // 1. 銷量動能（月營收）
  let volumeStatus = 'insufficient';
  let volumeActive = false;
  let latestYoY = null;
  let recent3Avg = null;
  let prev3Avg = null;
  let latestYM = null;

  if (monthlyRev.length >= 6) {
    const valid = monthlyRev.slice(-6).map((m) => {
      const parts = String(m.ym || '').split(/[-/]/);
      const sortKey = parts.length >= 2 ? Number(parts[0]) * 12 + parseInt(parts[1], 10) : null;
      return { ym: m.ym, sortKey, yoy: safeNum(m.yoy) };
    });
    const isConsecutive = valid.every(
      (m, i) => i === 0 || (m.sortKey !== null && valid[i - 1].sortKey !== null && m.sortKey - valid[i - 1].sortKey === 1)
    );
    if (valid.every((m) => m.yoy !== null) && isConsecutive) {
      volumeStatus = 'ok';
      latestYoY = valid[5].yoy;
      latestYM = valid[5].ym;
      recent3Avg = Number(((valid[3].yoy + valid[4].yoy + valid[5].yoy) / 3).toFixed(2));
      prev3Avg = Number(((valid[0].yoy + valid[1].yoy + valid[2].yoy) / 3).toFixed(2));
      volumeActive = latestYoY > 0 && recent3Avg > prev3Avg;
    }
  }

  // 2. 升級動能（毛利率代理 + 選填產品組合／高階占比）
  let upgradeStatus = 'insufficient';
  let upgradeActive = false;
  let recent4GM = null;
  let prev4GM = null;
  let hasProductMixField = false;
  let productMixRising = null;
  let latestQuarter = null;

  if (quarterlyGM.length >= 8) {
    const valid = quarterlyGM.slice(-8).map((q) => ({
      quarter: q.quarter,
      gm: safeNum(q.grossMargin),
      mix: safeNum(q.highEndShare),
    }));
    if (valid.every((q) => q.gm !== null)) {
      upgradeStatus = 'ok';
      latestQuarter = valid[7].quarter;
      recent4GM = Number(((valid[4].gm + valid[5].gm + valid[6].gm + valid[7].gm) / 4).toFixed(2));
      prev4GM = Number(((valid[0].gm + valid[1].gm + valid[2].gm + valid[3].gm) / 4).toFixed(2));
      upgradeActive = recent4GM > prev4GM;

      // 選填：若有提供產品組合／高階占比則一併記錄
      if (valid.every((q) => q.mix !== null)) {
        hasProductMixField = true;
        const recent4Mix = (valid[4].mix + valid[5].mix + valid[6].mix + valid[7].mix) / 4;
        const prev4Mix = (valid[0].mix + valid[1].mix + valid[2].mix + valid[3].mix) / 4;
        productMixRising = recent4Mix > prev4Mix;
      }
    }
  }

  // 3. 四象限判定
  let quadrant = 'INSUFFICIENT';
  let quadrantLabel = '資料不足';
  if (volumeStatus === 'ok' && upgradeStatus === 'ok') {
    if (volumeActive && upgradeActive) {
      quadrant = 'DUAL';
      quadrantLabel = '雙重動能（量×升級）';
    } else if (volumeActive && !upgradeActive) {
      quadrant = 'VOLUME_ONLY';
      quadrantLabel = '只有量';
    } else if (!volumeActive && upgradeActive) {
      quadrant = 'UPGRADE_ONLY';
      quadrantLabel = '單一升級動能，持續性待驗';
    } else {
      quadrant = 'NONE';
      quadrantLabel = '皆無';
    }

    signals.push({
      type: `MOMENTUM_${quadrant}`,
      label: quadrantLabel,
      quarter: latestQuarter,
      value: { latestYoY, recent3Avg, prev3Avg, recent4GM, prev4GM },
      source: 'P1_RULE_ENGINE',
    });
  }

  return {
    volume: {
      status: volumeStatus,
      active: volumeActive,
      latestYM,
      latestYoY,
      recent3Avg,
      prev3Avg,
    },
    upgrade: {
      status: upgradeStatus,
      active: upgradeActive,
      latestQuarter,
      recent4GM,
      prev4GM,
      isProxyOnly: !hasProductMixField,
      proxyNote: hasProductMixField ? '含產品組合／高階占比' : '僅毛利率代理',
      productMixRising,
    },
    quadrant,
    quadrantLabel,
    signals,
  };
}

/**
 * ----------------------------------------------------------------------------
 * P4：折舊日曆（月標記）退場雷達（純規則計算，零 AI 呼叫）
 * ----------------------------------------------------------------------------
 */
export const P4_THRESHOLDS = {
  DEP_JUMP_QOQ_PCT: 15,      // 單季折舊季增 > 15% 視為跳升
  DEP_JUMP_YOY_PCT: 20,      // 單季折舊年增 > 20% 視為跳升
  WATCH_GAP_FLOOR: -10,      // gap < -10 個百分點進入危險門檻
  CAPEX_DEP_HIGH: 1.5,       // > 1.5 擴產期
  CAPEX_DEP_LOW: 1.0,        // < 1.0 收縮／吃老本
  MIN_QUARTERS: 8,           // 折舊或 CapEx 至少需 8 季
  MIN_MONTHS: 13,            // 月營收至少需 13 個月
};

const monthToQuarter = (ym) => {
  if (!ym || typeof ym !== 'string') return '';
  const parts = ym.split(/[-/]/);
  if (parts.length < 2) return '';
  const y = parts[0];
  const m = parseInt(parts[1], 10);
  if (!Number.isFinite(m)) return '';
  return `${y}Q${Math.ceil(m / 3)}`;
};

/**
 * @param {Object} params
 * @param {Array} params.quarterlyData 由舊到新排序的季報陣列，含 { quarter, depreciation, capex }
 * @param {Array} params.monthlyRev    由舊到新排序的月營收 YoY 陣列，含 { ym, yoy }
 */
export function computeP4DepCalendar({ quarterlyData = [], monthlyRev = [] }) {
  const signals = [];

  const validDepQ = quarterlyData.filter((q) => {
    const v = safeNum(q.depreciation);
    return v !== null && v > 0;
  });
  const validCapexQ = quarterlyData.filter((q) => safeNum(q.capex) !== null);
  const validMonths = monthlyRev.filter((m) => safeNum(m.yoy) !== null);

  if (
    validDepQ.length < P4_THRESHOLDS.MIN_QUARTERS ||
    validCapexQ.length < P4_THRESHOLDS.MIN_QUARTERS ||
    validMonths.length < P4_THRESHOLDS.MIN_MONTHS
  ) {
    return {
      status: 'insufficient',
      message: `資料不足（折舊/CapEx 需至少 ${P4_THRESHOLDS.MIN_QUARTERS} 季、月營收需至少 ${P4_THRESHOLDS.MIN_MONTHS} 個月）`,
      counts: {
        depQ: validDepQ.length,
        capexQ: validCapexQ.length,
        months: validMonths.length,
      },
      light: 'INSUFFICIENT',
      lightLabel: '資料不足',
      depGrowth4Q: null,
      depGrowthSingleQ: null,
      revGrowth3M: null,
      gap: null,
      capexDepSeries: [],
      latestCapexDepRatio: null,
      capexDepStatus: null,
      capexDepLowWarn: false,
      monthlyTimeline: [],
      downgradeHint: false,
      signals,
    };
  }

  // 1. 整理季報折舊、估月值、跳升季與 CapEx/折舊比（近 12 季）
  const qMap = {};
  const qList = quarterlyData.map((q, idx, arr) => {
    const dep = safeNum(q.depreciation);
    const capex = safeNum(q.capex);
    const prevQ = idx > 0 ? arr[idx - 1] : null;
    const yoyQ = idx >= 4 ? arr[idx - 4] : null;

    const depQoQ = prevQ ? pctChange(dep, safeNum(prevQ.depreciation)) : null;
    const depYoY = yoyQ ? pctChange(dep, safeNum(yoyQ.depreciation)) : null;
    const isJump =
      (depQoQ !== null && depQoQ > P4_THRESHOLDS.DEP_JUMP_QOQ_PCT) ||
      (depYoY !== null && depYoY > P4_THRESHOLDS.DEP_JUMP_YOY_PCT);

    // 近 4 季 CapEx 合計 / 近 4 季折舊合計
    let capexDepRatio = null;
    if (idx >= 3) {
      const win = arr.slice(idx - 3, idx + 1);
      const depSum4 = win.reduce((s, x) => s + (safeNum(x.depreciation) ?? NaN), 0);
      const capexSum4 = win.reduce((s, x) => s + (safeNum(x.capex) ?? NaN), 0);
      if (Number.isFinite(depSum4) && Number.isFinite(capexSum4) && depSum4 > 0) {
        capexDepRatio = Number((capexSum4 / depSum4).toFixed(2));
      }
    }

    const row = {
      quarter: q.quarter,
      depreciation: dep,
      depMonthlyEst: dep !== null ? Number((dep / 3).toFixed(2)) : null,
      capex,
      depQoQ,
      depYoY,
      isJump,
      capexDepRatio,
    };
    qMap[q.quarter] = row;
    return row;
  });

  const latestQ =
    [...qList].reverse().find((x) => x.depreciation !== null && x.depreciation > 0) ||
    qList[qList.length - 1];
  const latestDepSingleQYoY = latestQ ? latestQ.depYoY : null;

  // 近 4 季折舊合計 YoY（與前 4 季比；任一季缺值則回 null，絕不當 0 加總）
  let depGrowth4Q = null;
  if (qList.length >= 8) {
    const recent4 = qList.slice(-4);
    const prev4 = qList.slice(-8, -4);
    const allRecentValid = recent4.every((x) => x.depreciation !== null && x.depreciation > 0);
    const allPrevValid = prev4.every((x) => x.depreciation !== null && x.depreciation > 0);
    if (allRecentValid && allPrevValid) {
      const recent4Sum = recent4.reduce((s, x) => s + x.depreciation, 0);
      const prev4Sum = prev4.reduce((s, x) => s + x.depreciation, 0);
      depGrowth4Q = pctChange(recent4Sum, prev4Sum);
    }
  }

  // 營收增速：近 3 月營收 YoY 平均（沿用 P1 recent3Avg 定義）
  const last3M = validMonths.slice(-3);
  const revGrowth3M = Number(
    (last3M.reduce((s, m) => s + Number(m.yoy), 0) / last3M.length).toFixed(2)
  );

  // 核心折舊增速優先用近 4 季合計 YoY，若缺則退回最新單季 YoY
  const coreDepGrowth = depGrowth4Q !== null ? depGrowth4Q : latestDepSingleQYoY;
  const gap =
    coreDepGrowth !== null ? Number((revGrowth3M - coreDepGrowth).toFixed(2)) : null;

  // CapEx／折舊比狀態與連 2 季下滑警示
  const capexDepSeries = qList.slice(-12).filter((x) => x.capexDepRatio !== null);
  const latestRatioObj = capexDepSeries[capexDepSeries.length - 1] || null;
  const latestCapexDepRatio = latestRatioObj ? latestRatioObj.capexDepRatio : null;

  let capexDepStatus = null;
  if (latestCapexDepRatio !== null) {
    if (latestCapexDepRatio > P4_THRESHOLDS.CAPEX_DEP_HIGH) {
      capexDepStatus = '擴產中，折舊壓力在後';
    } else if (latestCapexDepRatio >= P4_THRESHOLDS.CAPEX_DEP_LOW) {
      capexDepStatus = '維持';
    } else {
      capexDepStatus = 'CapEx 低於折舊，產能老化或循環尾聲';
    }
  }

  const ratioDeclining2Q =
    capexDepSeries.length >= 3 &&
    capexDepSeries[capexDepSeries.length - 1].capexDepRatio <
      capexDepSeries[capexDepSeries.length - 2].capexDepRatio &&
    capexDepSeries[capexDepSeries.length - 2].capexDepRatio <
      capexDepSeries[capexDepSeries.length - 3].capexDepRatio;

  const capexDepLowWarn =
    ratioDeclining2Q &&
    latestCapexDepRatio !== null &&
    latestCapexDepRatio < P4_THRESHOLDS.CAPEX_DEP_LOW;

  if (capexDepLowWarn) {
    signals.push({
      type: 'CAPEX_DEP_RATIO_LOW',
      label: 'CapEx 低於折舊且連 2 季下滑',
      month: validMonths[validMonths.length - 1]?.ym || null,
      quarter: latestRatioObj?.quarter || null,
      value: latestCapexDepRatio,
      source: 'P4_RULE_ENGINE',
    });
  }

  // 2. 近 12 個月月標記時間軸
  const recent12M = validMonths.slice(-12);
  const monthlyTimeline = recent12M.map((m) => {
    const qKey = monthToQuarter(m.ym);
    // 若該月所屬季報尚未公布，則以最新已公布季別作為估算參考並標示
    const qInfo = qMap[qKey] || latestQ;
    const isEstFromLatest = !qMap[qKey];
    const mDepGrowth = qInfo?.depYoY !== null ? qInfo.depYoY : coreDepGrowth;
    const mGap =
      mDepGrowth !== null ? Number((Number(m.yoy) - mDepGrowth).toFixed(2)) : null;

    let mLight = 'WATCH';
    if (mGap !== null && mGap >= 0 && (latestCapexDepRatio ?? 1) >= P4_THRESHOLDS.CAPEX_DEP_LOW) {
      mLight = 'SAFE';
    } else if (
      (mGap !== null && mGap < P4_THRESHOLDS.WATCH_GAP_FLOOR) ||
      (qInfo?.isJump && Number(m.yoy) < 0)
    ) {
      mLight = 'DANGER';
    }

    return {
      ym: m.ym,
      revYoY: Number(m.yoy),
      quarter: qKey,
      depQuarterUsed: qInfo?.quarter || null,
      isEstFromLatest,
      depMonthlyEst: qInfo?.depMonthlyEst ?? null,
      isJump: Boolean(qInfo?.isJump),
      gap: mGap,
      light: mLight,
    };
  });

  // 3. 總體壓力燈號判斷
  const lastTwoM = monthlyTimeline.slice(-2);
  const dangerGap2M =
    lastTwoM.length === 2 &&
    lastTwoM.every((m) => m.gap !== null && m.gap < P4_THRESHOLDS.WATCH_GAP_FLOOR);
  const latestM = monthlyTimeline[monthlyTimeline.length - 1];
  const jumpAndNegRev = Boolean(latestM?.isJump && latestM.revYoY < 0);

  let light = 'WATCH';
  let lightLabel = '折舊增速超前，觀察毛利率';
  let downgradeHint = false;

  if (dangerGap2M || jumpAndNegRev) {
    light = 'DANGER';
    lightLabel = '折舊壓力季，退場雷達';
    downgradeHint = true;
    signals.push({
      type: 'DEP_PRESSURE',
      label: lightLabel,
      month: latestM?.ym || null,
      quarter: latestQ?.quarter || null,
      value: { gap, revGrowth3M, depGrowth4Q, latestCapexDepRatio },
      source: 'P4_RULE_ENGINE',
    });
  } else if (
    gap !== null &&
    gap >= 0 &&
    latestCapexDepRatio !== null &&
    latestCapexDepRatio >= P4_THRESHOLDS.CAPEX_DEP_LOW
  ) {
    light = 'SAFE';
    lightLabel = '折舊被營收吸收';
    signals.push({
      type: 'DEP_SAFE',
      label: lightLabel,
      month: latestM?.ym || null,
      quarter: latestQ?.quarter || null,
      value: { gap, revGrowth3M, depGrowth4Q, latestCapexDepRatio },
      source: 'P4_RULE_ENGINE',
    });
  } else {
    // 黃燈成因分支：gap 為負才是真吃毛利；gap 為正但 CapEx/折舊比 < 1 屬擴產偏低
    if (gap !== null && gap < 0) {
      lightLabel = '折舊增速超前，觀察毛利率';
    } else if (latestCapexDepRatio !== null && latestCapexDepRatio < P4_THRESHOLDS.CAPEX_DEP_LOW) {
      lightLabel = '折舊已被營收吸收，擴產偏低';
    } else {
      lightLabel = '折舊壓力正常';
    }
    signals.push({
      type: 'DEP_WATCH',
      label: lightLabel,
      month: latestM?.ym || null,
      quarter: latestQ?.quarter || null,
      value: { gap, revGrowth3M, depGrowth4Q, latestCapexDepRatio },
      source: 'P4_RULE_ENGINE',
    });
  }

  return {
    status: 'ok',
    message: null,
    light,
    lightLabel,
    downgradeHint,
    depGrowth4Q,
    depGrowthSingleQ: latestDepSingleQYoY,
    revGrowth3M,
    gap,
    latestQuarter: latestQ?.quarter || null,
    latestMonth: latestM?.ym || null,
    latestDepMonthlyEst: latestQ?.depMonthlyEst ?? null,
    capexDepSeries,
    latestCapexDepRatio,
    capexDepStatus,
    capexDepLowWarn,
    ratioDeclining2Q,
    monthlyTimeline,
    signals,
  };
}
