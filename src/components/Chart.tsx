"use client";

import { useState } from "react";

// Dependency-free SVG charts (bar / line / pie). Kept intentionally small.

const PALETTE = [
  "#14416b", "#1c7ed6", "#0ca678", "#e8590c",
  "#ae3ec9", "#f08c00", "#e03131", "#5c7cfa",
];

// Click-to-drill-down (bar/line points + pie slices) is turned off for now —
// flip this back to true to restore it. Nothing else about the charts changes.
const DRILL_DOWN_ENABLED = false;

export type ChartKind = "bar" | "line" | "pie";

type Props = {
  kind: ChartKind;
  xKey: string;
  yKeys: string[];
  rows: Record<string, unknown>[];
  /** Shorter, tighter rendering so several charts fit on one screen
   *  (used by the dashboard). Chat keeps the roomier default. */
  compact?: boolean;
};

function fmt(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return (n / 1_000_000).toFixed(abs >= 10_000_000 ? 0 : 1) + "M";
  if (abs >= 1_000) return (n / 1_000).toFixed(abs >= 10_000 ? 0 : 1) + "k";
  if (Number.isInteger(n)) return String(n);
  return n.toFixed(2);
}

const toNum = (v: unknown) => (typeof v === "number" ? v : Number(v) || 0);
const label = (v: unknown) => (v === null || v === undefined ? "—" : String(v));

export function Chart({ kind, xKey, yKeys: rawYKeys, rows, compact = false }: Props) {
  if (!rows.length || !xKey || rawYKeys.length === 0) return null;

  // Filter out secondary statistical/variance/pct helper columns if a primary metric exists
  let yKeys = rawYKeys;
  if (yKeys.length > 1) {
    const primary = yKeys.filter((k) => !/avg|variance|pct|percent|rank|total|diff/i.test(k));
    if (primary.length > 0) yKeys = primary;
  }

  // Aggregate rows by xKey if there are duplicate category values
  const map = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    const key = label(row[xKey]);
    if (!map.has(key)) {
      const init: Record<string, unknown> = { ...row, [xKey]: key };
      for (const yk of yKeys) init[yk] = 0;
      map.set(key, init);
    }
    const target = map.get(key)!;
    for (const yk of yKeys) {
      target[yk] = toNum(target[yk]) + toNum(row[yk]);
    }
  }
  const aggregated = Array.from(map.values()).slice(0, 25);

  if (kind === "pie") return <PieChart xKey={xKey} yKey={yKeys[0]} data={aggregated} fullRows={rows} compact={compact} />;
  return <CartesianChart kind={kind} xKey={xKey} yKeys={yKeys} data={aggregated} fullRows={rows} compact={compact} />;
}

