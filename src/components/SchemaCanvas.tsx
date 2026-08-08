"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { SchemaColumn, SchemaForeignKey, SchemaTable } from "@/lib/schema-compare";

/** Details emitted to the parent for rendering in the sidebar. */
export type SchemaTableDetail = {
  name: string;
  description: string;
  help: string;
  rowCount: number | null;
  columns: SchemaColumn[];
  references: SchemaForeignKey[];
  referencedBy: string[];
};

const CARD_W = 216;
const HEADER_H = 30;
const ROW_H = 18;

// Hand-tuned layout for the normalized Supabase model; unknown tables fall back to a grid.
const LAYOUT: Record<string, [number, number]> = {
  opportunity: [40, 40],
  commission: [320, 150],
  payment: [320, 470],
  contact: [600, 40],
  contact_plan: [600, 210],
  plan_header: [600, 380],
  application_metadata: [600, 520],
  commission_type: [880, 40],
  commission_rule: [880, 190],
  commission_rule_trigger: [880, 340],
  commission_reductions: [880, 500],
  payment_type: [1160, 470],
  payment_status: [1160, 640],
  commissions: [120, 80],
};

type Box = { x: number; y: number; w: number; h: number };

export function SchemaCanvas({
  onSelect,
  tables: tablesProp,
  maxCols = Infinity,
}: {
  onSelect?: (d: SchemaTableDetail | null) => void;
  /** When provided, render these instead of fetching /api/schema. */
  tables?: SchemaTable[];
  /** Cap columns shown per card (big source tables); full list still in the sidebar. */
  maxCols?: number;
}) {
  const [tables, setTables] = useState<SchemaTable[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pos, setPos] = useState<Record<string, { x: number; y: number }>>({});
  const [view, setView] = useState({ tx: 40, ty: 40, scale: 0.8 });
  const [selected, setSelected] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const containerRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    mode: "pan" | "node";
    node?: string;
    startX: number;
    startY: number;
    origTx: number;
    origTy: number;
    origX: number;
    origY: number;
  } | null>(null);

  const shownCols = useCallback(
    (t: SchemaTable) => (expanded.has(t.name) ? t.columns.length : Math.min(t.columns.length, maxCols)),
    [maxCols, expanded]
  );
  const truncatable = useCallback((t: SchemaTable) => t.columns.length > maxCols, [maxCols]);
  const cardHeight = useCallback(
    (t: SchemaTable) => HEADER_H + shownCols(t) * ROW_H + (truncatable(t) ? ROW_H : 0) + 8,
    [shownCols, truncatable]
  );

  const toggleExpand = useCallback((name: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }, []);

  const layoutFor = useCallback((t: SchemaTable[]) => {
    const p: Record<string, { x: number; y: number }> = {};
    let gx = 40,
      gy = 40;
    for (const tbl of t) {
      if (LAYOUT[tbl.name]) {
        p[tbl.name] = { x: LAYOUT[tbl.name][0], y: LAYOUT[tbl.name][1] };
      } else {
        p[tbl.name] = { x: gx, y: gy };
        gy += 300;
        if (gy > 900) {
          gy = 40;
          gx += 260;
        }
      }
    }
    setPos(p);
  }, []);

  // Source: prop (V2.1 static) or live API.
  useEffect(() => {
    setSelected(null);
    onSelect?.(null);
    if (tablesProp) {
      setError(null);
      setTables(tablesProp);
      layoutFor(tablesProp);
      return;
    }
    fetch("/api/schema")
      .then((r) => r.json())
      .then((d) => {
        if (d.error) throw new Error(d.error);
        const t: SchemaTable[] = d.tables;
        setTables(t);
        layoutFor(t);
      })
      .catch((e) => setError(String(e.message ?? e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tablesProp, layoutFor]);

  const boxOf = useCallback(
    (t: SchemaTable): Box => ({ x: pos[t.name]?.x ?? 0, y: pos[t.name]?.y ?? 0, w: CARD_W, h: cardHeight(t) }),
    [pos, cardHeight]
  );

  const fitView = useCallback(() => {
    const el = containerRef.current;
    if (!el || tables.length === 0) return;
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const t of tables) {
      const b = boxOf(t);
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.w);
      maxY = Math.max(maxY, b.y + b.h);
    }
    const pad = 60;
    const w = maxX - minX + pad * 2;
    const h = maxY - minY + pad * 2;
    const scale = Math.min(el.clientWidth / w, el.clientHeight / h, 1.2);
    setView({
      scale,
      tx: (el.clientWidth - w * scale) / 2 - (minX - pad) * scale,
      ty: (el.clientHeight - h * scale) / 2 - (minY - pad) * scale,
    });
  }, [tables, boxOf]);

  // fit once positions are ready
  useEffect(() => {
    if (tables.length && Object.keys(pos).length) {
      const id = requestAnimationFrame(fitView);
      return () => cancelAnimationFrame(id);
    }
  }, [tables.length, pos, fitView]);

  // non-passive wheel zoom (anchored at cursor)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      setView((v) => {
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        const scale = Math.min(2.5, Math.max(0.2, v.scale * factor));
        const k = scale / v.scale;
        return { scale, tx: cx - (cx - v.tx) * k, ty: cy - (cy - v.ty) * k };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // global drag handlers (pan + node move)
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const d = drag.current;
      if (!d) return;
      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      if (d.mode === "pan") {
        setView((v) => ({ ...v, tx: d.origTx + dx, ty: d.origTy + dy }));
      } else if (d.node) {
        setPos((p) => ({ ...p, [d.node!]: { x: d.origX + dx / view.scale, y: d.origY + dy / view.scale } }));
      }
    };
    const onUp = () => (drag.current = null);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [view.scale]);

  const startPan = (e: React.MouseEvent) => {
    drag.current = { mode: "pan", startX: e.clientX, startY: e.clientY, origTx: view.tx, origTy: view.ty, origX: 0, origY: 0 };
  };
  const startNode = (e: React.MouseEvent, name: string) => {
    e.stopPropagation();
    drag.current = {
      mode: "node",
      node: name,
      startX: e.clientX,
      startY: e.clientY,
      origTx: view.tx,
      origTy: view.ty,
      origX: pos[name]?.x ?? 0,
      origY: pos[name]?.y ?? 0,
    };
  };

  const zoom = (factor: number) => {
    const el = containerRef.current;
    if (!el) return;
    const cx = el.clientWidth / 2;
    const cy = el.clientHeight / 2;
    setView((v) => {
      const scale = Math.min(2.5, Math.max(0.2, v.scale * factor));
      const k = scale / v.scale;
      return { scale, tx: cx - (cx - v.tx) * k, ty: cy - (cy - v.ty) * k };
    });
  };

  if (error) {
    return <div className="m-5 rounded-lg border border-red-200 bg-red-50 text-red-700 text-sm px-4 py-3">{error}</div>;
  }

  const byName: Record<string, SchemaTable> = Object.fromEntries(tables.map((t) => [t.name, t]));
  const fkColsOf = (t: SchemaTable) => new Set(t.foreignKeys.map((f) => f.from));

  // edges (child → parent)
  const edges: { x1: number; y1: number; x2: number; y2: number; key: string }[] = [];
  for (const t of tables) {
    const cb = boxOf(t);
    for (const fk of t.foreignKeys) {
      const parent = byName[fk.table];
      if (!parent || !pos[parent.name]) continue;
      const pb = boxOf(parent);
      const a = edgePoint(cb, center(pb));
      const b = edgePoint(pb, center(cb));
      edges.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, key: `${t.name}.${fk.from}->${fk.table}` });
    }
  }

  return (
    <div className="relative w-full h-full overflow-hidden bg-[#f5f6f8]" ref={containerRef} onMouseDown={startPan}>
      <div
        className="absolute top-0 left-0 will-change-transform"
        style={{ transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.scale})`, transformOrigin: "0 0" }}
      >
        <svg className="absolute top-0 left-0 overflow-visible" style={{ width: 1, height: 1, pointerEvents: "none" }}>
          <defs>
            <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0L10 5L0 10z" fill="#c0563a" />
            </marker>
          </defs>
          {edges.map((e) => (
            <line key={e.key} x1={e.x1} y1={e.y1} x2={e.x2} y2={e.y2} stroke="#e0855f" strokeWidth={1.5} markerEnd="url(#arrow)" />
          ))}
        </svg>

        {tables.map((t) => {
          const b = boxOf(t);
          const fkCols = fkColsOf(t);
          const isSel = selected === t.name;
          const isExp = expanded.has(t.name);
          const hidden = t.columns.length - shownCols(t);
          return (
            <div
              key={t.name}
              className={`absolute rounded-lg border bg-white shadow-sm select-none ${isSel ? "border-accent ring-2 ring-accent/30" : "border-border"}`}
              style={{ left: b.x, top: b.y, width: CARD_W, zIndex: isExp || isSel ? 10 : 1 }}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => {
                setSelected(t.name);
                onSelect?.({
                  name: t.name,
                  description: t.description,
                  help: t.help,
                  rowCount: t.rowCount,
                  columns: t.columns,
                  references: t.foreignKeys,
                  referencedBy: tables
                    .filter((x) => x.foreignKeys.some((f) => f.table === t.name))
                    .map((x) => x.name),
                });
              }}
            >
              <div
                className="flex items-center justify-between rounded-t-lg bg-accent px-2.5 text-white cursor-grab active:cursor-grabbing"
                style={{ height: HEADER_H }}
                onMouseDown={(e) => startNode(e, t.name)}
              >
                <span className="font-mono text-[12px] font-semibold truncate">{t.name}</span>
                <span className="text-[10px] text-white/70">
                  {t.rowCount != null ? t.rowCount.toLocaleString() : `${t.columns.length} cols`}
                </span>
              </div>
              <div className="py-1">
                {t.columns.slice(0, shownCols(t)).map((c) => (
                  <div key={c.name} className="flex items-center justify-between px-2.5 text-[11px] leading-[18px]">
                    <span className={`truncate ${c.pk ? "font-semibold text-foreground" : fkCols.has(c.name) ? "text-accent" : "text-foreground/80"}`}>
                      {c.pk ? "🔑 " : fkCols.has(c.name) ? "↗ " : ""}
                      {c.name}
                    </span>
                    <span className="text-muted ml-2 shrink-0">{c.type || "TEXT"}</span>
                  </div>
                ))}
                {truncatable(t) && (
                  <button
                    className="w-full text-left px-2.5 text-[11px] leading-[18px] text-accent hover:underline cursor-pointer"
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleExpand(t.name);
                    }}
                  >
                    {isExp ? "− show fewer" : `+${hidden} more columns…`}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* controls */}
      <div className="absolute bottom-4 right-4 flex flex-col gap-1.5" onMouseDown={(e) => e.stopPropagation()}>
        <CanvasBtn onClick={() => zoom(1.2)} label="+" />
        <CanvasBtn onClick={() => zoom(1 / 1.2)} label="−" />
        <CanvasBtn onClick={fitView} label="⤢" title="Fit to view" />
      </div>

      {/* help / legend */}
      <div className="absolute top-3 left-3 rounded-lg bg-white/85 backdrop-blur border border-border px-3 py-2 text-[11px] text-muted pointer-events-none">
        Drag to pan · scroll to zoom · drag a header to move · click “+ more” to expand columns · click a table for full details
        <div className="mt-1 flex gap-3">
          <span>🔑 primary key</span>
          <span className="text-accent">↗ foreign key</span>
        </div>
      </div>
    </div>
  );
}

function center(b: Box) {
  return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
}

// Point where the line from box center toward `t` crosses the box border.
function edgePoint(b: Box, t: { x: number; y: number }) {
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const dx = t.x - cx;
  const dy = t.y - cy;
  if (dx === 0 && dy === 0) return { x: cx, y: cy };
  const sx = dx !== 0 ? b.w / 2 / Math.abs(dx) : Infinity;
  const sy = dy !== 0 ? b.h / 2 / Math.abs(dy) : Infinity;
  const s = Math.min(sx, sy);
  return { x: cx + dx * s, y: cy + dy * s };
}

function CanvasBtn({ onClick, label, title }: { onClick: () => void; label: string; title?: string }) {
  return (
    <button
      onClick={onClick}
      title={title}
      className="grid place-items-center w-9 h-9 rounded-lg border border-border bg-white text-lg shadow-sm hover:border-accent hover:text-accent transition-colors"
    >
      {label}
    </button>
  );
}
