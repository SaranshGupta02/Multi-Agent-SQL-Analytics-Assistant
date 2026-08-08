"""
Fresh Supabase loader — build a brand-new Supabase Postgres database directly from
the client's Excel dump.

WHAT GETS LOADED (broadened per the "keep more" decision):
  1. every column tagged USE / USE-FK in the classification CSV
  2. every PRIMARY KEY (force-kept even if its CSV row is blank)
  3. every column present in the Excel but NOT classified in the CSV at all
  4. a curated set of SKIP columns that are genuinely needed (see EXTRA_SKIP_KEEP)
  minus EXCLUDE_ALWAYS (contact email / phone — PII with no analytical value).
Columns that are ~100% empty are KEPT on purpose: the schema stays complete and the
assistant can still describe the field rather than pretend it doesn't exist.

USAGE
    pip install pandas openpyxl psycopg2-binary

    # preview: prints the plan + full CREATE TABLE DDL, never touches a database
    python colab_supabase/upload_excel_to_supabase.py --plan

    # real load — pass the connection string either way:
    python colab_supabase/upload_excel_to_supabase.py --db-url "postgresql://postgres.abcd:PASSWORD@aws-1-ap-south-1.pooler.supabase.com:6543/postgres"
    #   ...or via env:
    export SUPABASE_DB_URL="postgresql://..."          # PowerShell: $env:SUPABASE_DB_URL="postgresql://..."
    python colab_supabase/upload_excel_to_supabase.py

WHERE TO GET THE CONNECTION STRING
    Supabase → Project Settings → Database → Connection string → URI.
    Use the **Session pooler / Transaction pooler** host (`...pooler.supabase.com:6543`)
    — it is IPv4-reachable. The direct `db.<ref>.supabase.co` host is IPv6-only and
    will time out from most machines/Colab. URL-encode special characters in the
    password (@ -> %40, # -> %23, etc.).

CONVENTIONS
  * Table names : schema prefix dropped, lower-snake   (com.Commission -> commission)
  * Column names: preserved verbatim and quoted        ("Commission_Id")
  * Types       : from the CSV Type_Constraint, pandas dtype as tie-breaker
  * Re-running is safe — every table is dropped and recreated.
"""
import argparse
import csv
import os
import re
import sys
from collections import OrderedDict, defaultdict

import pandas as pd

# ── paths ───────────────────────────────────────────────────────────────────
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
EXCEL_PATH = "oneREPORT Latest Sample Data.xlsx"
CSV_PATH = "V3_field_classification_copy - Existing.csv"

INSERT_CHUNK = 5000  # rows per INSERT batch

# ── keep policy ─────────────────────────────────────────────────────────────
# SKIP-tagged columns we deliberately load anyway, with the reason.
EXTRA_SKIP_KEEP = {
    "contact": {
        "Club_Participation",   # club membership (HF/PC/RC/NC) — "reps in a club" questions
        "Is_Deleted",           # needed to exclude deleted rep records
        "Team_Lead",            # "who are the team leads"
        "Recruiter_Id",         # recruiter attribution
        "Offer_Structure",
        "Stryker",
    },
    "commission": {
        "User_Created_Timestamp",               # the ONLY date on a commission row
        "User_Modified_Timestamp",
        "Commission_Transaction_Id",            # alternate join path to payment
        "Triggered_Opportunity_Contact_Plan_Id",
        "Commission_For_Contact_Id",
    },
    "payment": {
        "Payment_Note",                 # real context, e.g. "Pending manager review"
        "Commission_Transaction_Id",    # alternate join path (payment FK is 67% orphaned)
        "User_Created_Timestamp",
        "Show_In_Dashboard_Ind",
        "Contact_Base_Pay_Stream_Id",
    },
    "commissions_identifiers": {
        "Audit_Text",                   # explains WHY a deduction applied
        "User_Created_Timestamp",
    },
    # The metadata table's whole value is the Display_Name -> table/column mapping
    # (this is how "Forge Counter" was traced). Keep essentially all of it.
    "application_metadata": {
        "Application_Metadata_Type_Id", "Application_Metadata_Schema",
        "Application_Metadata_Table_Name", "Application_Metadata_Column_Name",
        "Application_Metadata_SQL_Query", "Active_Ind",
    },
    "commission_rule": {
        "Active_Ind", "Product_Type", "Is_Percentage",
        "Payment_Due_Date_Mapping_Id", "Number_Of_Bonuses", "Formula_Id",
    },
    "commission_rule_type": {"Active_Ind", "Is_Mandatory", "Is_Formula", "Is_Parent"},
    "commission_rule_trigger": {
        "Active_Ind", "Commission_Rule_Trigger_Table", "Commission_Rule_Trigger_Table_Schema",
    },
    "commission_type": {"Active_Ind"},
    "payment_type": {"Active_Ind", "Dropdown_Enabled"},
    "payment_status": {"Active_Ind"},
    "plan_header": {"Active_Ind", "Effective_Start_Date", "Effective_End_Date", "Is_Hidden"},
    "contact_plan": {"Contact_Plan_Comments", "Continue_Last_Plan_Ind"},
    "contact_rate_incentive_modifier": {"User_Created_Timestamp"},
    "opportunity": {
        "County", "Direct_Sales_Office", "Stage_Before_Lost",
        "Previous_Trinity_Salesperson", "Sales_Chargeback_Notes",
        "Primary_Contact_Id", "Account_Id", "Roofing_Purchase_Method",
    },
}

