import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** How much a soul's lived moment weighs (REQ-04-097): recall ranks by it, a high one does not fade. Additive. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ name: string }>`PRAGMA table_info(fabric_memory_items)`;
  if (!columns.some((c) => c.name === "importance"))
    yield* sql`ALTER TABLE fabric_memory_items ADD COLUMN importance REAL`;
});