function CartesianChart({
  kind,
  xKey,
  yKeys,
  data,
  fullRows,
  compact,
}: {
  kind: "bar" | "line";
  xKey: string;
  yKeys: string[];
  data: Record<string, unknown>[];
  fullRows?: Record<string, unknown>[];
  compact?: boolean;
}) {
  // A shorter box and a tighter x-axis gutter, so a dashboard card takes far
  // less vertical space while the plot itself stays legible.
  const W = 720;
  const H = compact ? 210 : 320;
  const padL = compact ? 46 : 56;
  const padR = 16;
  const padT = compact ? 16 : 26;
  const padB = compact ? 46 : 64;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const max = Math.max(1, ...data.flatMap((d) => yKeys.map((k) => toNum(d[k]))));
  const niceMax = niceCeil(max);
  const y = (v: number) => padT + plotH - (v / niceMax) * plotH;
  const ticks = 4;

  const groupW = plotW / data.length;
  const x = (i: number) => padL + groupW * i + groupW / 2;

  const [hover, setHover] = useState<{ i: number; cx: number; cy: number } | null>(null);
  const [drillDownVal, setDrillDownVal] = useState<string | null>(null);

  const sourceRows = fullRows || data;
  const constantFilters = Object.keys(sourceRows[0] || {})
    .filter((k) => k !== xKey && !yKeys.includes(k) && /name|rep|contact|division|territory|status|product|source/i.test(k))
    .filter((k) => sourceRows.length >= 1 && sourceRows.every((r) => label(r[k]) === label(sourceRows[0][k]) && label(r[k]) !== "—" && label(r[k]) !== "null"))
    .map((k) => `${k.replace(/_/g, " ")}: ${label(sourceRows[0][k])}`);

  // Analytics for the primary metric
  const series0Vals = data.map((d) => toNum(d[yKeys[0]]));
  const total0 = series0Vals.reduce((s, v) => s + v, 0);
  const avg0 = total0 / (data.length || 1);
  const max0 = Math.max(-Infinity, ...series0Vals);
  const maxIdx0 = series0Vals.indexOf(max0);

  return (
    <div className="relative w-full overflow-x-auto" onMouseLeave={() => setHover(null)}>
      <div className="text-[11px] text-muted flex flex-wrap items-center justify-between gap-2 px-2 mb-1.5">
        {DRILL_DOWN_ENABLED && <span>💡 Click any bar/point to drill down into record details</span>}
        <div className="flex items-center gap-1.5 ml-auto">
          {constantFilters.slice(0, 2).map((cf, idx) => (
            <span key={idx} className="px-2 py-0.5 rounded bg-accent/10 border border-accent/20 text-accent font-medium">
              {cf}
            </span>
          ))}
          {drillDownVal && <span className="px-2 py-0.5 rounded bg-accent text-white font-medium">Filtered: {drillDownVal}</span>}
        </div>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className={`w-full ${compact ? "min-w-[300px]" : "min-w-[520px]"}`}
        role="img"
        onMouseLeave={() => setHover(null)}
      >
        <defs>
          {PALETTE.map((col, idx) => (
            <linearGradient key={idx} id={`grad-${idx}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={col} stopOpacity="1" />
              <stop offset="100%" stopColor={col} stopOpacity="0.65" />
            </linearGradient>
          ))}
        </defs>

        {/* y grid + labels */}
        {Array.from({ length: ticks + 1 }, (_, t) => {
          const v = (niceMax / ticks) * t;
          const yy = y(v);
          return (
            <g key={t}>
              <line x1={padL} y1={yy} x2={W - padR} y2={yy} stroke="var(--border)" strokeOpacity="0.6" />
              <text x={padL - 8} y={yy + 4} textAnchor="end" fontSize="11" fill="#9ca3af">
                {fmt(v)}
              </text>
            </g>
          );
        })}

        {/* hover guide line */}
        {hover && (
          <line x1={x(hover.i)} x2={x(hover.i)} y1={padT} y2={padT + plotH} stroke="#cbd5e1" strokeDasharray="3 3" />
        )}

        {kind === "bar"
          ? data.map((d, i) => {
              const bw = (groupW * 0.7) / yKeys.length;
              const start = x(i) - (bw * yKeys.length) / 2;
              const dim = (hover !== null && hover.i !== i) || (drillDownVal !== null && label(d[xKey]) !== drillDownVal);
              return (
                <g key={i} style={{ opacity: dim ? 0.35 : 1, transition: "opacity 0.15s" }}>
                  {yKeys.map((k, j) => {
                    const v = toNum(d[k]);
                    const yy = y(v);
                    return (
                      <g key={k}>
                        <rect
                          x={start + j * bw}
                          y={yy}
                          width={Math.max(1, bw - 2)}
                          height={padT + plotH - yy}
                          fill={`url(#grad-${j % PALETTE.length})`}
                          rx={2}
                        />
                        {j === 0 && i === maxIdx0 && max0 > 0 && (
                          <g>
                            <rect
                              x={start + j * bw - 4}
                              y={Math.max(padT - 16, yy - 18)}
                              width={Math.max(26, bw + 8)}
                              height={14}
                              rx={3}
                              fill="#0ca678"
                            />
                            <text
                              x={start + j * bw + Math.max(1, bw - 2) / 2}
                              y={Math.max(padT - 16, yy - 18) + 10}
                              textAnchor="middle"
                              fontSize="9"
                              fontWeight="bold"
                              fill="#ffffff"
                            >
                              ★ {fmt(max0)}
                            </text>
                          </g>
                        )}
                      </g>
                    );
                  })}
                </g>
              );
            })
          : yKeys.map((k, j) => {
              const pts = data.map((d, i) => `${x(i)},${y(toNum(d[k]))}`).join(" ");
              return (
                <g key={k}>
                  <polyline
                    points={pts}
                    fill="none"
                    stroke={PALETTE[j % PALETTE.length]}
                    strokeWidth={2}
                  />
                  {data.map((d, i) => {
                    const dim = drillDownVal !== null && label(d[xKey]) !== drillDownVal;
                    return (
                      <circle
                        key={i}
                        cx={x(i)}
                        cy={y(toNum(d[k]))}
                        r={hover?.i === i ? 4.5 : 2.5}
                        fill={PALETTE[j % PALETTE.length]}
                        style={{ opacity: dim ? 0.35 : 1, transition: "all 0.15s" }}
                      />
                    );
                  })}
                </g>
              );
            })}

        {/* Average reference line */}
        {data.length > 1 && avg0 > 0 && y(avg0) > padT + 12 && y(avg0) < padT + plotH - 12 && (
          <g className="pointer-events-none">
            <line
              x1={padL}
              y1={y(avg0)}
              x2={W - padR - 72}
              y2={y(avg0)}
              stroke="#0ca678"
              strokeDasharray="4 4"
              strokeWidth="1.5"
              strokeOpacity="0.75"
            />
            <rect
              x={W - padR - 68}
              y={y(avg0) - 9}
              width={66}
              height={16}
              rx={8}
              fill="var(--surface)"
              stroke="#0ca678"
              strokeWidth="1"
            />
            <text
              x={W - padR - 35}
              y={y(avg0) + 3}
              textAnchor="middle"
              fontSize="9.5"
              fontWeight="700"
              fill="#0ca678"
            >
              AVG {fmt(avg0)}
            </text>
          </g>
        )}

        {/* x labels */}
        {data.map((d, i) => (
          <text
            key={i}
            x={x(i)}
            y={H - padB + 16}
            textAnchor="end"
            fontSize="10"
            fill="#6b7280"
            transform={`rotate(-35 ${x(i)} ${H - padB + 16})`}
          >
            {truncate(label(d[xKey]), 16)}
          </text>
        ))}

        {/* x-axis title */}
        <text x={padL + plotW / 2} y={H - 4} textAnchor="middle" fontSize="11" fill="#9ca3af">
          {xKey}
        </text>

        {/* transparent hit areas per column drive the tooltip & click to drill down */}
        {data.map((d, i) => (
          <rect
            key={`hit-${i}`}
            x={padL + groupW * i}
            y={padT}
            width={groupW}
            height={plotH}
            fill="transparent"
            className={DRILL_DOWN_ENABLED ? "cursor-pointer" : undefined}
            onMouseMove={(e) => setHover({ i, cx: e.clientX, cy: e.clientY })}
            onClick={
              DRILL_DOWN_ENABLED
                ? () => setDrillDownVal((old) => (old === label(d[xKey]) ? null : label(d[xKey])))
                : undefined
            }
          />
        ))}
      </svg>

      {yKeys.length > 1 ? (
        <Legend keys={yKeys} />
      ) : (
        <div className="text-xs text-muted px-2 mt-1">{yKeys[0]}</div>
      )}

      {/* drillDownVal && (
        <div className="w-full" onMouseEnter={() => setHover(null)} onMouseMove={() => setHover(null)}>
          <DrillDownDrawer
            data={fullRows || data}
            xKey={xKey}
            yKeys={yKeys}
            selectedVal={drillDownVal}
            onClose={() => setDrillDownVal(null)}
          />
        </div>
      ) - Hidden per client request */}

      {hover && <ChartTooltip d={data[hover.i]} allData={data} xKey={xKey} yKeys={yKeys} cx={hover.cx} cy={hover.cy} />}
    </div>
  );
}

