// Markdown export is pure, so it's tested directly — no browser needed.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { conversationToMarkdown, EXPORT_DISCLAIMER, EXPORT_ROW_CAP } from "../src/components/chat/export-markdown";
import type { Turn, AssistantTurn } from "../src/components/chat/types";

const user = (content: string): Turn => ({ role: "user", content });
const asst = (over: Partial<AssistantTurn> = {}): Turn =>
  ({ role: "assistant", summary: "", done: true, ...over }) as AssistantTurn;

const result = (rows: Record<string, unknown>[], columns = ["rep", "amount"]) => ({
  columns,
  rows,
  rowCount: rows.length,
  truncated: false,
});

describe("conversationToMarkdown", () => {
  test("renders questions as headings and keeps the answer text", () => {
    const md = conversationToMarkdown([user("top reps?"), asst({ summary: "Here they are." })]);
    assert.match(md, /## top reps\?/);
    assert.match(md, /Here they are\./);
  });

  test("renders a result as a Markdown table", () => {
    const md = conversationToMarkdown([
      user("top reps?"),
      asst({ result: result([{ rep: "Ann", amount: 100 }]) }),
    ]);
    assert.match(md, /\| rep \| amount \|/);
    assert.match(md, /\| --- \| --- \|/);
    assert.match(md, /\| Ann \| 100 \|/);
  });

  test("escapes pipes and newlines so a cell can't break the table", () => {
    const md = conversationToMarkdown([
      user("q"),
      asst({ result: result([{ rep: "a|b", amount: "x\ny" }]) }),
    ]);
    assert.match(md, /a\\\|b/, "pipe must be escaped");
    assert.ok(!/x\ny/.test(md.split("| rep")[1] ?? ""), "newline must not survive in a cell");
  });

  test("caps a big grid and says so — an export is a document, not a data dump", () => {
    const rows = Array.from({ length: 120 }, (_, i) => ({ rep: `r${i}`, amount: i }));
    const md = conversationToMarkdown([user("q"), asst({ result: result(rows) })]);
    assert.match(md, new RegExp(`${EXPORT_ROW_CAP} of 120 rows shown`));
    // the cap is real, not just claimed
    const bodyRows = md.split("\n").filter((l) => /^\| r\d+ \|/.test(l));
    assert.equal(bodyRows.length, EXPORT_ROW_CAP);
  });

  test("a small grid is not capped and gets no note", () => {
    const rows = Array.from({ length: 3 }, (_, i) => ({ rep: `r${i}`, amount: i }));
    const md = conversationToMarkdown([user("q"), asst({ result: result(rows) })]);
    assert.ok(!/rows shown/.test(md));
    assert.equal(md.split("\n").filter((l) => /^\| r\d+ \|/.test(l)).length, 3);
  });

  test("mentions the chart type, since a chart can't be drawn in Markdown", () => {
    const md = conversationToMarkdown([
      user("q"),
      asst({
        result: result([{ rep: "Ann", amount: 1 }]),
        artifact: { kind: "bar", title: "By rep", xKey: "rep", yKeys: ["amount"] },
      }),
    ]);
    assert.match(md, /By rep/);
    assert.match(md, /bar chart/);
  });

  test("includes the resolved scope", () => {
    const md = conversationToMarkdown([
      user("q"),
      asst({ resolved: [{ category: "product", label: "Solar only" }] }),
    ]);
    assert.match(md, /How this was calculated/);
    assert.match(md, /\*\*product:\*\* Solar only/);
  });

  test("includes SQL only when asked", () => {
    const turns = [user("q"), asst({ sql: "SELECT 1" })];
    assert.ok(!conversationToMarkdown(turns).includes("SELECT 1"));
    assert.match(conversationToMarkdown(turns, { includeSql: true }), /```sql\nSELECT 1/);
  });

  test("always ends with the disclaimer", () => {
    const md = conversationToMarkdown([user("q"), asst({ summary: "a" })]);
    assert.ok(md.trimEnd().endsWith(`_${EXPORT_DISCLAIMER}_`));
  });

  test("handles an empty conversation without throwing", () => {
    const md = conversationToMarkdown([]);
    assert.match(md, /OneReport conversation/);
  });
});
