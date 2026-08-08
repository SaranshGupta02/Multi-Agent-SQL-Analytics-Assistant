"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Chart } from "@/components/Chart";
import { Artifact } from "@/components/chat/Artifact";
import { loadPins, removePin, type PinnedCard } from "@/components/chat/pin-store";
import { EXPORT_DISCLAIMER } from "@/components/chat/export-markdown";

type Fmt = "money" | "count" | "number";
type FilterKey = "period" | "division" | "product";
type Tile = {
  key: string; label: string; hint?: string; format: Fmt;
  value: number | null; ignored: FilterKey[];
};
type ChartBlock = {
  key: string;
  label: string;
  kind: "bar" | "line" | "pie";
  format: Fmt;
  rows: { label: string; value: number }[];
  ignored: FilterKey[];
};
type Filters = {
  period: string; periodLabel: string; division: string; product: string; anyActive: boolean;
  options: {
    periods: { key: string; label: string }[];
    divisions: string[];
    products: { key: string; label: string }[];
  };
};
type Kpis = {
  tiles: Tile[];
  charts: ChartBlock[];
  coverage: { included: number; total: number } | null;
  filters: Filters;
  generatedAt: string;
};

function fmt(v: number | null, format: Fmt): string {
  if (v === null) return "—";
  const abs = Math.abs(v);
  if (format === "money") {
    if (abs >= 1_000_000) return `$${(v / 1_000_000).toFixed(2)}M`;
    if (abs >= 1_000) return `$${(v / 1_000).toFixed(1)}k`;
    return `$${v.toFixed(2)}`;
  }
  if (format === "number") {
    if (abs >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
    if (abs >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
    return v.toLocaleString("en-US", { maximumFractionDigits: 1 });
  }
  return v.toLocaleString("en-US");
}

/** Only the time series really needs the width; everything else tiles so more
 *  of the dashboard is visible without scrolling. */
const WIDE = new Set(["monthly"]);

const FILTER_NAME: Record<FilterKey, string> = {
  period: "time period",
  division: "division",
  product: "product",
};

export default function DashboardPage() {
  const [kpis, setKpis] = useState<Kpis | null>(null);
  const [error, setError] = useState("");
  const [pins, setPins] = useState<PinnedCard[] | null>(null);
  const [period, setPeriod] = useState("all");
  const [division, setDivision] = useState("all");
  const [product, setProduct] = useState("all");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // localStorage is client-only, so pins are read after hydration. One-shot
    // read on mount — not the cascading-render pattern the rule guards against.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPins(loadPins());
  }, []);

  // Refetch whenever a filter changes. The server caches per combination, so
  // flipping back to a previous selection is instant.
  useEffect(() => {
    let alive = true;
    const qs = new URLSearchParams({ period, division, product }).toString();
    fetch(`/api/kpis?${qs}`)
      .then((r) => r.json())
      .then((d) => {
        if (!alive) return;
        if (d.error) setError(d.error);
        else {
          setKpis(d as Kpis);
          setError("");
        }
        setLoading(false);
      })
      .catch(() => {
        if (alive) {
          setError("Could not load metrics.");
          setLoading(false);
        }
      });
    return () => {
      alive = false;
    };
  }, [period, division, product]);

  const resetFilters = () => {
    setPeriod("all");
    setDivision("all");
    setProduct("all");
  };
  const anyActive = period !== "all" || division !== "all" || product !== "all";

  const charts = kpis?.charts.filter((c) => c.rows.length > 0) ?? [];
  const wide = charts.filter((c) => WIDE.has(c.key));
  const narrow = charts.filter((c) => !WIDE.has(c.key));

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
        <p className="text-muted mt-1 text-sm">
          Live figures from the commissions database, plus anything you&apos;ve pinned from a chat.
        </p>
      </header>

      {/* ── filters ───────────────────────────────────────────────── */}
      {kpis && (
        <div className="mb-4 flex flex-wrap items-end gap-3 rounded-xl border border-border bg-surface px-3 py-2.5">
          <Select
            id="f-period"
            label="Time period"
            value={period}
            onChange={setPeriod}
            options={kpis.filters.options.periods.map((p) => ({ key: p.key, label: p.label }))}
          />
          <Select
            id="f-division"
            label="Division"
            value={division}
            onChange={setDivision}
            options={[
              { key: "all", label: "All divisions" },
              ...kpis.filters.options.divisions.map((d) => ({ key: d, label: d })),
            ]}
          />
          <Select
            id="f-product"
            label="Product"
            value={product}
            onChange={setProduct}
            options={[
              { key: "all", label: "All products" },
              ...kpis.filters.options.products.map((p) => ({ key: p.key, label: p.label })),
            ]}
          />
          {anyActive && (
            <button
              onClick={resetFilters}
              className="mb-0.5 rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted hover:text-foreground hover:border-accent transition-colors"
            >
              Clear filters
            </button>
          )}
          {loading && <span className="mb-1.5 text-xs text-muted">Updating…</span>}
        </div>
      )}

      {/* Date/product filtering can only reach commissions tied to an installed
          deal — say so with real numbers rather than quietly dropping them. */}
      {kpis?.coverage && kpis.coverage.included < kpis.coverage.total && (
        <p className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[12px] leading-snug text-amber-900">
          Time and product filters only cover commissions linked to an installed deal —{" "}
          <strong>{fmt(kpis.coverage.included, "money")}</strong> of{" "}
          <strong>{fmt(kpis.coverage.total, "money")}</strong> total (
          {Math.round((kpis.coverage.included / kpis.coverage.total) * 100)}%). Bonuses and recurring
          incentives have no linked deal, so they are excluded while these filters are on.
        </p>
      )}

      {error && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      )}
      {!kpis && !error && <p className="text-sm text-muted">Loading metrics…</p>}

      {/* ── headline tiles ────────────────────────────────────────── */}
      {kpis && (
        <div className="grid gap-2.5 grid-cols-2 md:grid-cols-4 xl:grid-cols-6">
          {kpis.tiles.map((t) => (
            <div
              key={t.key}
              className="rounded-xl border border-border bg-surface px-3 py-2.5"
              title={t.hint}
            >
              <div
                className={`text-lg font-semibold tracking-tight ${
                  t.value !== null && t.value < 0 ? "text-red-600" : ""
                }`}
              >
                {fmt(t.value, t.format)}
              </div>
              <div className="text-[11px] text-muted mt-0.5 leading-tight">{t.label}</div>
              <IgnoredNote ignored={t.ignored} />
            </div>
          ))}
        </div>
      )}

      {/* ── charts ────────────────────────────────────────────────── */}
      {wide.map((c) => (
        <ChartCard key={c.key} block={c} className="mt-4" />
      ))}

      {narrow.length > 0 && (
        <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {narrow.map((c) => (
            <ChartCard key={c.key} block={c} />
          ))}
        </div>
      )}

      {/* ── pinned answers ────────────────────────────────────────── */}
      <section className="mt-10">
        <div className="flex items-baseline justify-between">
          <h2 className="text-base font-semibold">Pinned from chat</h2>
          {!!pins?.length && <span className="text-xs text-muted">{pins?.length} pinned</span>}
        </div>

        {pins !== null && pins.length === 0 && (
          <p className="mt-2 text-sm text-muted">
            Nothing pinned yet. Open a result in{" "}
            <Link href="/" className="text-accent hover:underline">
              chat
            </Link>{" "}
            and press 📌 to keep it here.
          </p>
        )}

        <div className="mt-3 space-y-4">
          {(pins ?? []).map((p) => (
            <div key={p.id} className="rounded-xl border border-border bg-surface p-2.5">
              <div className="flex items-start justify-between gap-2 mb-1.5">
                <div className="min-w-0">
                  <p className="text-[13px] font-medium truncate">{p.title || p.question}</p>
                  <p className="text-[11px] text-muted truncate">{p.question}</p>
                </div>
                <button
                  onClick={() => setPins(removePin(p.id))}
                  className="shrink-0 text-[11px] text-muted hover:text-foreground transition-colors"
                >
                  Unpin
                </button>
              </div>

              {/* The same artifact the chat renders — chart-type switcher, column
                  show/hide, Copy and CSV all come along with it. */}
              <Artifact spec={p.spec} result={p.result} compact />

              {p.summary && (
                <div className="prose-chat mt-2 text-xs text-muted">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{p.summary}</ReactMarkdown>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      <p className="mt-10 border-t border-border pt-3 text-[11px] text-muted">{EXPORT_DISCLAIMER}</p>
    </div>
  );
}

function ChartCard({ block, className = "" }: { block: ChartBlock; className?: string }) {
  const total = block.rows.reduce((s, r) => s + r.value, 0);
  return (
    <section className={`rounded-xl border border-border bg-surface p-2.5 ${className}`}>
      <div className="flex items-baseline justify-between gap-2 mb-1.5">
        <div className="min-w-0">
          <h2 className="text-[13px] font-medium truncate">{block.label}</h2>
          <IgnoredNote ignored={block.ignored} />
        </div>
        <span className="text-[11px] text-muted shrink-0">
          {block.format === "count" ? `${total.toLocaleString("en-US")} total` : fmt(total, block.format)}
        </span>
      </div>
      <Chart kind={block.kind} xKey="label" yKeys={["value"]} rows={block.rows} compact />
    </section>
  );
}

/** Says plainly when a card cannot honour an active filter, so a number is never
 *  mistaken for being filtered when it isn't. */
function IgnoredNote({ ignored }: { ignored: FilterKey[] }) {
  if (!ignored?.length) return null;
  return (
    <p className="mt-1 text-[10px] leading-tight text-amber-700">
      Not filtered by {ignored.map((k) => FILTER_NAME[k]).join(" or ")}
    </p>
  );
}

function Select({
  id,
  label,
  value,
  onChange,
  options,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { key: string; label: string }[];
}) {
  const isSet = value !== "all";
  return (
    <div className="min-w-[9rem]">
      <label htmlFor={id} className="block text-[11px] text-muted mb-0.5">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`w-full rounded-lg border bg-background px-2 py-1.5 text-sm transition-colors ${
          isSet ? "border-accent" : "border-border"
        }`}
      >
        {options.map((o) => (
          <option key={o.key} value={o.key}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}
