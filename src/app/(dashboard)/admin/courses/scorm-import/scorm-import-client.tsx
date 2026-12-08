"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Package, RefreshCw, Plus, AlertTriangle } from "lucide-react";
import ScormUpload from "@/components/course/scorm-upload";
import type { ScormImportTarget } from "@/lib/scorm/client-upload";
import { findLikelyCourses, type ExistingScormCourse } from "@/lib/scorm/update-match";

type Mode = "update" | "new";
type Match = ExistingScormCourse & { lessonId: string | null };

function learnersLabel(n: number) {
  return n === 0 ? "no learners in progress" : `${n} ${n === 1 ? "learner" : "learners"} in progress`;
}

export default function ScormImportClient({ courses }: { courses: ExistingScormCourse[] }) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode | null>(courses.length ? null : "new");
  const [title, setTitle] = useState("");
  const [courseId, setCourseId] = useState("");
  const [lessonId, setLessonId] = useState("");
  // "This looks like an update to…" question, answered before the upload starts.
  const [question, setQuestion] = useState<{ file: string; matches: Match[] } | null>(null);
  const answer = useRef<((t: ScormImportTarget | null) => void) | null>(null);

  const selected = courses.find((c) => c.courseId === courseId) ?? null;
  const targetLessonId = selected ? (selected.lessons.length === 1 ? selected.lessons[0].id : lessonId) : "";

  const done = (r: { courseSlug: string }) => router.push(`/admin/courses/${r.courseSlug}/scorm`);

  const checkForDuplicate = (file: File) => {
    const matches = findLikelyCourses(file.name, title.trim() || undefined, courses);
    if (!matches.length) return Promise.resolve<ScormImportTarget | null>({ title: title.trim() || undefined });
    return new Promise<ScormImportTarget | null>((resolve) => {
      answer.current = resolve;
      setQuestion({ file: file.name, matches });
    });
  };
  const reply = (t: ScormImportTarget | null) => {
    answer.current?.(t);
    answer.current = null;
    setQuestion(null);
  };

  const choice = (m: Mode, icon: React.ReactNode, heading: string, text: string) => (
    <button
      type="button"
      onClick={() => setMode(m)}
      aria-pressed={mode === m}
      className={`flex flex-1 items-start gap-3 rounded-xl border p-4 text-left transition-colors ${
        mode === m ? "border-primary-500 bg-primary-50 ring-1 ring-primary-500" : "border-gray-200 bg-white hover:border-primary-300"
      }`}
    >
      <span className="mt-0.5 text-primary-600">{icon}</span>
      <span>
        <span className="block text-sm font-semibold text-gray-900">{heading}</span>
        <span className="mt-0.5 block text-sm text-gray-500">{text}</span>
      </span>
    </button>
  );

  return (
    <div className="mx-auto max-w-2xl space-y-6 px-4 py-6 sm:px-6">
      <div>
        <Link href="/admin/courses" className="inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-700">
          <ArrowLeft className="h-4 w-4" /> Courses
        </Link>
        <h1 className="mt-2 flex items-center gap-2 text-xl font-semibold text-gray-900">
          <Package className="h-5 w-5 text-primary-600" /> Upload a SCORM course
        </h1>
        <p className="mt-1 text-sm text-gray-500">
          Upload the .zip your authoring tool exported (Articulate Storyline/Rise, Adobe Captivate, iSpring, etc.).
        </p>
      </div>

      {courses.length > 0 && (
        <div>
          <p className="mb-2 text-sm font-medium text-gray-700">What are you uploading?</p>
          <div className="flex flex-col gap-3 sm:flex-row">
            {choice(
              "update",
              <RefreshCw className="h-5 w-5" />,
              "A new version of a course I already have",
              "Replaces the package in that course. Learners and progress stay."
            )}
            {choice("new", <Plus className="h-5 w-5" />, "A brand-new course", "Creates a new draft course.")}
          </div>
        </div>
      )}

      {mode === "update" && (
        <div className="space-y-3 rounded-xl border border-gray-200 bg-white p-4">
          <label className="block">
            <span className="text-sm font-medium text-gray-700">Which course?</span>
            <select
              value={courseId}
              onChange={(e) => {
                setCourseId(e.target.value);
                setLessonId("");
              }}
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
            >
              <option value="">Choose a course</option>
              {courses.map((c) => (
                <option key={c.courseId} value={c.courseId}>
                  {c.title} ({c.status}, {learnersLabel(c.inProgress)})
                </option>
              ))}
            </select>
          </label>
          {selected && selected.lessons.length > 1 && (
            <label className="block">
              <span className="text-sm font-medium text-gray-700">Which package in this course?</span>
              <select
                value={lessonId}
                onChange={(e) => setLessonId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
              >
                <option value="">Choose a package</option>
                {selected.lessons.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.title}
                    {l.fileName ? ` (${l.fileName})` : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          {targetLessonId ? (
            <>
              <ScormUpload key={targetLessonId} bare lessonId={targetLessonId} onUploaded={done} />
              <p className="text-xs text-gray-500">
                Nothing changes for learners yet. Next you&apos;ll preview the update and choose who gets it.
              </p>
            </>
          ) : (
            <p className="text-sm text-gray-500">Choose the course first, then drop the new .zip here.</p>
          )}
        </div>
      )}

      {mode === "new" && (
        <div className="space-y-3 rounded-xl border border-gray-200 bg-white p-4">
          <label className="block">
            <span className="text-sm font-medium text-gray-700">Course title</span>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Optional — defaults to the title in the package's manifest"
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
            />
          </label>

          {question && (
            <div role="alertdialog" aria-labelledby="dup-q" className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              <p id="dup-q" className="flex items-start gap-2 font-medium">
                <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                {question.file} looks like a new version of{" "}
                {question.matches.length === 1 ? `“${question.matches[0].title}”` : "a course you already have"}.
                Update it instead of creating a second copy?
              </p>
              <div className="flex flex-wrap gap-2">
                {question.matches.map((m) => (
                  <button
                    key={m.courseId}
                    onClick={() => {
                      if (m.lessonId) return reply({ lessonId: m.lessonId });
                      // Several packages in that course: cancel this upload and let them pick one.
                      reply(null);
                      setMode("update");
                      setCourseId(m.courseId);
                      setLessonId("");
                    }}
                    className="rounded-lg bg-primary-600 px-3 py-2 text-sm font-medium text-white hover:bg-primary-700"
                  >
                    Update “{m.title}” ({learnersLabel(m.inProgress)})
                  </button>
                ))}
                <button
                  onClick={() => reply({ title: title.trim() || undefined })}
                  className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
                >
                  No, create a new course
                </button>
                <button onClick={() => reply(null)} className="px-2 py-2 text-sm text-gray-600 hover:underline">
                  Cancel
                </button>
              </div>
            </div>
          )}

          <ScormUpload bare title={title.trim() || undefined} beforeUpload={checkForDuplicate} onUploaded={done} />
          <p className="text-xs text-gray-500">This creates a draft course. You can preview it, then publish.</p>
        </div>
      )}

      <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 text-sm text-gray-600">
        <p className="font-medium text-gray-700">Export tips</p>
        <ul className="mt-1 list-disc space-y-1 pl-5">
          <li>Publish to <strong>LMS → SCORM 1.2</strong> (most compatible) or SCORM 2004, not &quot;Web&quot;.</li>
          <li>Set the completion/reporting option you want (e.g. &quot;Passed/Incomplete&quot; for quizzes, &quot;Completed/Incomplete&quot; otherwise).</li>
          <li>Upload the .zip as exported. Don&apos;t unzip and re-zip it.</li>
        </ul>
      </div>
    </div>
  );
}
