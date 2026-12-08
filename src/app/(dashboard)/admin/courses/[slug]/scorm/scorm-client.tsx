"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ExternalLink,
  Package,
  Plus,
  Rocket,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  ListChecks,
} from "lucide-react";
import ScormUpload from "@/components/course/scorm-upload";

export interface ScormLessonRow {
  id: string;
  title: string;
  moduleTitle: string;
  contentUrl: string | null;
  version: string | null;
  fileName: string | null;
  fileCount: number | null;
  uploadedAt: string | null;
}

interface Props {
  course: { id: string; title: string; slug: string; status: string };
  lessons: ScormLessonRow[];
  totalLessons: number;
  currentVersion: number | null;
  canEdit: boolean;
  /** A package changed since the live version was published (worked out on the server). */
  pendingUpdate: boolean;
  /** Learners still taking the course, on the live version or an older one. */
  learners: { onLive: number; onOlder: number };
}

type ApplyTo = "everyone" | "new_only";

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

const statusBadge: Record<string, string> = {
  published: "bg-green-50 text-green-700 ring-green-600/20",
  draft: "bg-amber-50 text-amber-700 ring-amber-600/20",
  archived: "bg-gray-100 text-gray-500 ring-gray-500/20",
};

export default function ScormManageClient({
  course,
  lessons,
  totalLessons,
  currentVersion,
  canEdit,
  pendingUpdate,
  learners,
}: Props) {
  const router = useRouter();
  const [publishing, setPublishing] = useState(false);
  const [moving, setMoving] = useState(false);
  const [applyTo, setApplyTo] = useState<ApplyTo>("everyone");
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [newLessonTitle, setNewLessonTitle] = useState("");
  const [showAdd, setShowAdd] = useState(lessons.length === 0);

  const isPublished = course.status === "published";
  const previewHref = `/learn/player/${course.id}`;

  const inProgress = learners.onLive + learners.onOlder;
  const changedSincePublish = isPublished && pendingUpdate;

  const onUploaded = () => {
    setMessage(null);
    router.refresh();
  };

  const moveLearners = async () => {
    setMoving(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/courses/${course.slug}/versions/move-learners`, { method: "POST" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Couldn't move learners");
      setMessage({
        kind: "ok",
        text: `${plural(d.learners_moved ?? 0, "learner", "learners")} moved to the live version. Their progress is kept.`,
      });
      router.refresh();
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof Error ? e.message : "Couldn't move learners" });
    } finally {
      setMoving(false);
    }
  };

  const publish = async () => {
    setPublishing(true);
    setMessage(null);
    try {
      const res = isPublished
        ? await fetch(`/api/courses/${course.slug}/versions`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ apply_to: applyTo }),
          })
        : await fetch("/api/courses", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: course.id, status: "published" }),
          });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Publish failed");
      if (d.warning) {
        setMessage({ kind: "error", text: d.warning });
        return;
      }
      setMessage({
        kind: "ok",
        text: !isPublished
          ? "Course published. Assign it or let learners enroll from the catalog."
          : applyTo === "everyone"
            ? `Update is live for everyone. ${plural(d.learners_moved ?? 0, "learner", "learners")} in progress moved to it, with their progress kept.`
            : "Update is live for new learners. Learners already in progress stay on the version they started.",
      });
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof Error ? e.message : "Publish failed" });
    } finally {
      setPublishing(false);
      router.refresh();
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-6 sm:px-6">
      <div>
        <Link href="/admin/courses" className="inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-700">
          <ArrowLeft className="h-4 w-4" /> Courses
        </Link>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-gray-900">{course.title}</h1>
            <div className="mt-1 flex items-center gap-2 text-sm text-gray-500">
              <span
                className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium capitalize ring-1 ring-inset ${statusBadge[course.status] ?? statusBadge.draft}`}
              >
                {course.status}
              </span>
              {isPublished && currentVersion !== null && <span>Live version: v{currentVersion}</span>}
              {isPublished && <span>· {plural(inProgress, "learner", "learners")} in progress</span>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <a
              href={previewHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              <ExternalLink className="h-4 w-4" /> Preview as learner
            </a>
            {canEdit && !isPublished && course.status !== "archived" && (
              <button
                onClick={publish}
                disabled={publishing || lessons.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary-600 px-3 py-2 text-sm font-medium text-white hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {publishing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Rocket className="h-4 w-4" />}
                Publish course
              </button>
            )}
          </div>
        </div>
      </div>

      {message && (
        <div
          className={`flex items-start gap-2 rounded-lg border px-4 py-3 text-sm ${
            message.kind === "ok" ? "border-green-200 bg-green-50 text-green-800" : "border-red-200 bg-red-50 text-red-800"
          }`}
        >
          {message.kind === "ok" ? <CheckCircle2 className="mt-0.5 h-4 w-4" /> : <AlertTriangle className="mt-0.5 h-4 w-4" />}
          {message.text}
        </div>
      )}

      {canEdit && changedSincePublish && (
        <section className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-amber-900">
            <AlertTriangle className="h-4 w-4" /> You have an update that isn&apos;t live yet
          </h2>
          <p className="text-sm text-amber-900">
            Preview it first. Then choose who gets it and click <strong>Publish update</strong>.
          </p>
          <fieldset className="space-y-2">
            <legend className="sr-only">Who gets this update</legend>
            <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-amber-200 bg-white p-3 text-sm">
              <input
                type="radio"
                name="apply-to"
                className="mt-0.5"
                checked={applyTo === "everyone"}
                onChange={() => setApplyTo("everyone")}
              />
              <span>
                <strong>Everyone</strong>
                {inProgress > 0
                  ? `: new learners, and the ${plural(inProgress, "learner", "learners")} already in progress. They keep their progress.`
                  : ". (Nobody is in the middle of this course right now.)"}
                <span className="block text-xs text-gray-500">Best for fixes and re-exports of the same course.</span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-amber-200 bg-white p-3 text-sm">
              <input
                type="radio"
                name="apply-to"
                className="mt-0.5"
                checked={applyTo === "new_only"}
                onChange={() => setApplyTo("new_only")}
              />
              <span>
                <strong>New learners only</strong>. Learners in progress finish the version they started.
                <span className="block text-xs text-gray-500">
                  Best when you&apos;ve added, removed or reordered content, which could confuse someone mid-course.
                </span>
              </span>
            </label>
          </fieldset>
          <button
            onClick={publish}
            disabled={publishing}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary-600 px-3 py-2 text-sm font-medium text-white hover:bg-primary-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {publishing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Rocket className="h-4 w-4" />}
            Publish update
          </button>
        </section>
      )}

      {canEdit && isPublished && !changedSincePublish && learners.onOlder > 0 && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-200 bg-white p-4 text-sm text-gray-700">
          <span>
            {plural(learners.onOlder, "learner is", "learners are")} still on an older version of this course.
          </span>
          <button
            onClick={moveLearners}
            disabled={moving}
            className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            {moving && <Loader2 className="h-4 w-4 animate-spin" />}
            Move them to the live version (progress kept)
          </button>
        </section>
      )}

      {!canEdit && (
        <div className="rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-600">
          Only an admin or the course&apos;s creator can change its SCORM packages.
        </div>
      )}

      <section className="space-y-4">
        {lessons.map((l) => (
          <div key={l.id} className="rounded-xl border border-gray-200 bg-white p-4">
            <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="flex items-center gap-2 text-sm font-semibold text-gray-900">
                  <Package className="h-4 w-4 text-primary-600" />
                  {l.title}
                </h2>
                <p className="mt-0.5 text-xs text-gray-500">
                  {l.moduleTitle}
                  {l.version && ` · SCORM ${l.version}`}
                  {l.fileName && ` · ${l.fileName}`}
                  {l.uploadedAt && ` · uploaded ${new Date(l.uploadedAt).toLocaleString()}`}
                </p>
              </div>
            </div>
            {canEdit && (
              <ScormUpload
                bare
                lessonId={l.id}
                initialUrl={l.contentUrl}
                onUploaded={onUploaded}
              />
            )}
          </div>
        ))}

        {canEdit &&
          (showAdd ? (
            <div className="rounded-xl border border-gray-200 bg-white p-4">
              <h2 className="mb-1 text-sm font-semibold text-gray-900">
                {lessons.length === 0 ? "Add a SCORM package" : "Add another SCORM package"}
              </h2>
              <p className="mb-3 text-xs text-gray-500">
                Adds a new lesson at the end of the course
                {totalLessons > 0 ? ` (currently ${totalLessons} lesson${totalLessons === 1 ? "" : "s"})` : ""}.
              </p>
              <input
                type="text"
                value={newLessonTitle}
                onChange={(e) => setNewLessonTitle(e.target.value)}
                placeholder="Lesson title (optional — defaults to the package's title)"
                className="mb-3 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
              />
              <ScormUpload
                bare
                courseId={course.id}
                title={newLessonTitle || undefined}
                onUploaded={() => {
                  setNewLessonTitle("");
                  setShowAdd(false);
                  onUploaded();
                }}
              />
            </div>
          ) : (
            <button
              onClick={() => setShowAdd(true)}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-primary-600 hover:text-primary-700"
            >
              <Plus className="h-4 w-4" /> Add another SCORM package to this course
            </button>
          ))}
      </section>

      <section className="rounded-xl border border-gray-200 bg-white p-4">
        <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold text-gray-900">
          <ListChecks className="h-4 w-4 text-primary-600" /> Before you publish
        </h2>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-gray-600">
          <li>
            Click <strong>Preview as learner</strong> and play through to the end. Preview never records progress.
          </li>
          <li>
            For a real tracking test, enroll a test account, take the course, close it midway and reopen it. It
            should resume where you left off. Then finish it and check the lesson shows as complete with a score.
          </li>
          <li>
            Publish. To update a live course, drop the new .zip on its package above, preview it, then choose who gets it
            and click <strong>Publish update</strong>.
          </li>
        </ol>
      </section>
    </div>
  );
}
