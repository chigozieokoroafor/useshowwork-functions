// Local web server only. Never supply the shared URL to migration or seed commands.
function sharedOptions() {
  const { PrismaPg } = require("@prisma/adapter-pg");
  const { Pool } = require("pg");
  const url = new URL(process.env.SHOWWORK_SHARED_DATA_URL);
  if (
    process.env.NODE_ENV !== "development" ||
    url.protocol !== "postgresql:" ||
    !url.hostname.endsWith(".supabase.com")
  )
    throw Error("Unexpected shared database configuration");
  // Every statement runs on a pinned connection inside a read-only transaction,
  // including when the upstream endpoint uses transaction pooling.
  class ReadOnlyPool extends Pool {
    async query(statement) {
      const connection = await super.connect();
      try {
        await connection.query("BEGIN READ ONLY");
        return await read(connection, statement);
      } finally {
        try {
          await connection.query("ROLLBACK");
          connection.release();
        } catch {
          connection.release(true);
        }
      }
    }
    async connect() {
      const connection = await super.connect();
      let started = false;
      return {
        async query(statement) {
          const sql = statement.text.trim();
          if (!started && /^BEGIN;?$/i.test(sql)) {
            started = true;
            return connection.query({ ...statement, text: "BEGIN READ ONLY" });
          }
          if (!started) throw Error("Read-only transaction required");
          if (/^(COMMIT|ROLLBACK);?$/i.test(sql)) {
            started = false;
            return connection.query({ ...statement, text: "ROLLBACK" });
          }
          return read(connection, statement);
        },
        release() {
          connection.release(started);
        },
      };
    }
  }
  const pool = new ReadOnlyPool({
    host: url.hostname,
    port: Number(url.port),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.slice(1),
    ssl: {
      rejectUnauthorized: true,
      ca: require("node:fs").readFileSync(
        require("node:path").resolve("scripts/diagnostics/prod-ca-2021.crt"),
      ),
    },
    max: 5,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 30000,
  });
  pool.on("error", () =>
    console.warn("Shared database connection interrupted"),
  );
  return {
    adapter: new PrismaPg(pool),
    omit: {
      socialConnection: { commentsSyncedAt: true, commentRevision: true, commentSyncFailedAt: true },
      socialAccountPost: { commentThumbnail: true },
      socialPostComment: {
        knowledgeVersion: true,
        assignedTo: true,
        resolvedAt: true,
        replyBy: true,
        automatic: true,
        hidden: true,
        liked: true,
        avatar: true,
        originalUrl: true,
        leadId: true,
      },
    },
  };
}
function read(connection, statement) {
  // Nest reporting CTEs inside SELECT so only a single subquery can run.
  if (/^\s*WITH (?:events|payments) AS \(/i.test(statement.text)) {
    statement = { ...statement, text: "SELECT * FROM (" + statement.text + ") AS report" };
  }
  if (
    !/^\s*SELECT\s/i.test(statement.text) ||
    statement.text.replace(/;\s*$/, "").includes(";")
  )
    throw Error(
      "Only individual SELECT statements are available in local preview",
    );
  return connection.query({ ...statement, queryMode: "extended" });
}
module.exports = { sharedOptions };
