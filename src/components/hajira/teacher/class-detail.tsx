'use client'

import * as React from 'react'

import {
  ArrowLeft,
  CalendarClock,
  Download,
  Globe,
  KeyRound,
  Loader2,
  Play,
  Radar,
  Radio,
  ScanLine,
  Search,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
} from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { api, downloadBlob, getBestPosition, getSocket, type TeacherClassDetailData } from '@/lib/hajira-client'
import TimetableEditor from '@/components/hajira/teacher/timetable-editor'
import {
  fmtDateTime,
  CodeChip,
  EmptyState,
  ScrollList,
  SessionStatusBadge,
  useHajiraToasts,
} from '@/components/hajira/shared'

export default function TeacherClassDetail({
  classId,
  onBack,
  onLive,
}: {
  classId: string
  onBack: () => void
  onLive: (sessionId: string) => void
}) {
  const { ok, err } = useHajiraToasts()
  const [data, setData] = React.useState<TeacherClassDetailData | null>(null)
  const [loading, setLoading] = React.useState(true)

  // start-session form
  const [durationSec, setDurationSec] = React.useState('120')
  const [radius, setRadius] = React.useState(100)
  const [requireGps, setRequireGps] = React.useState(true)
  const [requireCode, setRequireCode] = React.useState(true)
  const [autoPresence, setAutoPresence] = React.useState(false)
  const [starting, setStarting] = React.useState(false)
  const [exporting, setExporting] = React.useState(false)

  // add-students dialog
  const [studentsOpen, setStudentsOpen] = React.useState(false)
  const [studentsText, setStudentsText] = React.useState('')
  const [adding, setAdding] = React.useState(false)

  // roster management
  const [rosterSearch, setRosterSearch] = React.useState('')
  const [removing, setRemoving] = React.useState<{ id: string; name: string } | null>(null)
  const [removeBusy, setRemoveBusy] = React.useState(false)

  // danger zone — delete the whole class (type-to-confirm)
  const [deleteOpen, setDeleteOpen] = React.useState(false)
  const [deleteConfirm, setDeleteConfirm] = React.useState('')
  const [deleteBusy, setDeleteBusy] = React.useState(false)

  const load = React.useCallback(async () => {
    try {
      const d = await api<TeacherClassDetailData>(`/api/classes/${classId}`)
      setData(d)
    } catch (e) {
      err('Could not load the class', e instanceof Error ? e.message : undefined)
    } finally {
      setLoading(false)
    }
  }, [classId])

  React.useEffect(() => {
    load()
  }, [load])

  const startSession = async (attempt: 1 | 2 | 3 = 1, force = false) => {
    setStarting(true)
    try {
      // The teacher's fix becomes the geofence centre — a bad first fix used
      // to centre the fence kilometres away and flag every honest student.
      // Hunt for the most accurate fix before locking it in (watch-based:
      // the GPS chip converges past the first Wi-Fi answer).
      const pos = await getBestPosition({ windowMs: 8000, accTarget: 40, timeoutMs: 6000 })
      try {
        const res = await api<{
          session: { id: string; classId: string }
          warning?: string
        }>('/api/sessions', {
          method: 'POST',
          body: {
            classId,
            durationSec: Number(durationSec),
            radiusM: radius,
            requireGps,
            requireCode: autoPresence ? false : requireCode,
            autoPresence,
            lat: pos?.lat,
            lng: pos?.lng,
            anchorAcc: pos?.acc,
            force,
          },
        })
        if (res.warning) ok('Warning', res.warning)
        getSocket().emit('session:started', { classId, session: res.session })
        if (requireGps && (pos?.acc ?? 0) > 150) {
          ok(
            'Session is live!',
            `Note: your GPS was weak (±${Math.round(pos?.acc ?? 0)} m) when centering the room — it was saved with the session, so the fence forgives its error. If students are still flagged unfairly, widen the radius next session.`
          )
        } else {
          ok('Session is live!', 'Students can now check in')
        }
        onLive(res.session.id)
      } catch (e) {
        // The server checked the fresh anchor against where this class last
        // met. A big drift usually means a wrong Wi-Fi/cell lock, not a room
        // change — offer a retry with a fresh hunt, or start anyway.
        const err409 = e as Error & { status?: number }
        if (err409.status === 409 && attempt < 3 && typeof window !== 'undefined') {
          const retry = window.confirm(
            `${err409.message}\n\n` +
              'OK — try a FRESH GPS fix (step near a window, keep the phone still for a few seconds)\n' +
              'Cancel — start anyway with this location'
          )
          if (retry) {
            await startSession((attempt + 1) as 2 | 3, false)
          } else {
            await startSession(attempt, true)
          }
          return
        }
        throw e
      }
    } catch (e) {
      err('Could not start the session', e instanceof Error ? e.message : undefined)
    } finally {
      setStarting(false)
    }
  }

  const exportExcel = async () => {
    setExporting(true)
    try {
      const res = await fetch(`/api/classes/${classId}/export`)
      if (!res.ok) throw new Error('Export failed')
      const blob = await res.blob()
      downloadBlob(
        blob,
        `Hajira_${data?.cls.name.replace(/[^a-zA-Z0-9-_ ]/g, '').trim().replace(/\s+/g, '-') || 'class'}_${new Date().toISOString().slice(0, 10)}.xlsx`
      )
      ok('Present sheet downloaded', 'Grid, summary, sessions and check-in log inside')
    } catch (e) {
      err('Could not export Excel', e instanceof Error ? e.message : undefined)
    } finally {
      setExporting(false)
    }
  }

  const addStudents = async (e: React.FormEvent) => {
    e.preventDefault()
    const students = studentsText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const parts = line.split(/[,;\t]/).map((p) => p.trim())
        return { name: parts[0] ?? '', phone: (parts[1] ?? '').replace(/\D/g, '') }
      })
      .filter((s) => s.name && s.phone)

    if (students.length === 0) {
      err('Add at least one row', 'Format: name,phone — e.g. Rahim Uddin,01712345678')
      return
    }

    setAdding(true)
    try {
      const res = await api<{ added: number; skipped: number }>(
        `/api/classes/${classId}/students`,
        { method: 'POST', body: { students } }
      )
      ok(
        `${res.added} added${res.skipped ? `, ${res.skipped} skipped` : ''}`,
        res.skipped ? 'Rows that were duplicates or malformed were skipped' : undefined
      )
      setStudentsText('')
      setStudentsOpen(false)
      await load()
    } catch (e) {
      err('Could not add students', e instanceof Error ? e.message : undefined)
    } finally {
      setAdding(false)
    }
  }

  /** Teacher-side recovery: clear a student's password + device binding. */
  const resetStudentPassword = async (student: { id: string; name: string }) => {
    const confirmed = window.confirm(
      `Reset password for ${student.name}?\n\nThey will sign in next with their phone number + a NEW password. Their current password and device binding stop working.`
    )
    if (!confirmed) return
    try {
      const res = await api<{ message: string }>(
        `/api/classes/${classId}/students/${student.id}/reset`,
        { method: 'POST' }
      )
      ok('Password reset', res.message)
    } catch (e) {
      err('Could not reset password', e instanceof Error ? e.message : undefined)
    }
  }

  /** Delete the entire class — roster, sessions and every check-in, forever. */
  const deleteClass = async () => {
    if (!data) return
    setDeleteBusy(true)
    try {
      const res = await api<{ deleted: boolean; checkIns: number; message: string }>(
        `/api/classes/${classId}`,
        { method: 'DELETE' }
      )
      ok('Class deleted', res.message)
      setDeleteOpen(false)
      onBack() // bumps the list reload key so the class vanishes immediately
    } catch (e) {
      err('Could not delete the class', e instanceof Error ? e.message : undefined)
      setDeleteBusy(false)
    }
  }

  /** Remove the student from THIS class (their other classes stay intact). */
  const removeStudent = async () => {
    if (!removing) return
    setRemoveBusy(true)
    try {
      const res = await api<{ removedCheckIns: number; message: string }>(
        `/api/classes/${classId}/students/${removing.id}`,
        { method: 'DELETE' }
      )
      ok(
        `${removing.name} removed`,
        res.removedCheckIns > 0
          ? `Their ${res.removedCheckIns} check-in${res.removedCheckIns > 1 ? 's' : ''} in this class were also cleared`
          : 'They are no longer on this class roster'
      )
      setRemoving(null)
      await load()
    } catch (e) {
      err('Could not remove the student', e instanceof Error ? e.message : undefined)
    } finally {
      setRemoveBusy(false)
    }
  }

  if (loading) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-9 w-40" />
        <Skeleton className="h-24 rounded-xl" />
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-72 rounded-xl" />
          <Skeleton className="h-72 rounded-xl" />
        </div>
      </div>
    )
  }

  if (!data) {
    return (
      <EmptyState
        icon={Radio}
        title="This class is unavailable"
        hint="Refresh the page and try again."
      />
    )
  }

  return (
    <section aria-label={data.cls.name} className="flex flex-col gap-5">
      <Button
        variant="ghost"
        onClick={onBack}
        className="-ml-2 w-fit gap-2 text-label hover:text-heading"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden />
        All classes
      </Button>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl text-heading">{data.cls.name}</h2>
          <p className="mt-0.5 text-sm text-label">
            Teacher: {data.cls.teacherName} • {data.roster.length} students
          </p>
        </div>
        <div className="flex items-center gap-2">
          <CodeChip code={data.cls.code} />
          <Button
            variant="outline"
            size="sm"
            onClick={exportExcel}
            disabled={exporting}
            className="border-border font-semibold text-ink hover:bg-secondary"
          >
            {exporting ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <Download className="h-4 w-4" aria-hidden />
            )}
            Excel
          </Button>
        </div>
      </div>

      {/* Start session */}
      <Card className="card-3d border-gradient-amber">
        <CardContent className="flex flex-col gap-5 p-6">
          <div>
            <h3 className="flex items-center gap-2 font-semibold text-heading">
              <Play className="h-4 w-4" aria-hidden />
              Start attendance
            </h3>
            <p className="mt-0.5 text-sm text-label">
              Set the time window and verification rules, then go live.
            </p>
          </div>

          <div className="grid gap-5 sm:grid-cols-3">
            <div className="flex flex-col gap-2">
              <Label htmlFor="duration-select">Time limit</Label>
              <Select value={durationSec} onValueChange={setDurationSec}>
                <SelectTrigger id="duration-select" className="w-full bg-card">
                  <SelectValue placeholder="Pick a duration" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="60">60 seconds</SelectItem>
                  <SelectItem value="120">120 seconds</SelectItem>
                  <SelectItem value="180">180 seconds</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="radius-slider">GPS radius: {radius} m</Label>
              <Slider
                id="radius-slider"
                value={[radius]}
                onValueChange={(v) => setRadius(v[0] ?? radius)}
                min={30}
                max={300}
                step={10}
                className="mt-2 [&_[data-slot=slider-range]]:bg-gold-deep [&_[data-slot=slider-thumb]]:border-gold-deep"
                aria-label="GPS radius (meters)"
              />
            </div>

            <div className="flex flex-col gap-3">
              <div className="flex items-center gap-3">
                <Switch
                  id="gps-switch"
                  checked={requireGps}
                  onCheckedChange={(v) => {
                    setRequireGps(v)
                    // Auto attendance stands on the GPS fence — no fence, no auto
                    if (!v) setAutoPresence(false)
                  }}
                  className="data-[state=checked]:bg-ink"
                />
                <Label htmlFor="gps-switch" className="cursor-pointer font-normal">
                  Verify GPS location
                </Label>
              </div>
              <div className="flex items-center gap-3">
                <Switch
                  id="code-switch"
                  checked={requireCode && !autoPresence}
                  disabled={autoPresence}
                  onCheckedChange={(v) => {
                    setRequireCode(v)
                    if (v) setAutoPresence(false)
                  }}
                  className="data-[state=checked]:bg-ink"
                />
                <Label
                  htmlFor="code-switch"
                  className={'cursor-pointer font-normal' + (autoPresence ? ' opacity-60' : '')}
                >
                  Require QR / PIN
                </Label>
              </div>
              <div className="flex items-center gap-3">
                <Switch
                  id="auto-switch"
                  checked={autoPresence}
                  disabled={!requireGps}
                  onCheckedChange={(v) => {
                    setAutoPresence(v)
                    // Auto mode replaces the code entirely — students do nothing
                    if (v) setRequireCode(false)
                  }}
                  className="data-[state=checked]:bg-ink"
                />
                <Label
                  htmlFor="auto-switch"
                  className={'cursor-pointer font-normal' + (!requireGps ? ' opacity-60' : '')}
                >
                  Auto attendance (no taps needed)
                </Label>
              </div>
              {requireGps ? (
                <p className="text-xs leading-relaxed text-label">
                  Students must be inside the GPS radius to record clean attendance.
                </p>
              ) : (
                <p className="flex items-start gap-1.5 rounded-lg bg-gold/15 px-2.5 py-2 text-xs leading-relaxed text-ink">
                  <Globe className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                  <span>
                    <b>Remote mode</b> — students can check in from anywhere (even from home).
                    Turn this on only when you allow off-campus attendance.
                  </span>
                </p>
              )}
              {!requireCode && !autoPresence ? (
                <p className="flex items-start gap-1.5 rounded-lg bg-green/10 px-2.5 py-2 text-xs leading-relaxed text-ink">
                  <ScanLine className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                  <span>
                    <b>Location-only mode</b> — no QR or PIN is shown at all. Students see the
                    session in their app and confirm from their seats;{' '}
                    {requireGps ? 'the GPS radius decides who is present.' : 'everyone enrolled can confirm.'}
                  </span>
                </p>
              ) : null}
              {autoPresence ? (
                <p className="flex items-start gap-1.5 rounded-lg bg-green/10 px-2.5 py-2 text-xs leading-relaxed text-ink">
                  <Radar className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                  <span>
                    <b>Auto attendance</b> — students do nothing. Whoever keeps the app open
                    inside the {radius} m radius during the window is counted present
                    automatically. At the end, everyone not counted is marked absent (you can
                    still override anyone).
                  </span>
                </p>
              ) : null}
              {!requireGps ? (
                <p className="text-xs leading-relaxed text-label">
                  Auto attendance needs GPS verification — turn location back on to enable it.
                </p>
              ) : null}
            </div>
          </div>

          <p className="flex items-start gap-1.5 text-xs text-label">
            <ScanLine className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            The QR code and 6-digit PIN refresh every 30 seconds while the session is live —
            screenshots sent to absent friends stop working within half a minute.
          </p>

          <Button
            onClick={() => startSession()}
            disabled={starting}
            className="btn-3d btn-gold w-full font-semibold sm:w-fit sm:self-start"
          >
            {starting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                Getting location…
              </>
            ) : (
              <>
                <Play className="h-4 w-4" aria-hidden />
                Start session
              </>
            )}
          </Button>
        </CardContent>
      </Card>

      {/* Weekly schedule (Phase 2 — Timetable) */}
      <TimetableEditor classId={classId} />

      <div className="grid gap-5 lg:grid-cols-2">
        {/* Roster */}
        <Card className="card-3d">
          <CardContent className="flex flex-col gap-3 p-6">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 font-semibold text-heading">
                <Users className="h-4 w-4 text-label" aria-hidden />
                Students ({data.roster.length})
              </h3>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setStudentsOpen(true)}
                className="border-border text-ink hover:bg-secondary"
              >
                <UserPlus className="h-4 w-4" aria-hidden />
                Add students
              </Button>
            </div>

            {data.roster.length === 0 ? (
              <EmptyState
                icon={Users}
                title="No students yet"
                hint="Paste a CSV list to add them, or share the class code so students can join themselves."
              />
            ) : (
              <>
                {data.roster.length > 8 ? (
                  <div className="relative">
                    <Search
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-label"
                      aria-hidden
                    />
                    <Input
                      value={rosterSearch}
                      onChange={(e) => setRosterSearch(e.target.value)}
                      placeholder="Find a student…"
                      aria-label="Search students"
                      className="h-10 bg-card pl-9"
                    />
                  </div>
                ) : null}
                <ScrollList>
                  <ul className="flex flex-col gap-2">
                    {data.roster
                      .filter(
                        (s) =>
                          !rosterSearch.trim() ||
                          s.name.toLowerCase().includes(rosterSearch.trim().toLowerCase()) ||
                          s.phone.includes(rosterSearch.trim().replace(/\D/g, ''))
                      )
                      .map((s) => {
                        const pct = s.pct
                        const atRisk = typeof pct === 'number' && pct < (data.cls.threshold ?? 70)
                        return (
                          <li
                            key={s.id}
                            className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-cream-soft/60 px-3 py-2"
                          >
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gold/25 text-sm font-bold text-ink">
                              {s.name.trim().charAt(0) || '?'}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-medium text-heading">{s.name}</span>
                              <span className="block font-mono text-xs text-label">{s.phone}</span>
                            </span>
                            <span className="flex w-20 shrink-0 flex-col items-end gap-1">
                              {typeof pct === 'number' ? (
                                <>
                                  <span
                                    className={
                                      'font-mono text-xs font-bold ' +
                                      (atRisk ? 'text-amber-600' : 'text-green')
                                    }
                                  >
                                    {pct}%
                                  </span>
                                  <span className="h-1.5 w-full overflow-hidden rounded-full bg-border">
                                    <span
                                      className={
                                        'block h-full rounded-full ' + (atRisk ? 'bg-gold-deep' : 'bg-green')
                                      }
                                      style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                                    />
                                  </span>
                                </>
                              ) : (
                                <span className="text-xs text-label">No sessions</span>
                              )}
                            </span>
                            <span className="flex shrink-0 items-center">
                              <button
                                type="button"
                                onClick={() => resetStudentPassword({ id: s.id, name: s.name })}
                                aria-label={`Reset password for ${s.name}`}
                                title="Reset password (student signs in next with a new password)"
                                className="flex h-9 w-9 items-center justify-center rounded-full text-label hover:bg-rust/10 hover:text-rust"
                              >
                                <KeyRound className="h-4 w-4" aria-hidden />
                              </button>
                              <button
                                type="button"
                                onClick={() => setRemoving({ id: s.id, name: s.name })}
                                aria-label={`Remove ${s.name} from this class`}
                                title="Remove from this class"
                                className="flex h-9 w-9 items-center justify-center rounded-full text-label hover:bg-rust/10 hover:text-rust"
                              >
                                <UserMinus className="h-4 w-4" aria-hidden />
                              </button>
                            </span>
                          </li>
                        )
                      })}
                  </ul>
                </ScrollList>
              </>
            )}

            <p className="rounded-lg bg-gold/15 px-3 py-2 text-xs text-ink">
              Students can also join with code: <span className="font-mono font-bold">{data.cls.code}</span>
            </p>
          </CardContent>
        </Card>

        {/* Recent sessions */}
        <Card className="card-3d">
          <CardContent className="flex flex-col gap-3 p-6">
            <h3 className="flex items-center gap-2 font-semibold text-heading">
              <CalendarClock className="h-4 w-4 text-label" aria-hidden />
              Recent sessions
            </h3>

            {data.sessions.length === 0 ? (
              <EmptyState
                icon={CalendarClock}
                title="No sessions yet"
                hint="Start your first session from the card above."
              />
            ) : (
              <ScrollList>
                <ul className="flex flex-col gap-2">
                  {data.sessions.map((s) => {
                    const isActive = s.status === 'ACTIVE' && new Date(s.endsAt).getTime() > Date.now()
                    return (
                      <li
                        key={s.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-cream-soft/60 px-3 py-2.5"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-heading">{fmtDateTime(s.startedAt)}</p>
                          <p className="text-xs text-label">{s.presentCount} present</p>
                        </div>
                        <div className="flex items-center gap-2">
                          <SessionStatusBadge status={s.status} endsAt={s.endsAt} />
                          {isActive ? (
                            <Button
                              size="sm"
                              onClick={() => onLive(s.id)}
                              className="btn-3d btn-gold h-8 px-3"
                            >
                              <Radio className="h-3.5 w-3.5" aria-hidden />
                              View live
                            </Button>
                          ) : (
                            <Badge variant="outline" className="border-border font-normal text-label">
                              {s.presentCount}/{data.roster.length}
                            </Badge>
                          )}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </ScrollList>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Danger zone — the one destructive act a teacher can do here */}
      <Card className="card-3d border-rust/40">
        <CardContent className="flex flex-col gap-3 p-6">
          <h3 className="flex items-center gap-2 font-semibold text-rust">
            <Trash2 className="h-4 w-4" aria-hidden />
            Danger zone
          </h3>
          <p className="text-sm leading-relaxed text-label">
            Deleting this class removes its roster, every session and every check-in —
            permanently. Students&apos; accounts and other classes are not touched. Download the
            Excel archive first if you want a copy of the records.
          </p>
          <Button
            variant="outline"
            onClick={() => {
              setDeleteConfirm('')
              setDeleteOpen(true)
            }}
            className="w-fit border-rust/50 font-semibold text-rust hover:bg-rust/10 hover:text-rust"
          >
            <Trash2 className="h-4 w-4" aria-hidden />
            Delete this class
          </Button>
        </CardContent>
      </Card>

      {/* Add students dialog */}
      <Dialog open={studentsOpen} onOpenChange={setStudentsOpen}>
        <DialogContent className="dialog-sheet sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Add students</DialogTitle>
            <DialogDescription>
              One per line — format: <span className="font-mono">name,phone</span>
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={addStudents} className="flex flex-col gap-4">
            <Textarea
              value={studentsText}
              onChange={(e) => setStudentsText(e.target.value)}
              placeholder={'Rahim Uddin,01712345678\nKarim Hossain,01812345678'}
              rows={6}
              className="font-mono text-sm"
              aria-label="Student list (name,phone)"
            />
            <p className="text-xs text-label">
              Students can also join themselves with the class code:{' '}
              <span className="font-mono font-bold text-ink">{data.cls.code}</span>
            </p>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setStudentsOpen(false)}
                className="border-border hover:bg-secondary"
              >
                Cancel
              </Button>
              <Button type="submit" disabled={adding} className="btn-3d btn-ink font-semibold">
                {adding ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : 'Add'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete-class confirmation — typing the exact name is the brake */}
      <AlertDialog
        open={deleteOpen}
        onOpenChange={(o) => {
          if (!o && !deleteBusy) {
            setDeleteOpen(false)
            setDeleteConfirm('')
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {data.cls.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This erases {data.roster.length} student{data.roster.length === 1 ? '' : 's'}&apos;
              membership, {data.totalSessions ?? data.sessions.length} session
              {(data.totalSessions ?? data.sessions.length) === 1 ? '' : 's'} and every attendance
              record in this class. Nobody can undo this. Type the class name to confirm.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input
            value={deleteConfirm}
            onChange={(e) => setDeleteConfirm(e.target.value)}
            placeholder={data.cls.name}
            aria-label="Type the class name to confirm deletion"
            autoComplete="off"
            disabled={deleteBusy}
          />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteBusy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault()
                deleteClass()
              }}
              disabled={deleteBusy || deleteConfirm.trim() !== data.cls.name}
              className="bg-rust text-cream hover:bg-rust/90"
            >
              {deleteBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
              Delete forever
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Remove-student confirmation */}
      <AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              They leave this class&apos; roster and their check-ins in this class are cleared so
              the present sheet stays accurate. Their account and other classes are not touched.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removeBusy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault()
                removeStudent()
              }}
              disabled={removeBusy}
              className="bg-rust text-cream hover:bg-rust/90"
            >
              {removeBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
              Remove student
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
