// "Add columns to this result" — the SQL splice. These run headless (pure string
// work, no DB): the risk here is mis-parsing a query shape, so every shape the
// agent actually emits is pinned down.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  addColumnsToSql,
  queryTables,
  isGrouped,
  uniqueAlias,
  prettyColumn,
  scanSql,
} from "../src/lib/sql-columns";

const add = [{ expr: 'o."Product_Category"', alias: "Product_Category" }];

describe("queryTables", () => {
  test("finds every joined table with its alias", () => {
    const sql =
      'SELECT c."Contact_Name" FROM commission cm ' +
      'JOIN opportunity o ON cm."Opportunity_Id" = o."Opportunity_Id" ' +
      'LEFT JOIN contact c ON cm."Contact_Id" = c."Contact_Id"';
    assert.deepEqual(queryTables(sql), [
      { table: "commission", alias: "cm" },
      { table: "opportunity", alias: "o" },
      { table: "contact", alias: "c" },
    ]);
  });

  test("an unaliased table is addressed by its own name", () => {
    assert.deepEqual(queryTables("SELECT * FROM commission WHERE x = 1"), [
      { table: "commission", alias: "commission" },
    ]);
  });

  test("honours an explicit AS alias", () => {
    assert.deepEqual(queryTables("SELECT * FROM commission AS cm"), [
      { table: "commission", alias: "cm" },
    ]);
  });

  test("a keyword after the table is never taken as the alias", () => {
    for (const tail of ["WHERE a = 1", "GROUP BY a", "ORDER BY a", "LIMIT 5", "JOIN x ON 1=1"]) {
      assert.deepEqual(
        queryTables(`SELECT * FROM commission ${tail}`)[0],
        { table: "commission", alias: "commission" },
        tail
      );
    }
  });

  test("ignores tables inside a subquery — only the outer query is offerable", () => {
    const sql = 'SELECT x."Contact_Id" FROM (SELECT "Contact_Id" FROM payment) x';
    // The derived table itself can't be qualified, and `payment` is not in scope.
    assert.deepEqual(queryTables(sql), []);
  });

  test("a table named inside a string literal is not a table", () => {
    const sql = "SELECT * FROM commission WHERE note = 'from opportunity o'";
    assert.deepEqual(queryTables(sql), [{ table: "commission", alias: "commission" }]);
  });
});

describe("addColumnsToSql — simple queries", () => {
  test("appends to the SELECT list, before FROM", () => {
    const out = addColumnsToSql('SELECT c."Contact_Name" FROM contact c LIMIT 50', add);
    assert.equal(out, 'SELECT c."Contact_Name", o."Product_Category" AS "Product_Category" FROM contact c LIMIT 50');
  });

  test("keeps SELECT DISTINCT intact", () => {
    const out = addColumnsToSql('SELECT DISTINCT c."Contact_Name" FROM contact c', add);
    assert.match(out, /SELECT DISTINCT c\."Contact_Name", o\."Product_Category"/);
  });

  test("survives newlines and trailing whitespace before FROM", () => {
    const out = addColumnsToSql('SELECT\n  c."Contact_Name"\n  \nFROM contact c', add);
    assert.match(out, /"Contact_Name", o\."Product_Category" AS "Product_Category"\n  \nFROM/);
  });

  test("adds several columns at once", () => {
    const out = addColumnsToSql('SELECT a FROM t', [
      { expr: 't."One"', alias: "One" },
      { expr: 't."Two"', alias: "Two" },
    ]);
    assert.equal(out, 'SELECT a, t."One" AS "One", t."Two" AS "Two" FROM t');
  });

  test("no additions is a no-op", () => {
    const sql = "SELECT a FROM t";
    assert.equal(addColumnsToSql(sql, []), sql);
  });
});

