/** One-time device pairing codes stored in D1 `pairing` (memory fallback for tests). */

export type PairingRow = {
  code: string;
  deviceId: string | null;
  token: string | null;
  expiresAt: string;
  createdAt: string;
};

export type PairingCompleteOk = { ok: true; deviceId: string; token: string };
export type PairingCompleteErr = {
  ok: false;
  status: 400 | 404;
  error: "code_required" | "code_not_found" | "code_expired" | "code_used";
};

/** In-memory fallback when D1 is unbound (unit tests). */
export const MEMORY_PAIRING: PairingRow[] = [];

export function resetMemoryPairing(): void {
  MEMORY_PAIRING.length = 0;
}

export function rememberPairing(row: PairingRow): void {
  const index = MEMORY_PAIRING.findIndex((item) => item.code === row.code);
  if (index >= 0) MEMORY_PAIRING[index] = row;
  else MEMORY_PAIRING.push(row);
}

export function findMemoryPairing(code: string): PairingRow | undefined {
  return MEMORY_PAIRING.find((row) => row.code === code);
}

function pairingFromRow(row: Record<string, unknown>): PairingRow {
  const deviceId = row.deviceId ?? row.device_id;
  const token = row.token;
  return {
    code: String(row.code ?? ""),
    deviceId: deviceId == null || deviceId === "" ? null : String(deviceId),
    token: token == null || token === "" ? null : String(token),
    expiresAt: String(row.expiresAt ?? row.expires_at ?? ""),
    createdAt: String(row.createdAt ?? row.created_at ?? ""),
  };
}

export async function persistPairing(db: D1Database | undefined, row: PairingRow): Promise<void> {
  rememberPairing(row);
  if (!db) return;
  try {
    await db
      .prepare(`INSERT INTO pairing (code, expires_at, created_at) VALUES (?, ?, ?)`)
      .bind(row.code, row.expiresAt, row.createdAt)
      .run();
  } catch {
    /* ok without D1 */
  }
}

async function loadPairing(db: D1Database | undefined, code: string): Promise<PairingRow | null> {
  if (db) {
    try {
      const row = await db
        .prepare(
          `SELECT code, device_id as deviceId, token, expires_at as expiresAt, created_at as createdAt
           FROM pairing WHERE code = ?`,
        )
        .bind(code)
        .first();
      if (row) return pairingFromRow(row as Record<string, unknown>);
      return null;
    } catch {
      /* fall through to memory */
    }
  }
  return findMemoryPairing(code) ?? null;
}

export async function completePairing(
  db: D1Database | undefined,
  code: string | undefined,
  now = new Date(),
): Promise<PairingCompleteOk | PairingCompleteErr> {
  const trimmed = code?.trim() ?? "";
  if (!trimmed) return { ok: false, status: 400, error: "code_required" };

  const row = await loadPairing(db, trimmed);
  if (!row) return { ok: false, status: 404, error: "code_not_found" };
  if (!(row.expiresAt > now.toISOString())) {
    return { ok: false, status: 400, error: "code_expired" };
  }
  if (row.deviceId || row.token) {
    return { ok: false, status: 400, error: "code_used" };
  }

  const deviceId = crypto.randomUUID();
  const token = crypto.randomUUID().replace(/-/g, "");
  const used: PairingRow = { ...row, deviceId, token };

  if (db) {
    try {
      await db
        .prepare(
          `UPDATE pairing SET device_id = ?, token = ?
           WHERE code = ? AND expires_at > ? AND device_id IS NULL AND token IS NULL`,
        )
        .bind(deviceId, token, trimmed, now.toISOString())
        .run();
      const again = await loadPairing(db, trimmed);
      if (again?.deviceId === deviceId && again.token === token) {
        rememberPairing(used);
        return { ok: true, deviceId, token };
      }
      if (!again) return { ok: false, status: 404, error: "code_not_found" };
      if (!(again.expiresAt > now.toISOString())) {
        return { ok: false, status: 400, error: "code_expired" };
      }
      return { ok: false, status: 400, error: "code_used" };
    } catch {
      /* D1 unbound: complete against memory */
    }
  }

  const memory = findMemoryPairing(trimmed);
  if (!memory) return { ok: false, status: 404, error: "code_not_found" };
  if (memory.deviceId || memory.token) {
    return { ok: false, status: 400, error: "code_used" };
  }
  rememberPairing(used);
  return { ok: true, deviceId, token };
}
