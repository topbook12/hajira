/* Targeted API checks: explicit sign-in/sign-up modes + accuracy-aware GPS fence.
 * Run: node research/api-mode-gps-check.cjs  (dev server on :3000)
 */
const BASE = 'http://localhost:3000'

let pass = 0
let fail = 0
function check(name, cond, detail) {
  if (cond) {
    pass++
    console.log('PASS', name + (detail ? ` — ${detail}` : ''))
  } else {
    fail++
    console.log('FAIL', name + (detail ? ` — ${detail}` : ''))
  }
}

function jar() {
  return { cookie: '' }
}

async function call(j, path, body, method) {
  const res = await fetch(BASE + path, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(j.cookie ? { Cookie: j.cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const setCookie = res.headers.getSetCookie?.() ?? []
  for (const c of setCookie) {
    if (c.startsWith('hajira_session=')) j.cookie = c.split(';')[0]
  }
  const data = await res.json().catch(() => null)
  return { status: res.status, data }
}

async function main() {
  const t = Date.now().toString(36).slice(-6)
  const teacher = { ...jar() }
  const s1 = { ...jar() }
  const s2 = { ...jar() }
  const s3 = { ...jar() }

  /* ---- 1. login modes ---- */
  const phoneT = '019' + t + '01'
  const phone1 = '019' + t + '11'
  const phone2 = '019' + t + '22'
  const phone3 = '019' + t + '33'

  let r = await call(jar(), '/api/auth/login', {
    phone: phone1, password: 'pass1234', role: 'STUDENT', mode: 'signin',
  })
  check('signin on unknown number -> 404 with guidance', r.status === 404 && /No account for this number/.test(r.data?.error ?? ''), `status=${r.status}`)

  r = await call(s1, '/api/auth/login', {
    phone: phone1, name: 'Mode Test One', password: 'pass1234', role: 'STUDENT', mode: 'signup',
  })
  check('signup creates account', r.status === 200 && r.data?.user?.role === 'STUDENT', `status=${r.status}`)

  r = await call(jar(), '/api/auth/login', {
    phone: phone1, name: 'Duplicate Try', password: 'pass9999', role: 'STUDENT', mode: 'signup',
  })
  check('signup on existing number -> switch-to-signin error', r.status === 400 && /already has an account/.test(r.data?.error ?? ''), `status=${r.status}`)

  r = await call(jar(), '/api/auth/login', {
    phone: phone1, password: 'wrongpass', role: 'STUDENT', mode: 'signin',
  })
  check('signin with wrong password -> honest error', r.status === 400 && /Wrong password/.test(r.data?.error ?? ''), `status=${r.status}`)

  r = await call(s1, '/api/auth/login', {
    phone: phone1, password: 'pass1234', role: 'STUDENT', mode: 'signin',
  })
  check('signin with correct password -> logged in', r.status === 200 && r.data?.user?.name === 'Mode Test One', `status=${r.status}`)

  r = await call(teacher, '/api/auth/login', {
    phone: phoneT, name: 'Mode Teacher', password: 'teachpass', role: 'TEACHER', mode: 'signup', teacherKey: 'HAJIRA-TEACHER',
  })
  check('teacher signup with key', r.status === 200 && r.data?.user?.role === 'TEACHER', `status=${r.status}`)

  /* ---- 2. class + students + accuracy-aware session ---- */
  r = await call(teacher, '/api/classes', { name: `GPS Acc ${t}` })
  check('class created', r.status === 200 && r.data?.cls?.code, `status=${r.status}`)
  const classId = r.data?.cls?.id
  const classCode = r.data?.cls?.code

  // s1 already exists from the mode tests above — only s2/s3 need signup here
  for (const s of [[s2, 'Mode Test Two', phone2], [s3, 'Mode Test Three', phone3]]) {
    const rr = await call(s[0], '/api/auth/login', {
      phone: s[2], name: s[1], password: 'pass1234', role: 'STUDENT', mode: 'signup',
    })
    if (rr.status !== 200) check(`student ${s[1]} signup`, false, `status=${rr.status}`)
  }
  r = await call(teacher, `/api/classes/${classId}/students`, {
    students: [
      { name: 'Mode Test One', phone: phone1 },
      { name: 'Mode Test Two', phone: phone2 },
      { name: 'Mode Test Three', phone: phone3 },
    ],
  })
  check('roster seeded (3 students)', r.status === 200 && r.data?.added === 3, `added=${r.data?.added}`)

  const classroom = { latitude: 23.7307, longitude: 90.3923 }
  r = await call(teacher, '/api/sessions', {
    classId, durationSec: 120, radiusM: 100, requireGps: true, requireCode: false,
    lat: classroom.latitude, lng: classroom.longitude,
  })
  check('session live (location-only, radius 100)', r.status === 200 && r.data?.session?.id, `status=${r.status}`)
  const sessionId = r.data?.session?.id

  // ~180 m north of the classroom, phone claims ±150 m accuracy:
  // measured 180 m > radius, but 180 - 150 = 30 m plausible -> PRESENT + note
  const nearNorth = { latitude: classroom.latitude + 180 / 111_320, longitude: classroom.longitude }
  r = await call(s1, '/api/checkin', { sessionId, lat: nearNorth.latitude, lng: nearNorth.longitude, acc: 150, deviceId: `dev-${t}-1` })
  const flags1 = Array.isArray(r.data?.checkIn?.flags) ? r.data.checkIn.flags : []
  check('180 m away + ±150 m acc -> PRESENT (tolerance)', r.status === 200 && r.data?.checkIn?.status === 'PRESENT', `status=${r.status}`)
  check('tolerance note recorded for teacher', flags1.some((f) => /GPS accuracy ±150 m/.test(f)), (flags1[0] ?? 'no note').slice(0, 80))

  // 1000 m away with the same claimed accuracy: 1000 - 150 = 850 m -> FLAGGED
  const farNorth = { latitude: classroom.latitude + 1000 / 111_320, longitude: classroom.longitude }
  r = await call(s2, '/api/checkin', { sessionId, lat: farNorth.latitude, lng: farNorth.longitude, acc: 150, deviceId: `dev-${t}-2` })
  check('1000 m away + ±150 m acc -> still FLAGGED', r.status === 200 && r.data?.checkIn?.status === 'FLAGGED', `status=${r.status}`)

  // same seat as the teacher, tight accuracy -> clean PRESENT, no flags
  r = await call(s3, '/api/checkin', { sessionId, lat: classroom.latitude, lng: classroom.longitude, acc: 10, deviceId: `dev-${t}-3` })
  const flags3 = Array.isArray(r.data?.checkIn?.flags) ? r.data.checkIn.flags : []
  check('same seat + ±10 m acc -> clean PRESENT', r.status === 200 && r.data?.checkIn?.status === 'PRESENT' && flags3.length === 0, `flags=${flags3.length}`)

  /* ---- 3. close session (teacher) ---- */
  r = await call(teacher, `/api/sessions/${sessionId}/close`, {})
  check('session closed', r.status === 200, `status=${r.status}`)

  console.log('')
  console.log(`===== RESULT: ${pass} passed, ${fail} failed =====`)
  process.exit(fail ? 1 : 0)
}

main().catch((e) => {
  console.error('runner error', e)
  process.exit(1)
})
