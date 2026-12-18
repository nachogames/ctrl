import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A chat group's icon and color, folded by ThreadGroupStore; older rows have none.
  yield* sql`
    ALTER TABLE projection_thread_groups ADD COLUMN icon_json TEXT
  `;
});
