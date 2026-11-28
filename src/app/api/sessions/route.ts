import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import {
  badRequest,
  haversineM,
  randomSecret,
  requireUser,
  serverError,
  unauthorized,
} from '@/lib/hajira'

/** Beyond this drift (m) from the class's LAST GPS session, the fresh anchor
 *  is almost certainly a wrong Wi-Fi/cell lock, not a room change. The
 *  teacher gets one confirm — honest, not blocking. */
const ANCHOR_DRIFT_SUSPICION_M = 500

/** Teacher starts an attendance session (captures classroom location) */
async function POST_impl(req: NextRequest) {
  const user = await requireUser(req)
  if (!user) return unauthorized()
  if (user.role !== 'TEACHER') return badRequest('Only teachers can start sessions')

  const body = await req.json().catch(() => null)
  const classId = String(body?.classId || '')
  const durationSec = Math.min(Math.max(Number(body?.durationSec) || 120, 30), 600)
  const radiusM = Math.min(Math.max(Number(body?.radiusM) || 100, 30), 1000)
  let requireGps = !!body?.requireGps
  let requireCode = body?.requireCode === undefined ? true : !!body.requireCode
  let autoPresence = !!body?.autoPresence
  const lat = body?.lat == null ? null : Number(body.lat)
  const lng = body?.lng == null ? null : Number(body.lng)
  // Accuracy (m) of the teacher's own fix — stored with the session so the
  // fence can forgive the anchor's error too, not only the student's.
  const accRaw = body?.anchorAcc == null ? null : Number(body.anchorAcc)
  const anchorAcc = accRaw != null && Number.isFinite(accRaw) ? Math.max(0, accRaw) : null
  // The teacher confirmed "start anyway" after a drift warning.
  const force = body?.force === true

  const cls = await db.class.findUnique({ where: { id: classId || 'none' } })
  if (!cls) return badRequest('Class not found')
  if (cls.teacherId !== user.id) return badRequest('You are not the teacher of this class')

  // prevent duplicate active session for same class
  const active = await db.session.findFirst({
    where: { classId, status: 'ACTIVE', endsAt: { gt: new Date() } },
  })
  if (active) {
    return NextResponse.json({ session: active, warning: 'A session is already active' })
  }

  let warning: string | undefined
  if (requireGps && (lat == null || lng == null)) {
    requireGps = false
    warning = 'Location unavailable — session started without GPS verification'
  }

  // ANCHOR SANITY CHECK — the fence is centred on ONE fix from the teacher's
  // phone. If that fix came from a stale Wi-Fi database (common indoors in
  // BD), the fence sits kilometres from the real room and every honest
  // student gets flagged. This class has met in the same room all semester:
  // when the fresh anchor is far from the last known one, say so BEFORE the
  // session poisons attendance — the teacher retries the GPS or confirms.
  if (
    requireGps &&
    !force &&
    lat != null &&
    lng != null &&
    Number.isFinite(lat) &&
    Number.isFinite(lng)
  ) {
    const last = await db.session.findFirst({
      where: { classId, lat: { not: null }, lng: { not: null }, anchorForced: false },
      orderBy: { startedAt: 'desc' },
      select: { lat: true, lng: true, startedAt: true },
    })
    if (last?.lat != null && last?.lng != null) {
      const driftM = haversineM(last.lat, last.lng, lat, lng)
      if (driftM > ANCHOR_DRIFT_SUSPICION_M) {
        return NextResponse.json(
          {
            error:
              `Your GPS lock looks wrong — it is ~${Math.round(driftM)} m from where this class last met. ` +
              'Retry with a fresh GPS fix, or start anyway if you really moved.',
            anchorSuspicious: true,
            driftM: Math.round(driftM),
            lastStartedAt: last.startedAt,
          },
          { status: 409 }
        )
      }
    }
  }

  // AUTO PRESENCE — passive attendance. It is built on the GPS fence (the
  // students' reported location IS the proof), so without a fence the mode
  // is meaningless: degrade honestly to a normal session. It also never
  // shows a code — nothing to scan, nothing to type.
  if (autoPresence && !requireGps) {
    autoPresence = false
    requireCode = !!body?.requireCode
    warning = 'Auto attendance needs the classroom location — started as a normal session instead'
  }
  if (autoPresence) {
    requireCode = false
  }

  const endsAt = new Date(Date.now() + durationSec * 1000)
  const session = await db.session.create({
    data: {
      classId,
      secret: randomSecret(),
      lat,
      lng,
      anchorAcc,
      anchorForced: requireGps && force,
      radiusM,
      requireGps,
      requireCode,
      autoPresence,
      durationSec,
      endsAt,
      status: 'ACTIVE',
    },
  })

  return NextResponse.json({ session, warning })
}

export async function POST(req: NextRequest) {
  try {
    return await POST_impl(req)
  } catch (e) {
    return serverError(e)
  }
}
