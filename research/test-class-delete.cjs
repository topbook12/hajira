/*
 * E2E test — teacher deletes a class (cascade cleanup).
 * Local dev only (BASE = localhost:3000). Creates throwaway accounts.
 *
 * Covers:
 *  1. Teacher signup + class creation + student enrollment + student check-in
 *  2. DELETE while a live session is inside its window  -> 409 (blocked)
 *  3. DELETE after the session is closed               -> success with counts
 *  4. Cascade proof: class 404, student account survives, login works
 */
const BASE = 'http://localhost:3000'

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

const stamp = Date.now().toString().slice(-5)
const phone = () => '01799' + String(Math.floor(100000 + Math.random() * 900000))
const TEACHER = { phone: phone(), name: `Del Audit Teacher ${stamp}`, password: 'del-pass-1' }
const STUDENT = { phone: phone(), name: `Del Stu ${stamp}`, password: 'del-pass-2' }
const CLASS_NAME = `Delete Audit CSE 402 (${stamp})`

const jar = new Map()
async function req(method, path, body, who = 'teacher') {
  const cookie = jar.get(who) || ''
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : []
  for (const c of setCookie) {
    const pair = c.split(';')[0]
    if (pair.startsWith('hajira_session=')) jar.set(who, pair)
  }
  const ct = res.headers.get('content-type') || ''
  const json = ct.includes('json') ? await res.json().catch(() => null) : null
  return { status: res.status, json }
}

async function login(user, role, mode = 'signup', who = 'teacher') {
  return req(
    'POST',
    '/api/auth/login',
    {
      ...user,
      role,
      mode,
      ...(role === 'TEACHER' && mode === 'signup' ? { teacherKey: 'HAJIRA-TEACHER' } : {}),
    },
    who
  )
}

async function main() {
  // 1. setup
  const t = await login(TEACHER, 'TEACHER', 'signup')
  check('teacher signup', t.status === 200 && t.json?.user?.role === 'TEACHER', `status ${t.status}`)

  const s = await login(STUDENT, 'STUDENT', 'signup', 'student')
  check('student signup', s.status === 200 && s.json?.user?.role === 'STUDENT', `status ${s.status}`)

  const cls = await req('POST', '/api/classes', { name: CLASS_NAME })
  check('class created', cls.status === 200 && !!cls.json?.cls?.id, `status ${cls.status}`)
  const classId = cls.json?.cls?.id

  const add = await req('POST', `/api/classes/${classId}/students`, {
    students: [{ name: STUDENT.name, phone: STUDENT.phone }],
  })
  check('student enrolled', add.status === 200 && (add.json?.added ?? 0) >= 1, `status ${add.status}`)

  // student joins the roster account side too (enrollment may create a bare user)
  const sLogin = await login(STUDENT, 'STUDENT', 'signin', 'student')
  check(
    'student can sign in (account survives enrollment)',
    sLogin.status === 200,
    `status ${sLogin.status}`
  )

  // 2. live session blocks deletion
  const sess = await req('POST', '/api/sessions', {
    classId,
    durationSec: 120,
    requireGps: false,
    requireCode: false,
  })
  check('session started (no GPS/QR)', sess.status === 200 && !!sess.json?.session?.id, `status ${sess.status}`)
  const sessionId = sess.json?.session?.id

  const delLive = await req('DELETE', `/api/classes/${classId}`)
  check(
    'DELETE blocked while session is live (409)',
    delLive.status === 409,
    `status ${delLive.status} ${delLive.json?.error || ''}`
  )

  // student checks in -> one check-in row must be cascade-deleted later
  const ci = await req(
    'POST',
    '/api/checkin',
    { sessionId, deviceId: 'del-audit-device', lat: null, lng: null },
    'student'
  )
  check('student checked in', ci.status === 200 && !!ci.json?.checkIn?.id, `status ${ci.status}`)

  // 3. close session, then delete
  const close = await req('POST', `/api/sessions/${sessionId}/close`, {})
  check('session closed', close.status === 200, `status ${close.status}`)

  const del = await req('DELETE', `/api/classes/${classId}`)
  check(
    'DELETE succeeds after close',
    del.status === 200 && del.json?.deleted === true,
    `status ${del.status} ${JSON.stringify(del.json || {})}`
  )
  check(
    'cascade counts sane (1 check-in, 1 session, >=1 member)',
    del.json?.checkIns === 1 && del.json?.sessions === 1 && (del.json?.memberships ?? 0) >= 1,
    `checkIns=${del.json?.checkIns} sessions=${del.json?.sessions} members=${del.json?.memberships}`
  )

  // 4. aftermath
  const gone = await req('GET', `/api/classes/${classId}`)
  check('class is gone (404)', gone.status === 404, `status ${gone.status}`)

  const sBack = await login(STUDENT, 'STUDENT', 'signin', 'student')
  check('student account survives and signs in', sBack.status === 200, `status ${sBack.status}`)

  const me = await req('GET', '/api/me', null, 'student')
  const classGoneFromList = Array.isArray(me.json?.classes)
    ? !me.json.classes.some((c) => c.id === classId)
    : true
  check('deleted class absent from student class list', classGoneFromList, `status ${me.status}`)

  const dupDel = await req('DELETE', `/api/classes/${classId}`)
  check('re-delete is a clean 404', dupDel.status === 404, `status ${dupDel.status}`)

  const pass = results.filter((r) => r.ok).length
  console.log(`\n${pass}/${results.length} PASS`)
  process.exit(pass === results.length ? 0 : 1)
}

main().catch((e) => {
  console.error('SCRIPT ERROR', e)
  process.exit(1)
})
