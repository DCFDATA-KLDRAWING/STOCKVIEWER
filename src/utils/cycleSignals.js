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

  // 1. 合約負債是否創近 12 季新高
  const clValues = recent12.map((d) => d.contractLiab).filter((v) => v !== null);
  const clMax = clValues.length > 0 ? Math.max(...clValues) : null;
  const contractLiabNewHigh =
    latest.contractLiab !== null && clMax !== null && latest.contractLiab >= clMax && clValues.length >= 12;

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
    const valid = monthlyRev.slice(-6).map((m) => ({ ym: m.ym, yoy: safeNum(m.yoy) }));
    if (valid.every((m) => m.yoy !== null)) {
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
      recent4GM = Number((valid.slice(4, 8).reduce((s, q) => s + q.gm, 0) / 4).toFixed(2));
      prev4GM = Number((valid.slice(0, 4).reduce((s, q) => s + q.gm, 0) / 4).toFixed(2));

      const hasMix = valid[7].mix !== null && valid[6].mix !== null;
      hasProductMixField = hasMix;
      if (hasMix) {
        productMixRising = valid[7].mix > valid[6].mix;
        upgradeActive = recent4GM > prev4GM && productMixRising;
      } else {
        upgradeActive = recent4GM > prev4GM;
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