function ChartTooltip({
  d,
  allData,
  xKey,
  yKeys,
  cx,
  cy,
}: {
  d: Record<string, unknown>;
  allData: Record<string, unknown>[];
  xKey: string;
  yKeys: string[];
  cx: number;
  cy: number;
}) {
  return (
    <div
      className="pointer-events-none fixed z-50 -translate-x-1/2 -translate-y-full rounded-lg border border-border bg-surface shadow-xl px-3 py-2 text-xs min-w-[150px]"
      style={{ left: cx, top: cy - 12 }}
    >
      <div className="font-semibold mb-1.5 pb-1 border-b border-border/60 truncate text-foreground">{label(d[xKey])}</div>
      {yKeys.map((k, j) => {
        const val = toNum(d[k]);
        const sum = allData.reduce((s, row) => s + toNum(row[k]), 0);
        const avg = sum / (allData.length || 1);
        const pct = sum > 0 ? ((val / sum) * 100).toFixed(1) : "0";
        const diffAvg = avg > 0 ? (((val - avg) / avg) * 100).toFixed(0) : "0";
        const isAbove = val >= avg;
        return (
          <div key={k} className="mt-1 pt-1 border-t border-border/40 first:mt-0 first:pt-0 first:border-0">
            <div className="flex items-center gap-1.5">
              <span className="inline-block w-2.5 h-2.5 rounded-sm shadow-sm" style={{ background: PALETTE[j % PALETTE.length] }} />
              <span className="text-muted font-medium">{k}</span>
              <span className="ml-auto font-bold text-foreground">{fmt(val)}</span>
            </div>
            {allData.length > 1 && (
              <div className="flex items-center justify-between text-[10px] text-muted mt-0.5 pl-4">
                <span>{pct}% of total</span>
                <span className={isAbove ? "text-[#0ca678] font-medium" : "text-[#e03131]"}>
                  {isAbove ? "▲" : "▼"} {isAbove ? `+${diffAvg}%` : `${diffAvg}%`} vs avg
                </span>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function PieChart({
  xKey,
  yKey,
  data,
  fullRows,
  compact,
}: {
  xKey: string;
  yKey: string;
  data: Record<string, unknown>[];
  fullRows?: Record<string, unknown>[];
  compact?: boolean;
}) {
  const [drillVal, setDrillVal] = useState<string | null>(null);
  const slices = data
    .map((d) => ({ name: label(d[xKey]), value: toNum(d[yKey]) }))
    .filter((s) => s.value > 0);
  const total = slices.reduce((s, slice) => s + slice.value, 0);

  if (total <= 0 || slices.length === 0) return null;

  const constantFilters = Object.keys(data[0] || {})
    .filter((k) => k !== xKey && k !== yKey && /name|rep|contact|division|territory|status|product|source/i.test(k))
    .filter((k) => data.length >= 1 && data.every((r) => label(r[k]) === label(data[0][k]) && label(r[k]) !== "—" && label(r[k]) !== "null"))
    .map((k) => `${k.replace(/_/g, " ")}: ${label(data[0][k])}`);

  let acc = 0;
  const angles = slices.map((slice) => {
    const start = (acc / total) * Math.PI * 2 - Math.PI / 2;
    acc += slice.value;
    const end = (acc / total) * Math.PI * 2 - Math.PI / 2;
    return { ...slice, start, end };
  });

  const r = compact ? 70 : 85;
  const cx = 130;
  const cy = compact ? 85 : 100;
  const svgH = compact ? 170 : 200;

  return (
    <div className="w-full flex flex-col items-center">
      <div className="text-[11px] text-muted flex flex-wrap items-center justify-between gap-2 px-2 mb-1.5 w-full">
        {DRILL_DOWN_ENABLED && <span>💡 Click any slice to drill down into record details</span>}
        <div className="flex items-center gap-1.5 ml-auto">
          {constantFilters.slice(0, 2).map((cf, idx) => (
            <span key={idx} className="px-2 py-0.5 rounded bg-accent/10 border border-accent/20 text-accent font-medium">
              {cf}
            </span>
          ))}
          {drillVal && <span className="px-2 py-0.5 rounded bg-accent text-white font-medium">Filtered: {drillVal}</span>}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-6 w-full">
        <svg viewBox={`0 0 260 ${svgH}`} className="w-64 h-auto shrink-0 drop-shadow-md">
          {angles.map((a, j) => {
            const x1 = cx + r * Math.cos(a.start);
            const y1 = cy + r * Math.sin(a.start);
            const x2 = cx + r * Math.cos(a.end);
            const y2 = cy + r * Math.sin(a.end);
            const large = a.end - a.start > Math.PI ? 1 : 0;
            const path =
              angles.length === 1
                ? `M ${cx - r} ${cy} a ${r} ${r} 0 1 0 ${r * 2} 0 a ${r} ${r} 0 1 0 -${r * 2} 0`
                : `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`;
            const isSel = drillVal === a.name;
            return (
              <path
                key={a.name}
                d={path}
                fill={PALETTE[j % PALETTE.length]}
                opacity={drillVal && !isSel ? 0.35 : 1}
                stroke="var(--surface)"
                strokeWidth={isSel ? "3" : "1.5"}
                className={`transition-all duration-200 hover:opacity-90 ${DRILL_DOWN_ENABLED ? "cursor-pointer" : ""}`}
                onClick={DRILL_DOWN_ENABLED ? () => setDrillVal((old) => (old === a.name ? null : a.name)) : undefined}
              >
                <title>
                  {`${a.name}: ${fmt(a.value)} (${((a.value / total) * 100).toFixed(1)}%)`}
                  {DRILL_DOWN_ENABLED ? " — Click to drill down" : ""}
                </title>
              </path>
            );
          })}
          <circle cx={cx} cy={cy} r={r * 0.55} fill="var(--surface)" className="drop-shadow-inner" />
          <text x={cx} y={cy - 4} textAnchor="middle" fontSize="13" fontWeight="bold" fill="var(--foreground)" className="font-mono">
            {fmt(total)}
          </text>
          <text x={cx} y={cy + 12} textAnchor="middle" fontSize="9" fontWeight="600" fill="#9ca3af" letterSpacing="0.05em">
            TOTAL
          </text>
        </svg>

        <ul className="space-y-1.5 max-h-48 overflow-y-auto pr-2 text-xs flex-1 min-w-[160px]">
          {angles.map((a, j) => {
            const pct = ((a.value / total) * 100).toFixed(1);
            const isSel = drillVal === a.name;
            return (
              <li
                key={a.name}
                onClick={DRILL_DOWN_ENABLED ? () => setDrillVal((old) => (old === a.name ? null : a.name)) : undefined}
                className={`flex items-center justify-between gap-2 py-1 px-2 rounded-lg transition-colors ${
                  DRILL_DOWN_ENABLED ? "cursor-pointer" : ""
                } ${
                  isSel ? "bg-accent-soft font-semibold text-foreground border border-accent/30" : "hover:bg-accent-soft/40 text-muted hover:text-foreground"
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <span
                    className="inline-block w-2.5 h-2.5 rounded-full shrink-0 shadow-2xs"
                    style={{ background: PALETTE[j % PALETTE.length] }}
                  />
                  <span className="truncate max-w-[130px]">{a.name}</span>
                </span>
                <span className="font-mono tabular-nums shrink-0 font-medium">
                  {fmt(a.value)} <span className="text-[10px] text-muted font-normal">({pct}%)</span>
                </span>
              </li>
            );
          })}
        </ul>
      </div>

      {/* drillVal && (
        <DrillDownDrawer
          data={fullRows || data}
          xKey={xKey}
          yKeys={[yKey]}
          selectedVal={drillVal}
          onClose={() => setDrillVal(null)}
        />
      ) - Hidden per client request */}
    </div>
  );
}

function DrillDownDrawer({
  data,
  xKey,
  yKeys,
  selectedVal,
  onClose,
}: {
  data: Record<string, unknown>[];
  xKey: string;
  yKeys: string[];
  selectedVal: string;
  onClose: () => void;
}) {
  const targetRows = data.filter((d) => label(d[xKey]) === selectedVal);
  const totalVal = data.reduce((s, r) => s + toNum(r[yKeys[0]]), 0);
  const selVal = targetRows.reduce((s, r) => s + toNum(r[yKeys[0]]), 0);
  const avgVal = totalVal / (data.length || 1);
  const pct = totalVal > 0 ? ((selVal / totalVal) * 100).toFixed(1) : "0.0";
  const diffAvg = avgVal > 0 ? (((selVal - avgVal) / avgVal) * 100).toFixed(1) : "0.0";
  const isAbove = selVal >= avgVal;
  const sorted = [...data].sort((a, b) => toNum(b[yKeys[0]]) - toNum(a[yKeys[0]]));
  const rank = sorted.findIndex((d) => label(d[xKey]) === selectedVal) + 1;

  const triggerChat = (promptText: string) => {
    window.dispatchEvent(new CustomEvent("set-chat-input", { detail: { text: promptText, autoSend: true } }));
  };

  return (
    <div className="mt-4 w-full rounded-2xl border border-accent/30 bg-gradient-to-b from-accent-soft/40 to-surface p-4 shadow-xl animate-in fade-in slide-in-from-top-2 duration-250">
      {/* Header */}
      <div className="flex items-center justify-between pb-3 mb-3 border-b border-border/60">
        <div className="flex items-center gap-2.5">
          <span className="inline-block w-3 h-3 rounded-full bg-accent animate-pulse shadow-[0_0_8px_var(--accent)]" />
          <span className="text-xs font-semibold text-muted uppercase tracking-wider">BI Deep Dive:</span>
          <span className="text-base font-bold text-foreground bg-accent/15 px-2.5 py-0.5 rounded-lg border border-accent/20">{selectedVal}</span>
          <span className="text-xs font-semibold text-muted bg-surface px-2 py-0.5 rounded border border-border">Rank #{rank} of {data.length}</span>
        </div>
        <button
          onClick={onClose}
          className="px-2.5 py-1 rounded-lg border border-border bg-surface text-xs font-medium text-muted hover:text-foreground hover:border-accent hover:shadow-sm transition-all"
        >
          Close ✕
        </button>
      </div>

      {/* KPI Cards Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-3.5">
        <div className="rounded-xl bg-surface/80 border border-border/80 p-3 shadow-2xs">
          <div className="text-[11px] font-medium text-muted">{yKeys[0]} Volume</div>
          <div className="text-lg font-bold font-mono text-foreground mt-0.5">{fmt(selVal)}</div>
          <div className="text-[10px] text-muted mt-0.5">Total across dataset: {fmt(totalVal)}</div>
        </div>
        <div className="rounded-xl bg-surface/80 border border-border/80 p-3 shadow-2xs">
          <div className="text-[11px] font-medium text-muted">Market Share</div>
          <div className="text-lg font-bold font-mono text-accent mt-0.5">{pct}%</div>
          <div className="w-full bg-border/40 rounded-full h-1.5 mt-1.5 overflow-hidden">
            <div className="bg-accent h-full rounded-full transition-all duration-500" style={{ width: `${Math.min(100, Number(pct))}%` }} />
          </div>
        </div>
        <div className="rounded-xl bg-surface/80 border border-border/80 p-3 shadow-2xs">
          <div className="text-[11px] font-medium text-muted">Vs. Benchmark Avg</div>
          <div className={`text-lg font-bold font-mono mt-0.5 flex items-center gap-1 ${isAbove ? "text-[#0ca678]" : "text-[#e03131]"}`}>
            {isAbove ? "▲" : "▼"} {isAbove ? `+${diffAvg}%` : `${diffAvg}%`}
          </div>
          <div className="text-[10px] text-muted mt-0.5">Average: {fmt(avgVal)}</div>
        </div>
      </div>

      {/* Multi-metric row breakdown */}
      <div className="mb-3.5 space-y-1.5 max-h-40 overflow-y-auto pr-1">
        {targetRows.map((row, idx) => {
          let rowTitle = label(row[xKey]);
          if (rowTitle === selectedVal || targetRows.length > 1) {
            const nameKeys = ["Opportunity_Name", "Deal_Name", "Customer_Name", "Contact_Name", "Account_Name", "Rep_Name", "Product_Name", "Name", "Title", "Opportunity_Id", "Deal_Id", "Contact_Id"];
            for (const k of nameKeys) {
              if (k in row && k !== xKey && label(row[k]) !== "—" && label(row[k]) !== "null" && label(row[k]) !== selectedVal) {
                rowTitle = `${k.replace(/_/g, " ")}: ${label(row[k])}`;
                break;
              }
            }
            if (rowTitle === selectedVal) {
              for (const [k, v] of Object.entries(row)) {
                if (k !== xKey && !yKeys.includes(k) && typeof v === "string" && v.trim() && v !== selectedVal && v !== "—" && v !== "null") {
                  rowTitle = `${k.replace(/_/g, " ")}: ${v}`;
                  break;
                }
              }
            }
            if (rowTitle === selectedVal) {
              rowTitle = `Record #${idx + 1}`;
            }
          }
          return (
            <div key={idx} className="flex flex-wrap items-center justify-between gap-3 py-2 px-3 rounded-xl bg-surface border border-border/60 shadow-2xs text-xs">
              <span className="font-semibold text-foreground">{rowTitle}</span>
              <div className="flex flex-wrap items-center gap-4 ml-auto font-mono">
                {yKeys.map((k) => (
                  <span key={k} className="text-muted">
                    {k}: <strong className="text-foreground">{fmt(toNum(row[k]))}</strong>
                  </span>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      {/* AI Deep Dive Action Bar - Hidden for now per client request */}
      {/* <div className="rounded-xl bg-gradient-to-r from-accent/15 via-accent/5 to-transparent border border-accent/30 p-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs">
          <span className="font-medium text-foreground">Want deeper root-cause insights or underlying transaction breakdown for <strong className="text-accent">{selectedVal}</strong>?</span>
        </div>
        <div className="flex items-center gap-1.5 ml-auto">
          <button
            onClick={() => triggerChat(`Analyze why ${selectedVal} is performing ${isAbove ? "above" : "below"} average (${isAbove ? "+" : ""}${diffAvg}%) and show underlying deal breakdown`)}
            title={`AI Deep Dive on ${selectedVal}`}
            className="w-8 h-8 rounded-full bg-accent text-white grid place-items-center shadow-xs shrink-0 hover:bg-accent/80 transition-colors"
          >
            <span className="text-sm leading-none">✨</span>
          </button>
        </div>
      </div> */}
    </div>
  );
}

function Legend({ keys }: { keys: string[] }) {
  return (
    <div className="flex flex-wrap gap-3 mt-2 px-2">
      {keys.map((k, j) => (
        <span key={k} className="flex items-center gap-1.5 text-xs text-muted">
          <span
            className="inline-block w-3 h-3 rounded-sm"
            style={{ background: PALETTE[j % PALETTE.length] }}
          />
          {k}
        </span>
      ))}
    </div>
  );
}

function niceCeil(v: number): number {
  if (v <= 0) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(v)));
  const norm = v / mag;
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  return step * mag;
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}
