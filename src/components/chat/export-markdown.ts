// Serialise a conversation to Markdown for sharing/archiving.
// Pure and dependency-free so it can be unit-tested without a browser.

import type { Turn, AssistantTurn, ResultPayload } from "./types";

export const EXPORT_DISCLAIMER =
  "OneReport can make mistakes. Check important info.";

/** Pipes and newlines would break a Markdown table cell. */
function mdCell(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  return String(v).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

/** Rows of a result included in an export. An export is a document to read, not
 *  a data dump — the full grid is available via "Download all". */
export const EXPORT_ROW_CAP = 15;

/** Render a result as a Markdown table, capped so a 1,000-row grid doesn't
 *  produce an unreadable document. */
function resultTable(result: ResultPayload, cap = EXPORT_ROW_CAP): string {
  const cols = result.columns;
  if (!cols.length || !result.rows.length) return "";
  const rows = result.rows.slice(0, cap);
  const lines = [
    `| ${cols.map(mdCell).join(" | ")} |`,
    `| ${cols.map(() => "---").join(" | ")} |`,
    ...rows.map((r) => `| ${cols.map((c) => mdCell(r[c])).join(" | ")} |`),
  ];
  if (result.rows.length > rows.length) {
    lines.push("", `_${rows.length} of ${result.rows.length.toLocaleString()} rows shown._`);
  }
  return lines.join("\n");
}

function assistantBlock(t: AssistantTurn, opts: { includeSql: boolean }): string {
  const parts: string[] = [];

  if (t.message) parts.push(t.message);

  // A chart can't render in Markdown — its underlying data carries the meaning.
  if (t.result && t.result.rowCount > 0) {
    const chart = t.artifact && t.artifact.kind !== "table" ? ` (shown as a ${t.artifact.kind} chart)` : "";
    if (t.artifact?.title) parts.push(`**${t.artifact.title}**${chart}`);
    const table = resultTable(t.result);
    if (table) parts.push(table);
  }

  if (t.summary) parts.push(t.summary);

  if (t.resolved?.length) {
    parts.push(
      "<details><summary>How this was calculated</summary>\n\n" +
        t.resolved.map((r) => `- **${r.category.replace(/_/g, " ")}:** ${r.label}`).join("\n") +
        "\n\n</details>"
    );
  }

  if (opts.includeSql && t.sql) {
    parts.push("<details><summary>SQL</summary>\n\n```sql\n" + t.sql + "\n```\n\n</details>");
  }

  if (t.error) parts.push(`> ⚠️ ${t.error}`);
  return parts.filter(Boolean).join("\n\n");
}

/** Full conversation as a Markdown document. */
export function conversationToMarkdown(
  turns: Turn[],
  opts: { title?: string; date?: string; includeSql?: boolean } = {}
): string {
  const includeSql = opts.includeSql ?? false;
  const out: string[] = [`# ${opts.title ?? "OneReport conversation"}`];
  if (opts.date) out.push(`_Exported ${opts.date}_`);

  for (const t of turns) {
    if (t.role === "user") {
      out.push(`## ${t.content}`);
      continue;
    }
    const block = assistantBlock(t, { includeSql });
    if (block) out.push(block);
  }

  out.push("---", `_${EXPORT_DISCLAIMER}_`);
  return out.join("\n\n") + "\n";
}

/** Trigger a client-side download of the Markdown file. */
export function downloadMarkdown(turns: Turn[], filename = "onereport-conversation"): void {
  const md = conversationToMarkdown(turns, {
    date: new Date().toLocaleString("en-US"),
    includeSql: true,
  });
  const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${filename}.md`;
  a.click();
  URL.revokeObjectURL(url);
}
