import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** The device an ask came from (REQ-02-042: "here" is the vessel he used). Additive. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ name: string }>`PRAGMA table_info(fabric_phone_asks)`;
  if (!columns.some((c) => c.name === "vessel"))
    yield* sql`ALTER TABLE fabric_phone_asks ADD COLUMN vessel TEXT`;
});
