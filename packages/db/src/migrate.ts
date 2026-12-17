import { openDatabase } from "./index.js";

const { sqlite } = await openDatabase();
try {
  console.log("SQLite schema is up to date.");
} finally {
  sqlite.close();
}
