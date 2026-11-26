'use client'

import * as React from 'react'

import { motion } from 'framer-motion'
import { CheckCircle2, Fingerprint, GraduationCap, KeyRound, Loader2, MapPin, Smartphone, Timer } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  api,
  bioCapabilities,
  passkeyLogin,
  setUser as persistUser,
  type HajiraUser,
  type Role,
} from '@/lib/hajira-client'
import { useHajiraToasts } from '@/components/hajira/shared'
import { openInstallGate } from '@/components/pwa/install-gate'
import { useInstallAvailable } from '@/components/pwa/install-button'

const FEATURES = [
  { icon: Fingerprint, label: 'Fingerprint verification' },
  { icon: MapPin, label: 'GPS geofence' },
  { icon: Timer, label: '1–2 minute window' },
]

export default function LoginScreen({ onLogin }: { onLogin: (u: HajiraUser) => void }) {
  const { ok, err } = useHajiraToasts()
  const installAvailable = useInstallAvailable()
  const [role, setRole] = React.useState<Role>('TEACHER')
  /** "Sign in" (existing account) vs "New account" (sign up) — explicit, so
      nobody wonders whether their login silently created a duplicate. */
  const [mode, setMode] = React.useState<'signin' | 'signup'>('signin')
  const [name, setName] = React.useState('')
  const [phone, setPhone] = React.useState('')
  const [password, setPassword] = React.useState('')
  const [teacherKey, setTeacherKey] = React.useState('')
  const [teacherExists, setTeacherExists] = React.useState<boolean | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [bioLoading, setBioLoading] = React.useState(false)

  // First-ever visit defaults to creating an account; every later visit
  // defaults to signing in. Both are always one tap apart.
  React.useEffect(() => {
    try {
      if (!window.localStorage.getItem('hajira_seen')) setMode('signup')
    } catch {
      /* private mode — keep Sign in default */
    }
  }, [])
  // Show "Sign in with fingerprint" only where it can actually work: a real
  // (non-embedded) page, WebAuthn available AND a fingerprint/face/PIN sensor
  // present. The old API-existence check kept the button visible on sensor-less
  // desktops and inside preview iframes, where tapping it always failed.
  const [bioOk, setBioOk] = React.useState(false)
  React.useEffect(() => {
    let alive = true
    bioCapabilities().then((c) => {
      if (alive) setBioOk(c.webauthn && c.platformAuthenticator && !c.inIframe)
    })
    return () => {
      alive = false
    }
  }, [])

  // Does the institute already have a teacher? The Teacher tab asks once so
  // the key field can explain itself: hidden entirely for the FIRST teacher
  // (no key needed — the #1 confusion we saw in the field), shown with real
  // instructions once teachers exist. `null` (unknown) keeps a neutral field.
  React.useEffect(() => {
    if (role !== 'TEACHER' || teacherExists !== null) return
    let alive = true
    api<{ teacherExists: boolean | null }>('/api/auth/teacher-status')
      .then((r) => {
        if (alive) setTeacherExists(r.teacherExists)
      })
      .catch(() => {
        /* stays null — neutral field, server still enforces the real rule */
      })
    return () => {
      alive = false
    }
  }, [role, teacherExists])

  const signWithFingerprint = async () => {
    setBioLoading(true)
    try {
      const u = await passkeyLogin()
      ok(`Welcome back, ${u.name}!`, 'Signed in with your fingerprint')
      onLogin(u)
    } catch (e) {
      err('Fingerprint sign-in failed', e instanceof Error ? e.message : undefined)
    } finally {
      setBioLoading(false)
    }
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const cleanName = name.trim()
    const cleanPhone = phone.replace(/\D/g, '')
    if (mode === 'signup' && cleanName.length < 2) {
      err('Enter your full name', 'It appears on the attendance sheet your teacher sees')
      return
    }
    if (password.length < 4) {
      err('Enter a password', 'At least 4 characters')
      return
    }
    if (!/^\d{6,15}$/.test(cleanPhone)) {
      err('Enter a valid phone number', 'Digits only, e.g. 01712345678')
      return
    }
    setLoading(true)
    try {
      const res = await api<{ user: HajiraUser }>('/api/auth/login', {
        method: 'POST',
        body: {
          name: cleanName,
          phone: cleanPhone,
          password,
          role,
          mode,
          teacherKey: role === 'TEACHER' && mode === 'signup' ? teacherKey.trim() : undefined,
        },
      })
      try {
        window.localStorage.setItem('hajira_seen', '1')
      } catch {
        /* ignore */
      }
      persistUser(res.user)
      ok(
        mode === 'signup' ? `Account created — welcome, ${res.user.name}!` : `Welcome, ${res.user.name}!`,
        res.user.role === 'TEACHER' ? 'Signed in as teacher' : 'Signed in as student'
      )
      onLogin(res.user)
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Something went wrong'
      // Sign in on a number with no account yet — flip to New account for them
      if (message.includes('No account for this number')) {
        setMode('signup')
        err('No account yet', 'Tap "New account" — name, phone and a password create it instantly.')
        return
      }
      // Tried to create an account that already exists — flip to Sign in
      if (message.includes('already has an account')) {
        setMode('signin')
        err('You already have an account', 'Switched to Sign in — your phone and password will do.')
        return
      }
      // The number exists under the OTHER role — flip the tab for the user
      // instead of making them hunt for it.
      if (message.includes('TEACHER account')) {
        setRole('TEACHER')
        setMode('signin')
        err('You have a teacher account', 'Switched to Teacher — sign in there')
        return
      }
      if (message.includes('STUDENT account')) {
        setRole('STUDENT')
        setMode('signin')
        err('You have a student account', 'Switched to Student — sign in there')
        return
      }
      if (message.includes('Wrong password')) {
        err('Wrong password', 'Try again — or reset it by asking your institute admin.')
        return
      }
      if (message.includes('Invalid teacher key')) {
        err(
          'Teacher key needed',
          'Your institute already has teacher accounts. Ask the admin who set up Hajira for the key — or just sign in with your own account (signing in never needs a key).'
        )
        return
      }
      err(mode === 'signup' ? 'Could not create the account' : 'Sign in failed', message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, ease: 'easeOut' }}
      className="hero-bg mx-auto flex w-full max-w-md flex-col items-center gap-8 px-4 py-10 sm:py-14"
    >
      {/* Hero */}
      <section className="corner-glow flex flex-col items-center gap-4 text-center" aria-label="Hajira introduction">
        <span className="btn-3d flex h-16 w-16 items-center justify-center rounded-2xl bg-ink text-gold shadow-lg shadow-ink/25">
          <GraduationCap className="h-9 w-9" aria-hidden />
        </span>
        <div>
          <h1 className="font-display text-5xl tracking-tight text-heading">Hajira</h1>
          <p className="mt-2 text-sm text-label sm:text-base">
            Attendance in 60 seconds — proxy-proof, effortless.
          </p>
        </div>
        <ul className="flex flex-wrap items-center justify-center gap-2" aria-label="Features">
          {FEATURES.map((f) => (
            <li
              key={f.label}
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-xs font-medium text-ink-soft"
            >
              <f.icon className="h-3.5 w-3.5" aria-hidden />
              {f.label}
            </li>
          ))}
        </ul>
      </section>

      {/* Login card */}
      <Card className="card-3d card-inner-glow w-full">
        <CardContent className="p-6">
          {/* Step 1 — what do you want to do? Two explicit doors: enter an
              existing account, or create a new one. */}
          <div
            className="grid w-full grid-cols-2 gap-1 rounded-xl bg-secondary p-1"
            role="tablist"
            aria-label="Account action"
          >
            <button
              id="mode-signin"
              type="button"
              role="tab"
              aria-selected={mode === 'signin'}
              onClick={() => setMode('signin')}
              className={
                'h-9 rounded-lg text-sm font-semibold transition-all ' +
                (mode === 'signin' ? 'bg-card text-ink shadow-sm' : 'text-label hover:text-ink')
              }
            >
              Sign in
            </button>
            <button
              id="mode-signup"
              type="button"
              role="tab"
              aria-selected={mode === 'signup'}
              onClick={() => setMode('signup')}
              className={
                'h-9 rounded-lg text-sm font-semibold transition-all ' +
                (mode === 'signup' ? 'bg-card text-ink shadow-sm' : 'text-label hover:text-ink')
              }
            >
              New account
            </button>
          </div>

          <Tabs value={role} onValueChange={(v) => setRole(v as Role)}>
            <TabsList className="mt-4 grid w-full grid-cols-2 bg-secondary">
              <TabsTrigger value="TEACHER" className="data-[state=active]:bg-card data-[state=active]:text-ink">
                Teacher
              </TabsTrigger>
              <TabsTrigger value="STUDENT" className="data-[state=active]:bg-card data-[state=active]:text-ink">
                Student
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <form onSubmit={submit} className="mt-6 flex flex-col gap-4">
            {mode === 'signup' ? (
              <div className="flex flex-col gap-2">
                <Label htmlFor="hajira-name">Full name</Label>
                <Input
                  id="hajira-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="As it should appear on the attendance sheet"
                  autoComplete="name"
                />
              </div>
            ) : null}
            <div className="flex flex-col gap-2">
              <Label htmlFor="hajira-phone">Phone number</Label>
              <Input
                id="hajira-phone"
                type="tel"
                inputMode="numeric"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="01XXXXXXXXX"
                autoComplete="tel"
                required
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="hajira-password">Password</Label>
              <Input
                id="hajira-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'signup' ? 'Create a password (min 4 characters)' : 'Your password'}
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                minLength={4}
                required
              />
            </div>
            {role === 'TEACHER' && mode === 'signin' ? (
              <p className="flex items-center gap-1.5 rounded-lg bg-secondary px-3 py-2 text-xs text-label">
                <KeyRound className="h-3.5 w-3.5 shrink-0" aria-hidden />
                Signing in never needs the institute key — just your phone and password.
              </p>
            ) : role === 'TEACHER' && mode === 'signup' ? (
              teacherExists === false ? (
                <div
                  className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs text-emerald-900"
                  role="status"
                >
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden />
                  <span>
                    You&apos;ll be the <strong>first teacher</strong> of your institute — no key
                    needed. Just fill in your name, phone and a password.
                  </span>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  <Label htmlFor="hajira-teacher-key">
                    <KeyRound className="mr-1 inline h-3.5 w-3.5" aria-hidden />
                    {teacherExists === true ? 'Institute teacher key' : 'Teacher key'}
                    {teacherExists === true ? '' : ' '}
                    {teacherExists !== true && <span className="font-normal text-label">(optional)</span>}
                  </Label>
                  <Input
                    id="hajira-teacher-key"
                    value={teacherKey}
                    onChange={(e) => setTeacherKey(e.target.value)}
                    placeholder={teacherExists === true ? 'Ask your institute admin' : 'Leave empty if you are the first teacher'}
                    autoComplete="off"
                  />
                  <p className="text-xs text-label">
                    {teacherExists === true ? (
                      <>
                        Your institute already has teachers — new teachers need the institute key
                        from the admin who set up Hajira. <strong>Signing in never needs a key.</strong>
                      </>
                    ) : (
                      <>
                        The <strong>first teacher</strong> of your institute signs up without a key.
                        After that, new teachers need the institute key.
                      </>
                    )}
                  </p>
                </div>
              )
            ) : null}
            <Button
              type="submit"
              disabled={loading}
              className="btn-3d btn-ink mt-1 h-11 w-full text-base font-semibold"
            >
              {loading ? (
                <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
              ) : mode === 'signup' ? (
                role === 'TEACHER' ? (
                  'Create teacher account'
                ) : (
                  'Create student account'
                )
              ) : (
                'Sign in'
              )}
            </Button>

            {bioOk ? (
              <>
                <div className="flex items-center gap-2" aria-hidden>
                  <Separator className="bg-border" />
                  <span className="text-[11px] font-medium uppercase tracking-wide text-label">or</span>
                  <Separator className="bg-border" />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={signWithFingerprint}
                  disabled={bioLoading || loading}
                  className="h-11 w-full gap-2 border-border font-semibold text-ink hover:bg-secondary"
                >
                  {bioLoading ? (
                    <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
                  ) : (
                    <Fingerprint className="h-5 w-5" aria-hidden />
                  )}
                  Sign in with fingerprint
                </Button>
                <p className="text-center text-[11px] text-label">
                  Works if you saved your fingerprint on this device before.
                </p>
              </>
            ) : null}
          </form>

          <p className="mt-4 text-center text-xs text-label">
            {mode === 'signin'
              ? 'New here? Tap "New account" — your name, phone and a password create your account instantly.'
              : 'Already have an account? Tap "Sign in" — phone + password is enough.'}
          </p>
        </CardContent>
      </Card>

      {/* Install entry point — always one tap away */}
      {installAvailable ? (
        <button
          type="button"
          onClick={openInstallGate}
          className="group inline-flex items-center gap-2.5 rounded-full border border-border bg-card/90 py-2 pl-3 pr-4 shadow-sm backdrop-blur transition-all hover:-translate-y-0.5 hover:border-gold-deep hover:shadow-md"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-gold/30 text-ink">
            <Smartphone className="h-4 w-4" aria-hidden />
          </span>
          <span className="text-sm font-medium text-body">
            Install Hajira on your phone
            <span className="ml-1.5 text-xs text-label group-hover:text-ink">— one tap, full screen</span>
          </span>
        </button>
      ) : null}
    </motion.div>
  )
}
