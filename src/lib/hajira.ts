import crypto from 'node:crypto'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getUserIdFromRequest } from '@/lib/auth'
import { isSchemaDriftError, isTransientDbError } from '@/lib/db'

export const SLOT_MS = 30_000 // rotating QR/PIN changes every 30 seconds

/* -------------------------- auth helpers (cookie) -------------------------- */

export async function requireUser(req: NextRequest) {
  const uid = getUserIdFromRequest(req)
  if (!uid) return null
  const user = await db.user.findUnique({ where: { id: uid } })
  return user
}

export function unauthorized() {
  return NextResponse.json({ error: 'Sign in required' }, { status: 401 })
}

export function forbidden(msg = 'Not allowed') {
  return NextResponse.json({ error: msg }, { status: 403 })
}

export function badRequest(msg: string) {
  return NextResponse.json({ error: msg }, { status: 400 })
}

/**
 * Last-resort error boundary for route handlers. With the retry layer in
 * db.ts most transient Turso blips self-heal; whatever still reaches here
 * gets a clear, honest message instead of an empty 500 page.
 */
export function serverError(e: unknown) {
  console.error('[api:error]', e)
  if (isTransientDbError(e)) {
    return NextResponse.json(
      { error: 'The network hiccuped while reaching the database — please try again' },
      { status: 503 }
    )
  }
  if (isSchemaDriftError(e)) {
    return NextResponse.json(
      { error: 'Hajira is upgrading its database — try again in a minute' },
      { status: 503 }
    )
  }
  return NextResponse.json(
    { error: 'Something went wrong on our side — please try again' },
    { status: 500 }
  )
}

/* ---------- geo ---------- */

export function haversineM(lat1: number, lng1: number, lat2: number, lng2: number) {
  const R = 6371000
  const toRad = (d: number) => (d * Math.PI) / 180
  const dLat = toRad(lat2 - lat1)
  const dLng = toRad(lng2 - lng1)
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(a))
}

/* ---------- GPS fence with accuracy tolerance ---------- */

/**
 * Phone GPS is never exact — indoors the browser often reports ±100 m or
 * worse, which used to flag students sitting right next to the teacher
 * ("my device is beside me but it says I am far away"). The fence therefore
 * judges the BEST plausible position: measured distance minus the reported
 * GPS accuracy. The subtraction is capped so nobody can claim their way in
 * from a genuinely far location — and when the tolerance did the crossing,
 * an honest note is recorded for the teacher to review.
 */
export const GPS_ACCURACY_TOLERANCE_M = 150

/** Combined student+anchor tolerance can never exceed this (anti-cheat cap). */
export const GPS_TOTAL_TOLERANCE_CAP_M = 200

/**
 * Judge a student fix against the classroom fence — with BOTH error sources
 * priced in:
 *
 *  - the STUDENT's fix accuracy (reported by their phone), and
 *  - the ANCHOR's accuracy — the teacher's own GPS fix when the session
 *    started, which used to be treated as a perfect point.
 *
 * "Two phones side by side, system says far apart" is the classic signature
 * of exactly this: the student's fix is ±80 m and the teacher's anchor was
 * ±120 m, so the raw distance between two people in the SAME room reads
 * ~200 m. Subtracting only the student's tolerance flagged them anyway.
 */
export function fenceVerdict(
  fenceLat: number,
  fenceLng: number,
  radiusM: number,
  lat: number,
  lng: number,
  accM?: number | null,
  anchorAccM?: number | null
) {
  const distM = Math.round(haversineM(fenceLat, fenceLng, lat, lng) * 10) / 10
  const acc = accM != null && Number.isFinite(accM) ? Math.max(0, accM) : 0
  const anchorAcc = anchorAccM != null && Number.isFinite(anchorAccM) ? Math.max(0, anchorAccM) : 0
  const tol = Math.min(
    Math.min(acc, GPS_ACCURACY_TOLERANCE_M) + Math.min(anchorAcc, GPS_ACCURACY_TOLERANCE_M),
    GPS_TOTAL_TOLERANCE_CAP_M
  )
  const effM = Math.max(0, distM - tol)
  const ok = effM <= radiusM
  const accUsed = ok && distM > radiusM
  return { distM, effM, ok, accUsed }
}

/** Honest flag line for the roster/Excel: distance + accuracy context. */
export function fenceFlagText(distM: number, accM?: number | null) {
  const base = `Outside classroom range (~${Math.round(distM)} m)`
  const acc = accM != null && Number.isFinite(accM) ? Math.max(0, accM) : 0
  return acc > 0 ? `${base}, GPS accuracy ±${Math.round(acc)} m` : base
}

