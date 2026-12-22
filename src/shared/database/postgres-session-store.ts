import type fastifySession from "@fastify/session";
import { pool } from "./pool";

type SessionStore = NonNullable<Parameters<typeof fastifySession>[1]["store"]>;
type StoredSession = Parameters<SessionStore["set"]>[1];
type StoreWithClose = SessionStore & { close: () => void };

function sessionExpiry(session: StoredSession): Date {
  const expires = session.cookie.expires;
  if (expires instanceof Date && Number.isFinite(expires.getTime())) {
    return expires;
  }

  const maxAge = session.cookie.originalMaxAge ?? session.cookie.maxAge;
  return new Date(Date.now() + (typeof maxAge === "number" && maxAge > 0 ? maxAge : 86_400_000));
}

function storeError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export function createPostgresSessionStore(
  onPruneError: (error: unknown) => void,
): StoreWithClose {
  const pruneTimer = setInterval(() => {
    void pool.query("DELETE FROM session WHERE expire <= NOW()")
      .catch(onPruneError);
  }, 60 * 60 * 1000);
  pruneTimer.unref();

  return {
    set(sessionStoreId, session, callback) {
      void pool.query(
        `INSERT INTO session (sid, sess, expire)
         VALUES ($1, $2::jsonb, $3)`,
        [sessionStoreId, JSON.stringify(session), sessionExpiry(session)],
      ).then(() => callback()).catch(error => callback(storeError(error)));
    },

    get(sessionStoreId, callback) {
      void pool.query<{ sess: StoredSession }>(
        `SELECT sess
         FROM session
         WHERE sid = $1 AND expire > NOW()`,
        [sessionStoreId],
      ).then(result => callback(null, result.rows[0]?.sess ?? null))
        .catch(error => callback(storeError(error)));
    },

    compareAndSet(sessionStoreId, expectedGeneration, session, callback) {
      void pool.query(
        `UPDATE session
         SET sess = $3::jsonb, expire = $4
         WHERE sid = $1
           AND expire > NOW()
           AND COALESCE(sess->'__fastifySessionMetadata'->>'generation', sid) = $2`,
        [sessionStoreId, expectedGeneration, JSON.stringify(session), sessionExpiry(session)],
      ).then(result => {
        if (result.rowCount !== 1) {
          callback(Object.assign(new Error("The session does not exist or has changed."), { code: "ENOENT" }));
          return;
        }
        callback();
      }).catch(error => callback(storeError(error)));
    },

    destroy(sessionStoreId, callback) {
      void pool.query("DELETE FROM session WHERE sid = $1", [sessionStoreId])
        .then(() => callback())
        .catch(error => callback(storeError(error)));
    },

    close() {
      clearInterval(pruneTimer);
    },
  };
}