# Never load these (PII with no analytical value), even though they exist.
EXCLUDE_ALWAYS = {
    ("contact", "Contact_Email"),
    ("contact", "Contact_Phone"),
    ("contact", "Old_Paycom_Employee_Number"),
}
# contact.Paycom_Employee_Number is tagged USE in the sheet so it loads by default,
# but it IS a payroll identifier. Add it to EXCLUDE_ALWAYS to drop it.
PII_WARN = {("contact", "Paycom_Employee_Number")}


def canon(name: str) -> str:
    """Schema-stripped, lower-snake canonical table name (matches sheet <-> CSV)."""
    if not name:
        return ""
    t = name.split(".")[-1].strip().lower()
    if t == "contact_rate_incentive_mod":          # Excel truncates this sheet name
        t = "contact_rate_incentive_modifier"
    return t


def ident(name: str, limit: int = 63) -> str:
    """Postgres identifiers cap at 63 bytes — truncate defensively."""
    return name[:limit]


# ── 1. classification sheet -> per-column spec ──────────────────────────────
def load_classification(csv_path):
    """{table: {column: {tc, cls, is_pk, fk_target}}} for every classified row."""
    spec = defaultdict(dict)
    with open(csv_path, encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            col = (r.get("Column_Name") or "").strip()
            if not col:
                continue
            table = canon(r.get("Source_Table"))
            tc = (r.get("Type_Constraint") or "").strip()
            cls = (r.get("Classification") or "").strip().upper().replace(" ", "")
            m = re.search(r"FK\s*->\s*([A-Za-z0-9_.]+)", tc)
            spec[table][col] = {
                "tc": tc,
                "cls": cls,
                "is_pk": "PK" in tc.upper(),
                "fk_target": canon(m.group(1)) if m else None,
            }
    return spec


def decide_keep(table, col, info):
    """Return (keep: bool, why: str) under the broadened policy."""
    if (table, col) in EXCLUDE_ALWAYS:
        return False, "excluded (PII)"
    if info is None:
        return True, "unclassified"
    if info["is_pk"]:
        return True, "primary key"
    if info["cls"] in ("USE", "USE-FK"):
        return True, "USE"
    if col in EXTRA_SKIP_KEEP.get(table, set()):
        return True, "SKIP kept on purpose"
    return False, "SKIP"


# ── 2. type mapping ─────────────────────────────────────────────────────────
def pg_type(tc: str, colname: str, dtype) -> str:
    t = (tc or "").lower()
    if "bit" in t:
        return "BOOLEAN"
    if t == "date" or (t.startswith("date") and "datetime" not in t and "time" not in t):
        return "DATE"
    if "datetime" in t:
        return "TIMESTAMP"
    if "money" in t or "numeric" in t or "decimal" in t or "float" in t:
        return "NUMERIC"
    if "bigint" in t:
        return "BIGINT"
    if "fk ->" in t or re.search(r"\bpk\b", t) or "int" in t:
        return "BIGINT"
    if "varchar" in t or "nvarchar" in t or "char" in t or "text" in t:
        return "TEXT"
    # unclassified / ambiguous ("Computed", blank) -> trust what pandas parsed
    dt = str(dtype)
    if "datetime" in dt:
        return "TIMESTAMP"
    if "bool" in dt:
        return "BOOLEAN"
    if "int" in dt:
        return "BIGINT"
    if "float" in dt:
        return "BIGINT" if colname.endswith("_Id") else "NUMERIC"
    return "TEXT"


# ── 3. value coercion ───────────────────────────────────────────────────────
def _clean_text(v):
    s = str(v).strip()
    # Postgres TEXT cannot contain NUL bytes
    return s.replace("\x00", "") or None


def coerce(series: pd.Series, target: str):
    if target == "BOOLEAN":
        out = []
        for v in series:
            if pd.isna(v):
                out.append(None)
            elif isinstance(v, str):
                s = v.strip().lower()
                out.append(True if s in ("1", "true", "y", "yes")
                           else False if s in ("0", "false", "n", "no", "") else None)
            else:
                try:
                    out.append(bool(int(round(float(v)))))
                except (TypeError, ValueError):
                    out.append(None)
        return out

    if target == "BIGINT":
        out = []
        for v in series:
            if pd.isna(v):
                out.append(None)
                continue
            try:
                if isinstance(v, str):
                    digits = re.sub(r"[^\d-]", "", v)
                    out.append(int(digits) if digits not in ("", "-") else None)
                else:
                    out.append(int(round(float(v))))
            except (TypeError, ValueError, OverflowError):
                out.append(None)
        return out

    if target == "NUMERIC":
        s = pd.to_numeric(series, errors="coerce") if series.dtype == object else series
        return [None if pd.isna(v) else float(v) for v in s]

    if target in ("DATE", "TIMESTAMP"):
        dt = pd.to_datetime(series, errors="coerce")
        return [None if pd.isna(v) else (v.date() if target == "DATE" else v.to_pydatetime())
                for v in dt]

    return [None if pd.isna(v) else _clean_text(v) for v in series]


# ── 4. build the plan ───────────────────────────────────────────────────────
def build_plans(spec, table_dfs):
    plans = OrderedDict()
    for t, df in table_dfs.items():
        if t not in spec:
            print("  ! sheet '%s' has no classification rows — loading ALL its columns" % t)
        tspec = spec.get(t, {})
        cols, typed, why, pk, fks = [], OrderedDict(), {}, [], []
        for c in df.columns:                       # preserve the sheet's column order
            info = tspec.get(c)
            keep, reason = decide_keep(t, c, info)
            if not keep:
                continue
            cols.append(c)
            why[c] = reason
            typed[c] = pg_type(info["tc"] if info else "", c, df[c].dtype)
            if info and info["is_pk"]:
                pk.append(c)
            if info and info["fk_target"]:
                fks.append((c, info["fk_target"]))
        dropped = df.shape[1] - len(cols)
        plans[t] = {"df": df, "cols": cols, "typed": typed, "why": why,
                    "pk": pk, "fks": fks, "rows": len(df), "dropped": dropped}
    return plans


def pk_is_safe(p):
    """A PK constraint fails on duplicates/nulls — check before we commit to it."""
    if not p["pk"]:
        return False, "no pk"
    sub = p["df"][p["pk"]]
    if sub.isna().any().any():
        return False, "pk has NULLs"
    if sub.duplicated().any():
        return False, "pk has duplicates"
    return True, ""


def ddl_for(t, p, use_pk):
    defs = ['  "%s" %s' % (c, p["typed"][c]) for c in p["cols"]]
    body = ",\n".join(defs)
    if use_pk:
        body += ",\n  PRIMARY KEY (%s)" % ", ".join('"%s"' % c for c in p["pk"])
    return 'CREATE TABLE "%s" (\n%s\n);' % (t, body)


# ── 5. main ─────────────────────────────────────────────────────────────────
def main():
    ap = argparse.ArgumentParser(description="Load the OneReport Excel dump into a fresh Supabase Postgres.")
    ap.add_argument("--db-url", default=os.environ.get("SUPABASE_DB_URL"),
                    help="Postgres connection URI (or set SUPABASE_DB_URL)")
    ap.add_argument("--plan", action="store_true", help="preview plan + DDL, do not connect")
    ap.add_argument("--excel", default=EXCEL_PATH)
    ap.add_argument("--csv", default=CSV_PATH)
    args = ap.parse_args()

    if not os.path.exists(args.excel):
        sys.exit("Excel dump not found: %s" % args.excel)
    if not os.path.exists(args.csv):
        sys.exit("Classification CSV not found: %s" % args.csv)
    if not args.plan and not args.db_url:
        sys.exit("No connection string. Pass --db-url \"postgresql://...\" or set SUPABASE_DB_URL "
                 "(use the Supabase Session/Transaction pooler URI). Or run with --plan to preview.")

    spec = load_classification(args.csv)
    print("Reading Excel (~50MB, this takes a moment)...")
    sheets = pd.read_excel(args.excel, sheet_name=None)
    table_dfs = OrderedDict((canon(n), df) for n, df in sheets.items())
    plans = build_plans(spec, table_dfs)

    # ---- plan report ----
    print("\n=== LOAD PLAN  (USE + PK + unclassified + curated SKIPs) ===")
    tot_keep = tot_drop = 0
    for t, p in plans.items():
        counts = defaultdict(int)
        for c in p["cols"]:
            counts[p["why"][c]] += 1
        tot_keep += len(p["cols"])
        tot_drop += p["dropped"]
        breakdown = ", ".join("%s=%d" % (k, v) for k, v in sorted(counts.items()))
        print("  %-32s %7d rows  %3d/%-3d cols   [%s]"
              % (t, p["rows"], len(p["cols"]), p["df"].shape[1], breakdown))
    print("  %-32s          kept %d cols, dropped %d" % ("TOTAL", tot_keep, tot_drop))

    loaded_pii = [f"{t}.{c}" for (t, c) in PII_WARN if c in plans.get(t, {}).get("cols", [])]
    if loaded_pii:
        print("\n  ! PII NOTE: loading %s (tagged USE in the sheet)." % ", ".join(loaded_pii))
        print("    Add it to EXCLUDE_ALWAYS in this file to leave it out.")

    if args.plan:
        print("\n=== DDL (preview only — nothing written) ===")
        for t, p in plans.items():
            ok, _ = pk_is_safe(p)
            print("\n" + ddl_for(t, p, ok))
        print("\n%d tables. Re-run with --db-url to execute." % len(plans))
        return

    # ---- execute ----
    import psycopg2
    from psycopg2.extras import execute_values

    print("\nConnecting...")
    pg = psycopg2.connect(args.db_url)
    pg.autocommit = False
    cur = pg.cursor()

    for t in reversed(list(plans)):
        cur.execute('DROP TABLE IF EXISTS "%s" CASCADE' % t)

    pk_used = {}
    for t, p in plans.items():
        ok, reason = pk_is_safe(p)
        pk_used[t] = ok
        if p["pk"] and not ok:
            print("  ! %s: primary key skipped (%s)" % (t, reason))
        cur.execute(ddl_for(t, p, ok))
    print("Created %d tables." % len(plans))

    # ---- data, chunked ----
    print("\nLoading data...")
    for t, p in plans.items():
        df, cols = p["df"], p["cols"]
        n = len(df)
        if not n or not cols:
            print("  %-32s %7d rows" % (t, n))
            continue
        coerced = [coerce(df[c], p["typed"][c]) for c in cols]
        collist = ", ".join('"%s"' % c for c in cols)
        sql = 'INSERT INTO "%s" (%s) VALUES %%s' % (t, collist)
        done = 0
        for start in range(0, n, INSERT_CHUNK):
            end = min(start + INSERT_CHUNK, n)
            batch = list(zip(*[col[start:end] for col in coerced]))
            execute_values(cur, sql, batch, page_size=1000)
            done += len(batch)
            if n > INSERT_CHUNK:
                print("    %-30s %7d / %d" % (t, done, n), end="\r")
        print("  %-32s %7d rows loaded (%d cols)   " % (t, done, len(cols)))
    pg.commit()

    # ---- FKs + indexes last, each independent so dirty refs can't abort the load ----
    pg.autocommit = True
    added = skipped = 0
    for t, p in plans.items():
        for col, tgt in p["fks"]:
            if tgt not in plans or not pk_used.get(tgt):
                continue
            tgt_pk = plans[tgt]["pk"][0]
            name = ident("fk_%s_%s" % (t, col))
            try:
                cur.execute('ALTER TABLE "%s" ADD CONSTRAINT "%s" FOREIGN KEY ("%s") '
                            'REFERENCES "%s" ("%s")' % (t, name, col, tgt, tgt_pk))
                added += 1
            except psycopg2.Error as e:
                skipped += 1
                print("  ! FK skipped %s.%s -> %s : %s" % (t, col, tgt, str(e).splitlines()[0]))
            # index the FK column regardless — the agent joins on these constantly
            try:
                cur.execute('CREATE INDEX IF NOT EXISTS "%s" ON "%s" ("%s")'
                            % (ident("ix_%s_%s" % (t, col)), t, col))
            except psycopg2.Error:
                pass
    print("\nForeign keys: %d added, %d skipped (orphaned refs)." % (added, skipped))

    for t in plans:
        cur.execute('ANALYZE "%s"' % t)     # planner stats, so EXPLAIN is meaningful
    print("Analyzed %d tables." % len(plans))

    cur.close()
    pg.close()
    print("\nDone — Supabase now holds %d tables / %d columns." % (len(plans), tot_keep))


if __name__ == "__main__":
    main()
