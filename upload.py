"""
Load previous meta table entries from CSV exports into a fresh Supabase DB.

Usage:
    pip install psycopg2-binary pandas

    python load_meta_tables.py --db-url "postgresql://postgres.xxxx:PASSWORD@aws-0-ap-south-1.pooler.supabase.com:6543/postgres"

CSV files expected in the same folder as this script:
    _schema_dictionary_rows.csv
    _schema_columns_rows.csv
    _schema_synonyms_rows.csv
    _schema_synthetic_fks_rows.csv

Safe to re-run — uses ON CONFLICT DO UPDATE (upsert).
"""

import argparse
import csv
import os
import sys

# ── file paths ────────────────────────────────────────────────────────────────
HERE = os.path.dirname(os.path.abspath(__file__))

FILES = {
    "_schema_dictionary":    os.path.join(HERE, "_schema_dictionary_rows.csv"),
    "_schema_columns":       os.path.join(HERE, "_schema_columns_rows.csv"),
    "_schema_synonyms":      os.path.join(HERE, "_schema_synonyms_rows.csv"),
    "_schema_synthetic_fks": os.path.join(HERE, "_schema_synthetic_fks_rows.csv"),
}

# Columns to skip when building INSERT (generated / server-side timestamps etc.)
SKIP_COLS = {"updated_at", "updated_by"}

# Primary key(s) per table — used for ON CONFLICT clause
PKS = {
    "_schema_dictionary":    ["table_name"],
    "_schema_columns":       ["table_name", "column_name"],
    "_schema_synonyms":      ["term"],
    "_schema_synthetic_fks": ["from_table", "from_column", "to_table"],
}


def load_csv(path):
    if not os.path.exists(path):
        print(f"  ! File not found — skipping: {path}")
        return []
    with open(path, newline="", encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))
    return rows


def upsert(cur, table, rows):
    if not rows:
        print(f"  {table}: 0 rows (empty file)")
        return 0

    # Only include columns present in the CSV and not in SKIP_COLS
    all_cols = [c for c in rows[0].keys() if c not in SKIP_COLS]

    pk = PKS[table]
    non_pk = [c for c in all_cols if c not in pk]

    col_list   = ", ".join(f'"{c}"' for c in all_cols)
    placeholders = ", ".join("%s" for _ in all_cols)
    conflict   = ", ".join(f'"{c}"' for c in pk)

    if non_pk:
        update_set = ", ".join(f'"{c}" = EXCLUDED."{c}"' for c in non_pk)
        sql = (
            f'INSERT INTO "{table}" ({col_list}) VALUES ({placeholders}) '
            f'ON CONFLICT ({conflict}) DO UPDATE SET {update_set}'
        )
    else:
        # All columns are PKs — just do nothing on conflict
        sql = (
            f'INSERT INTO "{table}" ({col_list}) VALUES ({placeholders}) '
            f'ON CONFLICT ({conflict}) DO NOTHING'
        )

    count = 0
    for row in rows:
        vals = [row.get(c) or None for c in all_cols]
        # Coerce empty strings to None for cleaner DB entries
        vals = [None if v == "" else v for v in vals]
        # Boolean columns
        coerced = []
        for v in vals:
            if isinstance(v, str) and v.lower() in ("true", "false"):
                coerced.append(v.lower() == "true")
            else:
                coerced.append(v)
        cur.execute(sql, coerced)
        count += 1

    return count


def main():
    ap = argparse.ArgumentParser(description="Load OneReport meta table CSVs into Supabase.")
    ap.add_argument(
        "--db-url",
        default=os.environ.get("SUPABASE_DB_URL"),
        help="Postgres connection URI (or set SUPABASE_DB_URL env var)",
    )
    ap.add_argument(
        "--dir",
        default=HERE,
        help="Folder containing the 4 CSV files (default: same folder as this script)",
    )
    args = ap.parse_args()

    # Allow overriding CSV folder
    if args.dir != HERE:
        for table in FILES:
            fname = os.path.basename(FILES[table])
            FILES[table] = os.path.join(args.dir, fname)

    if not args.db_url:
        sys.exit(
            "No connection string.\n"
            "Pass --db-url \"postgresql://...\" or set SUPABASE_DB_URL.\n"
            "Get it from: Supabase → Project Settings → Database → URI (use Session pooler port 6543)."
        )

    import psycopg2

    print("Connecting...")
    pg = psycopg2.connect(args.db_url)
    cur = pg.cursor()

    total = 0
    for table, path in FILES.items():
        rows = load_csv(path)
        n = upsert(cur, table, rows)
        print(f"  {table:<30} {n} rows inserted/updated")
        total += n

    pg.commit()
    cur.close()
    pg.close()
    print(f"\nDone — {total} total rows loaded across 4 tables.")
    print("Now run meta_tables_update.sql in Supabase to add the new entries.")


if __name__ == "__main__":
    main()