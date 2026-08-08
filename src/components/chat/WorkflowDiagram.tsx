"use client";

import { useCallback, useEffect, useRef, useState } from "react";

// ---- flowchart layout (virtual canvas 960 x 880) ----------------------------
type Node = { x: number; y: number; w: number; h: number; lines: string[]; pill?: boolean };

const N: Record<string, Node> = {
  q: { x: 515, y: 24, w: 130, h: 46, lines: ["Your question"], pill: true },
  route: { x: 495, y: 118, w: 175, h: 68, lines: ["Routing Agent —", "understands what", "you're asking"] },
  schema: { x: 318, y: 244, w: 168, h: 58, lines: ["Schema Agent —", "finds the right tables"] },
  // V7: the details are worked out and shown BEFORE any SQL is written — the
  // SQL agent no longer asks anything.
  assume: { x: 300, y: 322, w: 208, h: 56, lines: ["Assumption Agent — fills the", "gaps, you confirm or edit"] },
  sql: { x: 312, y: 400, w: 186, h: 66, lines: ["SQL Agent —", "writes the query"] },
  valid: { x: 318, y: 580, w: 172, h: 58, lines: ["Validation Agent —", "checks the query is safe"] },
  query: { x: 318, y: 692, w: 172, h: 58, lines: ["Query Agent —", "runs it on the database"] },
  chart: { x: 200, y: 812, w: 168, h: 70, lines: ["Chart Agent —", "picks the best", "visual"] },
  summary: { x: 440, y: 812, w: 168, h: 70, lines: ["Summary Agent —", "writes the answer"] },
  reply: { x: 742, y: 812, w: 132, h: 48, lines: ["Replies directly"] },
  answer: { x: 438, y: 924, w: 124, h: 40, lines: ["Your answer"], pill: true },
};

const top = (n: Node) => ({ x: n.x + n.w / 2, y: n.y });
const bottom = (n: Node) => ({ x: n.x + n.w / 2, y: n.y + n.h });
const right = (n: Node) => ({ x: n.x + n.w, y: n.y + n.h / 2 });

const CANVAS_W = 960;
const CANVAS_H = 1000;

// The Assumption Agent is the V7 behaviour (work the details out, show them,
// confirm or edit) — tinted faint orange so the new step stands out.
const HIGHLIGHT = new Set(["assume"]);

export function WorkflowButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="fixed bottom-28 right-5 z-30 flex items-center gap-1.5 rounded-full border border-border bg-surface px-3.5 py-2 text-sm font-medium shadow-md hover:border-accent hover:text-accent transition-colors"
        title="See how the agents work"
      >
        <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="3" width="7" height="7" rx="1" />
          <rect x="14" y="14" width="7" height="7" rx="1" />
          <path d="M14 7h4a2 2 0 012 2v2M10 17H6a2 2 0 01-2-2v-2" />
        </svg>
        Workflow
      </button>
      {open && <WorkflowModal onClose={() => setOpen(false)} />}
    </>
  );
}

