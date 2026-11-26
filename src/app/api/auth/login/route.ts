import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { badRequest, forbidden } from '@/lib/hajira'
import { isSchemaDriftError, isTransientDbError } from '@/lib/db'
import { hashPassword, setSessionCookie, verifyPassword } from '@/lib/auth'
import { clientIp, rateLimit } from '@/lib/rate-limit'
import { normalizeBdPhone } from '@/lib/phone'

/**
 * Sign in — or create an account on first use (find-or-create with password).
 *
 * - `mode: 'signin'`  -> the account MUST already exist (clear error if not).
 * - `mode: 'signup'`  -> creates the account (clear error if it already has
 *                        a password — the user should switch to Sign in).
 * - no mode (legacy)  -> find-or-create, the pre-modes behavior.
 *
 * - Phone numbers are CANONICALIZED (01XXXXXXXXX): 015…, +880152…, 880152…
 *   and 152… all reach the same account on every device.
 * - Accounts are unique per (phone, role): one number may hold a teacher
 *   account AND a student account (pilot reality — teachers demo the
 *   student view on their own phone).
 * - New phone + role -> account created; password is set now. TEACHER role
 *   additionally requires the institute teacher key.
 * - Existing phone + role -> password must match; cross-role matches get a
 *   clear "switch the tab" error instead of a wrong-password lie.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const phone = normalizeBdPhone(String(body?.phone || ''))
    const name = String(body?.name || '').trim()
    const password = String(body?.password || '')
    const role = body?.role === 'TEACHER' ? 'TEACHER' : 'STUDENT'
    const teacherKey = String(body?.teacherKey || '').trim()
    const mode = body?.mode === 'signup' ? 'signup' : body?.mode === 'signin' ? 'signin' : null

    // Brute-force guard: per-phone AND per-IP budgets. Honest errors tell
    // the user how long to wait instead of leaving them confused.
    const byPhone = rateLimit(`login:phone:${phone || 'none'}`, 8, 5 * 60_000)
    const byIp = rateLimit(`login:ip:${clientIp(req)}`, 40, 5 * 60_000)
    const blocked = !byPhone.ok ? byPhone : !byIp.ok ? byIp : null
    if (blocked) {
      return NextResponse.json(
        { error: `Too many attempts — try again in ${Math.max(blocked.retryAfterSec, 5)} seconds` },
        { status: 429, headers: { 'Retry-After': String(Math.max(blocked.retryAfterSec, 5)) } }
      )
    }

    if (!/^\d{6,15}$/.test(phone)) {
      return badRequest('Enter a valid phone number (digits only)')
    }
    if (password.length < 4) {
      return badRequest('Password must be at least 4 characters')
    }

    // Same-role account first — a number may hold BOTH a teacher and a
    // student account, so the same-role row must always win.
    const user = await db.user.findUnique({ where: { phone_role: { phone, role } } })

    if (user) {
      // Existing account
      if (user.passwordHash) {
        if (mode === 'signup') {
          // A brand-new signup on a number that already owns this account —
          // the user almost certainly wants Sign in, not a dupe.
          return badRequest('This number already has an account — switch to "Sign in" above')
        }
        if (!verifyPassword(password, user.passwordHash)) {
          return badRequest('Wrong password for this account')
        }
        const res = NextResponse.json({
          user: { id: user.id, name: user.name, phone: user.phone, role: user.role },
        })
        setSessionCookie(res, user.id)
        return res
      }

      // Legacy account (no password yet) — claim it
      if (name && name.length >= 2 && name !== user.name) {
        return badRequest('This phone is registered with a different name')
      }
      const updated = await db.user.update({
        where: { id: user.id },
        data: { passwordHash: hashPassword(password) },
      })
      const res = NextResponse.json({
        user: { id: updated.id, name: updated.name, phone: updated.phone, role: updated.role },
      })
      setSessionCookie(res, updated.id)
      return res
    }

    // New account — but first: does this number exist under the OTHER role?
    // Then the fix is one tap — say so instead of silently creating a dupe.
    const other = await db.user.findUnique({
      where: { phone_role: { phone, role: role === 'TEACHER' ? 'STUDENT' : 'TEACHER' } },
    })
    if (other) {
      return forbidden(
        other.role === 'TEACHER'
          ? 'This number already has a TEACHER account — switch the tab on top to Teacher and sign in'
          : 'This number already has a STUDENT account — switch the tab on top to Student and sign in'
      )
    }

    // Explicit "Sign in" mode: there is no same-role account to enter, so
    // say exactly that instead of silently creating one (the #1 confusion
    // the old find-or-create form produced).
    if (mode === 'signin') {
      return NextResponse.json(
        { error: 'No account for this number — tap "New account" above to create one' },
        { status: 404 }
      )
    }

    if (!name || name.length < 2) {
      return badRequest('Enter your full name')
    }
    if (role === 'TEACHER') {
      // Bootstrap rule: the FIRST teacher of this institute signs up without
      // any key — otherwise nobody could ever create the first account.
      // Only AFTER a teacher exists do further teacher signups need the
      // shared key (TEACHER_SIGNUP_KEY env var, default 'HAJIRA-TEACHER').
      const teacherCount = await db.user.count({ where: { role: 'TEACHER' } })
      if (teacherCount > 0) {
        const expected = process.env.TEACHER_SIGNUP_KEY || 'HAJIRA-TEACHER'
        if (teacherKey !== expected) {
          return forbidden(
            'Invalid teacher key — your institute already has teacher accounts. Ask the admin who set up Hajira for the institute key. (Signing in with an existing teacher account never needs a key.)'
          )
        }
      }
    }

    const created = await db.user.create({
      data: { phone, name, role, passwordHash: hashPassword(password) },
    })
    const res = NextResponse.json({
      user: { id: created.id, name: created.name, phone: created.phone, role: created.role },
    })
    setSessionCookie(res, created.id)
    return res
  } catch (e) {
    // A dropped Turso socket is NOT "wrong credentials" — tell the truth so
    // the user retries instead of thinking their password is wrong.
    if (isTransientDbError(e)) {
      return NextResponse.json(
        { error: 'Network hiccup while signing in — please try again' },
        { status: 503 }
      )
    }
    if (isSchemaDriftError(e)) {
      // NEVER tell the user "sign in failed" for an infrastructure problem —
      // they would read it as "my password is wrong" and stay locked out.
      console.error('[api:error][login][schema-drift]', e)
      return NextResponse.json(
        { error: 'Hajira is upgrading its database — try again in a minute' },
        { status: 503 }
      )
    }
    console.error('[api:error][login]', e)
    return badRequest('Sign in failed — please try again')
  }
}
