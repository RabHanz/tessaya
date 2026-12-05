import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** The soul an ask is for (REQ-02-031: the envelope carries the persona). Additive. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ name: string }>`PRAGMA table_info(fabric_phone_asks)`;
  if (!columns.some((c) => c.name === "persona"))
    yield* sql`ALTER TABLE fabric_phone_asks ADD COLUMN persona TEXT`;
});