function WorkflowModal({ onClose }: { onClose: () => void }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ tx: 0, ty: 0, scale: 0.9 });
  const [step, setStep] = useState(-1); // -1 = stopped; 0..N walks the pipeline
  const playing = step >= 0;
  const pan = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null);

  // Advance one step at a time; loop back to the start.
  useEffect(() => {
    if (step < 0) return;
    const id = setTimeout(() => setStep((s) => (s + 1) % STEPS.length), STEP_MS);
    return () => clearTimeout(id);
  }, [step]);

  const fit = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const pad = 40;
    const scale = Math.min((el.clientWidth - pad) / CANVAS_W, (el.clientHeight - pad) / CANVAS_H);
    setView({ scale, tx: (el.clientWidth - CANVAS_W * scale) / 2, ty: (el.clientHeight - CANVAS_H * scale) / 2 });
  }, []);

  useEffect(() => {
    const id = requestAnimationFrame(fit);
    return () => cancelAnimationFrame(id);
  }, [fit]);

  // wheel zoom (non-passive)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      setView((v) => {
        const scale = Math.min(2.5, Math.max(0.3, v.scale * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
        const k = scale / v.scale;
        return { scale, tx: cx - (cx - v.tx) * k, ty: cy - (cy - v.ty) * k };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const onDown = (e: React.MouseEvent) => {
    pan.current = { x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty };
  };
  useEffect(() => {
    const move = (e: MouseEvent) => {
      const p = pan.current;
      if (!p) return;
      setView((v) => ({ ...v, tx: p.tx + (e.clientX - p.x), ty: p.ty + (e.clientY - p.y) }));
    };
    const up = () => (pan.current = null);
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  }, []);

  const zoom = (f: number) => {
    const el = containerRef.current;
    if (!el) return;
    const cx = el.clientWidth / 2;
    const cy = el.clientHeight / 2;
    setView((v) => {
      const scale = Math.min(2.5, Math.max(0.3, v.scale * f));
      const k = scale / v.scale;
      return { scale, tx: cx - (cx - v.tx) * k, ty: cy - (cy - v.ty) * k };
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black/40 backdrop-blur-sm" onMouseDown={onClose}>
      <div className="m-auto flex h-[85vh] w-[92vw] max-w-5xl flex-col overflow-hidden rounded-2xl border border-border bg-white shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
          <div>
            <h2 className="font-semibold">Agent Workflow</h2>
            <p className="text-xs text-muted">How your question becomes an answer · drag to pan, scroll to zoom</p>
          </div>
          <button onClick={onClose} className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-background hover:text-foreground">
            ✕
          </button>
        </div>

        <div ref={containerRef} className="relative flex-1 overflow-hidden bg-[#fbfbfa] cursor-grab active:cursor-grabbing" onMouseDown={onDown}>
          <div className="absolute top-0 left-0 origin-top-left" style={{ transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.scale})` }}>
            <FlowchartSvg step={step} />
          </div>
          <div className="absolute bottom-4 right-4 flex flex-col gap-1.5" onMouseDown={(e) => e.stopPropagation()}>
            <button
              onClick={() => setStep((s) => (s >= 0 ? -1 : 0))}
              title={playing ? "Stop animation" : "Start animation"}
              className={`grid h-9 w-9 place-items-center rounded-lg border shadow-sm transition-colors ${
                playing ? "border-accent bg-accent text-white" : "border-border bg-white hover:border-accent hover:text-accent"
              }`}
            >
              {playing ? (
                <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="currentColor">
                  <rect x="6" y="5" width="4" height="14" rx="1" />
                  <rect x="14" y="5" width="4" height="14" rx="1" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" className="w-4 h-4" fill="currentColor">
                  <path d="M7 5l12 7-12 7z" />
                </svg>
              )}
            </button>
            <div className="h-px bg-border my-0.5" />
            <CanvasBtn onClick={() => zoom(1.2)} label="+" />
            <CanvasBtn onClick={() => zoom(1 / 1.2)} label="−" />
            <CanvasBtn onClick={fit} label="⤢" />
          </div>
        </div>
      </div>
    </div>
  );
}

type Pt = { x: number; y: number };
type EdgeSpec = {
  id: string;
  from: Pt;
  to: Pt;
  dashed?: boolean;
  curve?: boolean;
  curveRight?: boolean;
  curveLeft?: boolean;
  label?: string;
  labelAt?: Pt;
  delay: number; // staggers the flow into a top-to-bottom cascade
};

const EDGES: EdgeSpec[] = [
  { id: "q-route", from: bottom(N.q), to: top(N.route), delay: 0 },
  { id: "route-schema", from: { x: N.route.x + 36, y: N.route.y + N.route.h }, to: top(N.schema), curve: true, label: "needs data", labelAt: { x: 392, y: 222 }, delay: 1 },
  { id: "route-reply", from: right(N.route), to: top(N.reply), curve: true, label: "just chatting", labelAt: { x: 792, y: 520 }, delay: 1 },
  { id: "schema-assume", from: bottom(N.schema), to: top(N.assume), delay: 2 },
  // Self-loop: anything the Assumption Agent can't settle on its own is asked
  // here — before the SQL agent runs, not inside it.
  { id: "assume-clarify", from: { x: N.assume.x, y: N.assume.y + 14 }, to: { x: N.assume.x, y: N.assume.y + N.assume.h - 14 }, dashed: true, curveLeft: true, label: "asks only if unclear", labelAt: { x: 168, y: 350 }, delay: 3 },
  { id: "assume-sql", from: bottom(N.assume), to: top(N.sql), delay: 3 },
  { id: "sql-valid", from: bottom(N.sql), to: top(N.valid), delay: 4 },
  { id: "valid-query", from: bottom(N.valid), to: top(N.query), delay: 5 },
  { id: "query-chart", from: bottom(N.query), to: top(N.chart), curve: true, delay: 6 },
  { id: "query-summary", from: bottom(N.query), to: top(N.summary), delay: 6 },
  { id: "chart-answer", from: bottom(N.chart), to: { x: N.answer.x + 30, y: N.answer.y }, curve: true, delay: 7 },
  { id: "summary-answer", from: bottom(N.summary), to: top(N.answer), delay: 7 },
  { id: "reply-answer", from: bottom(N.reply), to: { x: N.answer.x + N.answer.w, y: N.answer.y + N.answer.h / 2 }, curve: true, delay: 5 },
  { id: "sql-schema", from: { x: N.sql.x + N.sql.w, y: N.sql.y + 14 }, to: { x: N.schema.x + N.schema.w, y: N.schema.y + N.schema.h - 12 }, dashed: true, curveRight: true, label: "needs more tables", labelAt: { x: 632, y: 332 }, delay: 4 },
  { id: "valid-sql", from: right(N.valid), to: { x: N.sql.x + N.sql.w, y: N.sql.y + N.sql.h - 12 }, dashed: true, curveRight: true, label: "needs a tweak", labelAt: { x: 620, y: 552 }, delay: 5 },
];

function pathD(e: EdgeSpec): string {
  if (e.curveRight) {
    const b = Math.max(e.from.x, e.to.x) + 70;
    return `M ${e.from.x} ${e.from.y} C ${b} ${e.from.y}, ${b} ${e.to.y}, ${e.to.x} ${e.to.y}`;
  }
  if (e.curveLeft) {
    const b = Math.min(e.from.x, e.to.x) - 70;
    return `M ${e.from.x} ${e.from.y} C ${b} ${e.from.y}, ${b} ${e.to.y}, ${e.to.x} ${e.to.y}`;
  }
  if (e.curve) {
    const my = (e.from.y + e.to.y) / 2;
    return `M ${e.from.x} ${e.from.y} C ${e.from.x} ${my}, ${e.to.x} ${my}, ${e.to.x} ${e.to.y}`;
  }
  return `M ${e.from.x} ${e.from.y} L ${e.to.x} ${e.to.y}`;
}

// Ordered walkthrough of the happy path. Each step lights its node(s) and flows
// the edge(s) that feed into them. (The "just chatting" + retry branches stay static.)
const STEP_MS = 1200;
const STEPS: { nodes: string[]; edges: string[] }[] = [
  { nodes: ["q"], edges: [] },
  { nodes: ["route"], edges: ["q-route"] },
  { nodes: ["schema"], edges: ["route-schema"] },
  { nodes: ["assume"], edges: ["schema-assume", "assume-clarify"] },
  { nodes: ["sql"], edges: ["assume-sql"] },
  { nodes: ["valid"], edges: ["sql-valid"] },
  { nodes: ["query"], edges: ["valid-query"] },
  { nodes: ["chart", "summary"], edges: ["query-chart", "query-summary"] },
  { nodes: ["answer"], edges: ["chart-answer", "summary-answer"] },
];

function FlowchartSvg({ step }: { step: number }) {
  const cur = step >= 0 ? STEPS[step] : null;
  const active = new Set(cur?.nodes ?? []);
  const activeEdges = new Set(cur?.edges ?? []);
  const done = new Set<string>();
  for (let i = 0; i < step; i++) STEPS[i].nodes.forEach((k) => done.add(k));

  return (
    <svg
      width={CANVAS_W}
      height={CANVAS_H}
      viewBox={`0 0 ${CANVAS_W} ${CANVAS_H}`}
      className="select-none"
      style={{ fontFamily: "var(--font-geist-sans), system-ui, sans-serif" }}
    >
      <defs>
        <marker id="wf-arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0L10 5L0 10z" fill="#3a3a40" />
        </marker>
      </defs>

      {/* static edges + labels */}
      {EDGES.map((e) => (
        <g key={e.id}>
          <path d={pathD(e)} fill="none" stroke="#3a3a40" strokeWidth={1.4} strokeDasharray={e.dashed ? "5 4" : undefined} markerEnd="url(#wf-arrow)" />
          {e.label && e.labelAt && (
            <text x={e.labelAt.x} y={e.labelAt.y} textAnchor="middle" fontSize="13" fontStyle="italic" fill="#6b7280">
              {e.label}
            </text>
          )}
        </g>
      ))}

      {/* data packets flowing along the active step's edge(s) */}
      {EDGES.filter((e) => activeEdges.has(e.id)).map((e) => (
        <path key={`flow-${e.id}`} d={pathD(e)} className="wf-flow" />
      ))}

      {/* nodes on top */}
      {Object.entries(N).map(([k, n]) => (
        <NodeBox key={k} n={n} highlight={HIGHLIGHT.has(k)} state={active.has(k) ? "active" : done.has(k) ? "done" : "idle"} />
      ))}
    </svg>
  );
}

function NodeBox({ n, state, highlight }: { n: Node; state: "active" | "done" | "idle"; highlight?: boolean }) {
  const cx = n.x + n.w / 2;
  const lh = 16;
  const startY = n.y + n.h / 2 - ((n.lines.length - 1) * lh) / 2;
  const fill =
    state === "active" ? "#fff4ec" : state === "done" ? "#fff8f4" : highlight ? "#fff1e6" : "#ffffff";
  const stroke = state === "idle" ? (highlight ? "#e89a6b" : "#33333a") : "var(--accent)";
  const sw = state === "active" ? 2 : highlight && state === "idle" ? 1.6 : 1.5;
  return (
    <g>
      {state === "active" && (
        <rect
          x={n.x - 4}
          y={n.y - 4}
          width={n.w + 8}
          height={n.h + 8}
          rx={n.pill ? (n.h + 8) / 2 : 7}
          fill="none"
          stroke="var(--accent)"
          strokeWidth={2}
          opacity={0.85}
          className="wf-processing"
        />
      )}
      <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={n.pill ? n.h / 2 : 4} fill={fill} stroke={stroke} strokeWidth={sw} />
      {n.lines.map((ln, i) => (
        <text key={i} x={cx} y={startY + i * lh} textAnchor="middle" dominantBaseline="central" fontSize="16" fill="#1f1f24">
          {ln}
        </text>
      ))}
    </g>
  );
}

function CanvasBtn({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button
      onClick={onClick}
      className="grid h-9 w-9 place-items-center rounded-lg border border-border bg-white text-lg shadow-sm hover:border-accent hover:text-accent transition-colors"
    >
      {label}
    </button>
  );
}
