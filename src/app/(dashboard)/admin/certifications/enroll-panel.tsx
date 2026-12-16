'use client';

import { useEffect, useState } from 'react';
import { Loader2, Search, X, CheckCircle2, AlertTriangle } from 'lucide-react';
import { Modal } from '@/components/ui/modal';

interface Person {
  id: string;
  name: string;
  email: string;
}

interface CourseOutcome {
  courseId: string;
  title: string;
  result: 'enrolled' | 'already' | 'blocked' | 'error';
  reason?: string;
  /** Held back by a prerequisite: enrolled automatically once it is met. */
  waiting?: boolean;
}

type EmailOutcome = 'emailed' | 'emailed_setup' | 'no_inbox' | 'failed';

interface EnrollResponse {
  results: { userId: string; name: string; courses: CourseOutcome[]; email?: EmailOutcome }[];
  enrolled: number;
  already: number;
  blocked: number;
  failed: number;
  skipped: number;
}

interface EnrollPanelProps {
  certificationId: string;
  certificationName: string;
  isOpen: boolean;
  onClose: () => void;
}

const MAX_PEOPLE = 50;

function outcomeText(c: CourseOutcome) {
  if (c.result === 'enrolled') return 'Enrolled';
  if (c.result === 'already') return 'Already enrolled';
  if (c.result === 'blocked') {
    const why = c.reason || 'Not enrolled';
    return c.waiting ? `${why}. They will be enrolled and emailed when they have.` : why;
  }
  return 'Could not enroll. Try again.';
}

function emailText(e: EmailOutcome | undefined) {
  if (e === 'emailed') return 'Emailed';
  if (e === 'emailed_setup') return 'Emailed, with a link to set their password';
  if (e === 'no_inbox') return 'Not emailed: this account has no email address';
  if (e === 'failed') return 'The email could not be sent. Let them know yourself.';
  return null;
}

/**
 * Enrolls people in the course(s) a certification needs. A certification is
 * not assigned directly: the learner takes its course(s), then the
 * certificate is issued or awarded.
 */