describe("addColumnsToSql — grouped queries", () => {
  // A non-aggregated column MUST also be in GROUP BY or Postgres rejects the query.
  test("also extends GROUP BY", () => {
    const sql =
      'SELECT c."Contact_Name", SUM(cm."Commission_Amount") AS total ' +
      'FROM commission cm JOIN contact c ON cm."Contact_Id" = c."Contact_Id" ' +
      'GROUP BY c."Contact_Name" ORDER BY total DESC LIMIT 5';
    const out = addColumnsToSql(sql, add);
    assert.match(out, /SUM\(cm\."Commission_Amount"\) AS total, o\."Product_Category" AS "Product_Category" FROM/);
    assert.match(out, /GROUP BY c\."Contact_Name", o\."Product_Category" ORDER BY total DESC LIMIT 5/);
  });

  test("GROUP BY at the very end of the statement", () => {
    const out = addColumnsToSql('SELECT a, COUNT(*) FROM t GROUP BY a', add);
    assert.match(out, /GROUP BY a, o\."Product_Category"$/);
  });

  test("stops the GROUP BY list at HAVING", () => {
    const out = addColumnsToSql('SELECT a, COUNT(*) n FROM t GROUP BY a HAVING COUNT(*) > 1', add);
    assert.match(out, /GROUP BY a, o\."Product_Category" HAVING COUNT\(\*\) > 1/);
  });

  test("a GROUP BY inside a subquery does not count as the outer one", () => {
    const sql = 'SELECT x.n FROM (SELECT a, COUNT(*) n FROM t GROUP BY a) x LIMIT 10';
    const out = addColumnsToSql(sql, add);
    assert.match(out, /SELECT x\.n, o\."Product_Category" AS "Product_Category" FROM/);
    // the inner GROUP BY must be untouched
    assert.match(out, /\(SELECT a, COUNT\(\*\) n FROM t GROUP BY a\) x/);
  });
});

describe("addColumnsToSql — shapes we refuse rather than corrupt", () => {
  test("refuses a UNION", () => {
    assert.throws(
      () => addColumnsToSql("SELECT a FROM t UNION SELECT b FROM u", add),
      /combines several queries/
    );
  });

  test("refuses when there is no FROM", () => {
    assert.throws(() => addColumnsToSql("SELECT 1", add), /no table/);
  });

  test("a CTE is fine — the outer SELECT is the one edited", () => {
    const sql = 'WITH d AS (SELECT a FROM t GROUP BY a) SELECT d.a FROM d LIMIT 10';
    const out = addColumnsToSql(sql, add);
    assert.match(out, /SELECT d\.a, o\."Product_Category" AS "Product_Category" FROM d LIMIT 10/);
    assert.match(out, /WITH d AS \(SELECT a FROM t GROUP BY a\)/, "the CTE body is untouched");
  });
});

describe("scanSql", () => {
  test("marks string contents as non-code and tracks paren depth", () => {
    const sql = "SELECT (a) FROM t WHERE x = 'y'";
    const s = scanSql(sql);
    assert.equal(s.depth[sql.indexOf("a")], 1, "inside parens is deeper");
    assert.equal(s.depth[sql.indexOf("FROM")], 0);
    assert.equal(s.code[sql.indexOf("y")], false, "string contents are not code");
  });
});

describe("isGrouped", () => {
  test("true only for a top-level GROUP BY", () => {
    assert.equal(isGrouped("SELECT a, COUNT(*) FROM t GROUP BY a"), true);
    assert.equal(isGrouped("SELECT x.n FROM (SELECT COUNT(*) n FROM t GROUP BY a) x"), false);
    assert.equal(isGrouped("SELECT a FROM t"), false);
  });
});

describe("uniqueAlias", () => {
  test("uses the plain column name when it is free", () => {
    assert.equal(uniqueAlias("opportunity", "Product_Category", new Set(["Contact_Name"])), "Product_Category");
  });

  test("qualifies with the table when the name is taken", () => {
    assert.equal(
      uniqueAlias("opportunity", "Contact_Id", new Set(["Contact_Id"])),
      "opportunity_Contact_Id"
    );
  });

  test("counts up when even the qualified name is taken", () => {
    assert.equal(
      uniqueAlias("opportunity", "X", new Set(["X", "opportunity_X"])),
      "opportunity_X_2"
    );
  });

  test("collision testing is case-insensitive (Postgres folds identifiers)", () => {
    assert.equal(uniqueAlias("opportunity", "Total", new Set(["total"])), "opportunity_Total");
  });
});

describe("prettyColumn", () => {
  test("turns a DB name into a readable label", () => {
    assert.equal(prettyColumn("Product_Category"), "Product Category");
    assert.equal(prettyColumn("System_Size_kWdc"), "System Size kWdc");
  });
});