/* ---------- rotating QR / PIN (TOTP-style slots) ---------- */

export function slotOf(now = Date.now()) {
  return Math.floor(now / SLOT_MS)
}

export function sigOf(secret: string, sessionId: string, slot: number) {
  return crypto
    .createHmac('sha256', secret)
    .update(`${sessionId}:${slot}`)
    .digest('hex')
}

export function pinOf(secret: string, sessionId: string, slot: number) {
  const sig = sigOf(secret, sessionId, slot)
  const n = parseInt(sig.slice(0, 8), 16) % 1_000_000
  return n.toString().padStart(6, '0')
}

export function payloadOf(secret: string, sessionId: string, slot: number) {
  return `ATT1.${sessionId}.${slot}.${sigOf(secret, sessionId, slot)}`
}

export function validSlots(now = Date.now()) {
  const t = slotOf(now)
  return [t, t - 1] // current + previous (clock-skew tolerance)
}

/** Accepts either full QR payload "ATT1.<sessionId>.<slot>.<sig>" or a 6-digit PIN */
export function verifyCode(
  code: string,
  session: { id: string; secret: string }
): { ok: boolean; method: 'QR' | 'PIN'; slot?: number } {
  const trimmed = (code || '').trim()
  if (!trimmed) return { ok: false, method: 'PIN' }
  const parts = trimmed.split('.')
  if (parts.length === 4 && parts[0] === 'ATT1' && parts[1] === session.id) {
    const slot = Number(parts[2])
    if (
      Number.isInteger(slot) &&
      validSlots().includes(slot) &&
      parts[3] === sigOf(session.secret, session.id, slot)
    ) {
      return { ok: true, method: 'QR', slot }
    }
    return { ok: false, method: 'QR' }
  }
  if (/^\d{6}$/.test(trimmed)) {
    for (const s of validSlots()) {
      if (pinOf(session.secret, session.id, s) === trimmed) {
        return { ok: true, method: 'PIN', slot: s }
      }
    }
    return { ok: false, method: 'PIN' }
  }
  return { ok: false, method: 'PIN' }
}

/* ---------- etag / 304 polling ---------- */

/**
 * Strong ETag for a JSON payload. Poll-heavy dashboards send this back as
 * If-None-Match on the next tick: when nothing changed the server answers
 * 304 with NO body, so "the same check every few seconds" stops moving
 * bytes entirely (mobile data for students, bandwidth on the host).
 */
export function etagOf(payload: unknown): string {
  return `"${crypto.createHash('sha1').update(JSON.stringify(payload)).digest('hex')}"`
}

/** True when the client already holds this exact payload. */
export function notModified(req: NextRequest, etag: string): boolean {
  const inm = req.headers.get('if-none-match')
  if (!inm) return false
  return inm.split(',').some((t) => t.trim().replace(/^W\//, '') === etag)
}

/** An honest, body-less 304 that carries the ETag for the next round. */
export function notModifiedResponse(etag: string) {
  return new NextResponse(null, { status: 304, headers: { ETag: etag } })
}

/* ---------- misc ---------- */

export function randomClassCode() {
  return crypto.randomBytes(4).toString('hex').toUpperCase().slice(0, 6)
}

export function randomSecret() {
  return crypto.randomBytes(24).toString('hex')
}

/**
 * AUTO PRESENCE sweep — when an auto-attendance session's window is over
 * (or the teacher ends it early), every roster student who was never seen
 * inside the window is marked ABSENT explicitly. The report and Excel
 * already show implicit 'A' for missing students, so this is a display /
 * transparency upgrade for the live roster — and it is idempotent: running
 * it twice never duplicates rows (unique sessionId+studentId).
 */
export async function sweepAutoAbsences(sessionId: string, classId: string) {
  const roster = await db.membership.findMany({
    where: { classId },
    select: { studentId: true },
  })
  const seen = await db.checkIn.findMany({
    where: { sessionId },
    select: { studentId: true },
  })
  const have = new Set(seen.map((s) => s.studentId))
  let absentCount = 0
  for (const m of roster) {
    if (have.has(m.studentId)) continue
    try {
      await db.checkIn.create({
        data: {
          sessionId,
          studentId: m.studentId,
          status: 'ABSENT',
          method: 'AUTO',
          gpsOk: false,
        },
      })
      absentCount++
    } catch {
      /* P2002 race — another client swept first; that row is good enough */
    }
  }
  return absentCount
}