export default function EnrollPanel({ certificationId, certificationName, isOpen, onClose }: EnrollPanelProps) {
  const [courses, setCourses] = useState<{ id: string; title: string }[] | null>(null);
  const [missing, setMissing] = useState(0);
  const [unpublished, setUnpublished] = useState<string[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [matches, setMatches] = useState<Person[]>([]);
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState<Person[]>([]);
  const [dueDate, setDueDate] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<EnrollResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    setCourses(null);
    setLoadError(null);
    fetch(`/api/certifications/${certificationId}/enroll`)
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) setLoadError(body.error || 'Could not load the courses');
        else {
          setCourses(body.courses ?? []);
          setMissing(body.missing ?? 0);
          setUnpublished(body.unpublished ?? []);
        }
      })
      .catch(() => {
        if (!cancelled) setLoadError('Could not load the courses');
      });
    return () => {
      cancelled = true;
    };
  }, [certificationId]);

  // Search people as the admin types.
  useEffect(() => {
    const term = search.trim();
    if (term.length < 2) {
      setMatches([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(() => {
      fetch(`/api/users?search=${encodeURIComponent(term)}&limit=10`)
        .then((res) => (res.ok ? res.json() : { users: [] }))
        .then((body) => {
          if (cancelled) return;
          setMatches(
            (body.users ?? []).map((u: any) => ({
              id: u.id,
              name: `${u.first_name ?? ''} ${u.last_name ?? ''}`.trim() || u.email || u.login_id || 'Unknown',
              email: u.email ?? u.login_id ?? '',
            }))
          );
        })
        .catch(() => {
          if (!cancelled) setMatches([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [search]);

  const pickedIds = new Set(picked.map((p) => p.id));
  const full = picked.length >= MAX_PEOPLE;

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/certifications/${certificationId}/enroll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_ids: picked.map((p) => p.id), due_date: dueDate || null }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Could not enroll');
      setDone(body as EnrollResponse);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const noCourses = courses !== null && courses.length === 0;
  const pickedNames = new Map(picked.map((p) => [p.id, p.name]));
  const notMine = done ? picked.filter((p) => !done.results.some((r) => r.userId === p.id)) : [];

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Enroll in ${certificationName}`}
      size="lg"
      footer={
        done ? (
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-primary-600 px-4 py-2 text-sm font-medium text-white hover:bg-primary-700 transition-colors"
          >
            Done
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={submit}
              disabled={saving || picked.length === 0 || !courses || noCourses || missing > 0 || unpublished.length > 0}
              className="inline-flex items-center gap-2 rounded-lg bg-primary-600 px-4 py-2 text-sm font-medium text-white hover:bg-primary-700 transition-colors disabled:opacity-50"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              {picked.length > 1 ? `Enroll ${picked.length} people` : 'Enroll'}
            </button>
          </>
        )
      }
    >
      {done ? (
        <div className="space-y-4">
          <p className="text-sm text-gray-700">
            {done.enrolled} new {done.enrolled === 1 ? 'enrollment' : 'enrollments'}
            {done.already > 0 && ` · ${done.already} already enrolled`}
            {done.blocked > 0 && ` · ${done.blocked} not enrolled`}
            {done.failed > 0 && ` · ${done.failed} failed`}
          </p>
          <ul className="space-y-3">
            {done.results.map((r) => (
              <li key={r.userId} className="rounded-lg border border-gray-200 p-3">
                <p className="text-sm font-medium text-gray-900">{r.name || pickedNames.get(r.userId)}</p>
                {emailText(r.email) && (
                  <p className={r.email === 'failed' ? 'text-xs text-amber-800' : 'text-xs text-gray-500'}>{emailText(r.email)}</p>
                )}
                <ul className="mt-2 space-y-1">
                  {r.courses.map((c) => {
                    const ok = c.result === 'enrolled' || c.result === 'already';
                    return (
                      <li key={c.courseId} className="flex items-start gap-2 text-sm">
                        {ok ? (
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-600" />
                        ) : (
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                        )}
                        <span className="text-gray-700">
                          {c.title}: <span className={ok ? 'text-gray-500' : 'text-amber-800'}>{outcomeText(c)}</span>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
          {notMine.length > 0 && (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
              Not enrolled, because they are outside the people you can assign to: {notMine.map((p) => p.name).join(', ')}
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-5">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
          )}

          <div>
            <p className="text-sm font-medium text-gray-700">
              {courses && courses.length > 1 ? 'They will be enrolled in these courses' : 'They will be enrolled in this course'}
            </p>
            {loadError ? (
              <p className="mt-1 text-sm text-red-700">{loadError}</p>
            ) : courses === null ? (
              <Loader2 className="mt-2 h-4 w-4 animate-spin text-gray-400" />
            ) : noCourses ? (
              <p className="mt-1 text-sm text-amber-800">This certification has no course linked to it, so there is nothing to enroll in.</p>
            ) : (
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-gray-600">
                {courses.map((c) => (
                  <li key={c.id}>{c.title}</li>
                ))}
              </ul>
            )}
            {missing > 0 && (
              <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
                {missing === 1 ? 'A course' : `${missing} courses`} this certification needs no longer {missing === 1 ? 'exists' : 'exist'}.
                Fix the certification&apos;s courses before enrolling anyone.
              </p>
            )}
            {unpublished.length > 0 && (
              <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
                Not published yet: {unpublished.join(', ')}. Learners can&apos;t open a course until it is published, so
                publish {unpublished.length === 1 ? 'it' : 'them'} before enrolling anyone.
              </p>
            )}
            <p className="mt-2 text-xs text-gray-500">
              Each person is emailed. A course with a prerequisite they have not met is held back: they are enrolled in
              it, and emailed, when they finish the earlier course.
            </p>
          </div>

          <div>
            <label htmlFor="enroll-search" className="block text-sm font-medium text-gray-700 mb-1">
              People
            </label>
            {picked.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {picked.map((p) => (
                  <span key={p.id} className="inline-flex items-center gap-1 rounded-full bg-primary-50 px-3 py-1 text-sm text-primary-700">
                    {p.name}
                    <button
                      type="button"
                      aria-label={`Remove ${p.name}`}
                      onClick={() => setPicked((prev) => prev.filter((x) => x.id !== p.id))}
                      className="rounded-full hover:bg-primary-100"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-gray-400" />
              <input
                id="enroll-search"
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by name or email"
                className="w-full rounded-lg border border-gray-300 py-2 pl-9 pr-3 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
              />
            </div>
            {search.trim().length >= 2 && (
              <div className="mt-2 max-h-48 overflow-y-auto rounded-lg border border-gray-200">
                {searching ? (
                  <p className="px-3 py-2 text-sm text-gray-500">Searching…</p>
                ) : matches.length === 0 ? (
                  <p className="px-3 py-2 text-sm text-gray-500">No one found</p>
                ) : (
                  matches.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      disabled={pickedIds.has(m.id) || full}
                      onClick={() => setPicked((prev) => [...prev, m])}
                      className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-gray-50 disabled:cursor-default disabled:opacity-50"
                    >
                      <span className="text-gray-900">{m.name}</span>
                      <span className="text-gray-500">{pickedIds.has(m.id) ? 'Added' : m.email}</span>
                    </button>
                  ))
                )}
              </div>
            )}
            {full && <p className="mt-1 text-xs text-amber-800">Enroll at most {MAX_PEOPLE} people at a time.</p>}
          </div>

          <div>
            <label htmlFor="enroll-due" className="block text-sm font-medium text-gray-700 mb-1">
              Due date (optional)
            </label>
            <input
              id="enroll-due"
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
            />
          </div>
        </div>
      )}
    </Modal>
  );
}
