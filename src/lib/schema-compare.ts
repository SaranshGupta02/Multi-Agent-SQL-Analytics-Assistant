// Shared schema types for the Data Explorer canvas.
//
// The V2.1 source-dictionary comparison that used to live here was removed once
// the full dataset landed in Supabase: there is nothing left to diff against,
// and a baked copy of the old dictionary would only go stale and mislead.

export type SchemaColumn = {
  name: string;
  type: string;
  pk: boolean;
  fk?: string | null;
  alias?: string;
  description?: string;
  values?: string;
  group?: string;
};
export type SchemaForeignKey = { from: string; table: string; to: string };
export type SchemaTable = {
  name: string;
  description: string;
  help: string;
  rowCount: number | null;
  columns: SchemaColumn[];
  foreignKeys: SchemaForeignKey[];
};

/** Live schema shape returned by /api/schema. */
export type LiveColumn = { name: string; type: string; pk: boolean };
export type LiveTable = {
  name: string;
  description: string;
  help: string;
  rowCount: number;
  columns: LiveColumn[];
  foreignKeys: SchemaForeignKey[];
};
