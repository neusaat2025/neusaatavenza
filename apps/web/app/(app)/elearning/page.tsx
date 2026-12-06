"use client";

import { useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  GraduationCap, Plus, CheckCircle2, XCircle, FileText, Play,
  Presentation, Video, Trash2, ArrowUp, ArrowDown, Upload,
  Search, Pencil, RotateCcw, Check, X, Lock, Eye,
} from "lucide-react";
import {
  fetchCourses, fetchCourse, createCourse, updateCourse, deleteCourse,
  addCourseContent, updateCourseContent, deleteCourseContent, uploadLearningFile, fetchLearningContentBlobUrl,
  addCourseQuestion, deleteCourseQuestion, updateCourseQuestion, submitQuiz, fetchCourseResults,
  saveLearningProgress, fetchAttemptReview,
  buildPeriodLabel, formatPeriodLabel,
  type Course, type LearningPeriod, type LearningAudience, type LearningContentType, type LearningContent,
} from "@/lib/api";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { SearchInput } from "@/components/ui/SearchInput";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import { Badge } from "@/components/ui/Badge";
import { usePermStore } from "@/stores/permStore";

const PERIOD_LABEL: Record<LearningPeriod, string> = {
  monthly: "Monthly", quarterly: "Quarterly", yearly: "Yearly",
};

const AUDIENCE_LABEL: Record<LearningAudience, string> = {
  all: "Everyone", mr: "Field reps (MR)", manager: "Managers",
};

const CONTENT_ICON: Record<LearningContentType, typeof FileText> = {
  pdf: FileText, ppt: Presentation, video: Video,
};

/** Map a picked file to the content type the API accepts, or null if unsupported. */
function contentTypeForFile(file: File): LearningContentType | null {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "pdf") return "pdf";
  if (ext === "ppt" || ext === "pptx") return "ppt";
  if (["mp4", "mov", "m4v", "webm"].includes(ext)) return "video";
  return null;
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong. Please try again.";
}

/**
 * Opens course material in a new tab. Content is served from an auth-gated
 * API route rather than a direct storage link, so we fetch it as a blob
 * (attaching the bearer token) and open an object URL instead of using a
 * plain <a href> — a direct link would hit the API with no Authorization
 * header and get a 401.
 */
function OpenContentButton({ content, courseId, onProgress, className, children }: {
  content: LearningContent;
  /** Absent in admin management views, where progress is not the learner's. */
  courseId?: string;
  onProgress?: () => void;
  className?: string;
  children: ReactNode;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function open() {
    setError(null);
    setLoading(true);
    try {
      const url = await fetchLearningContentBlobUrl(content.id);
      window.open(url, "_blank", "noopener,noreferrer");
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      // Opening it is what counts as reading it. Best-effort and deliberately
      // not awaited before the tab opens: bookkeeping must not delay the file,
      // and a failure here must not look like the file failed to load.
      if (courseId) {
        void saveLearningProgress(courseId, { contentId: content.id, completed: true })
          .then(() => onProgress?.())
          .catch(() => {});
      }
    } catch (err) {
      setError(errText(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <span className="inline-flex flex-col">
      <button type="button" onClick={open} disabled={loading} className={className}>
        {children}{loading ? "…" : ""}
      </button>
      {error && <span className="text-xs" style={{ color: "var(--pr-danger-500)" }}>{error}</span>}
    </span>
  );
}

/** Build the last N period options (current first) for the period picker. */
function periodOptions(period: LearningPeriod): Array<{ value: string; label: string }> {
  const now = new Date();
  const out: Array<{ value: string; label: string }> = [];
  const count = period === "yearly" ? 3 : period === "quarterly" ? 6 : 12;
  for (let i = 0; i < count; i++) {
    const d = new Date(now);
    if (period === "yearly") d.setFullYear(now.getFullYear() - i);
    else if (period === "quarterly") d.setMonth(now.getMonth() - i * 3);
    else d.setMonth(now.getMonth() - i);
    const value = buildPeriodLabel(period, d);
    if (!out.some((o) => o.value === value)) out.push({ value, label: formatPeriodLabel(value) });
  }
  return out;
}

/** Learner-facing status filters. Admins filter by publish state instead. */
type CourseFilter = "all" | "todo" | "passed" | "retry" | "published" | "draft";

const FILTER_LABEL: Record<CourseFilter, string> = {
  all: "All", todo: "To do", passed: "Passed", retry: "Retry",
  published: "Published", draft: "Drafts",
};

function matchesFilter(c: Course, filter: CourseFilter): boolean {
  switch (filter) {
    case "todo": return c.myStatus !== "passed" && c.myStatus !== "failed";
    case "passed": return c.myStatus === "passed";
    case "retry": return c.myStatus === "failed";
    case "published": return c.isPublished;
    case "draft": return !c.isPublished;
    default: return true;
  }
}

export default function ELearningPage() {
  const can = usePermStore((s) => s.can);
  const isAdmin = can("elearning", "write");

  const [createOpen, setCreateOpen] = useState(false);
  const [editCourse, setEditCourse] = useState<Course | null>(null);
  const [activeCourseId, setActiveCourseId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<CourseFilter>("all");

  const coursesQ = useQuery({ queryKey: ["courses"], queryFn: fetchCourses });
  const all = useMemo(() => coursesQ.data?.items ?? [], [coursesQ.data]);

  // Filters run on the loaded list — /elearning/courses takes no query
  // parameters, so there is nothing to push server-side.
  const items = useMemo(() => {
    const q = search.trim().toLowerCase();
    return all.filter((c) => {
      if (!matchesFilter(c, filter)) return false;
      if (!q) return true;
      return (
        c.title.toLowerCase().includes(q) ||
        (c.description ?? "").toLowerCase().includes(q) ||
        formatPeriodLabel(c.periodLabel).toLowerCase().includes(q)
      );
    });
  }, [all, search, filter]);

  const filters: CourseFilter[] = isAdmin
    ? ["all", "published", "draft"]
    : ["all", "todo", "passed", "retry"];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Learning"
        title="E-Learning"
        description={isAdmin ? "Publish training modules and exams for your field team." : "Complete your training modules and pass the exam."}
        actions={isAdmin ? <Button onClick={() => setCreateOpen(true)}><Plus size={16} /> New course</Button> : undefined}
      />

      {all.length > 0 && <LearningSummary courses={all} isAdmin={isAdmin} />}

      {all.length > 0 && (
        // The filters sat in a bare flex row, so the page read as a heading
        // floating above a grid with nothing holding it together. Every other
        // directory in the app anchors its controls in `.pr-toolbar` under a
        // SectionEyebrow — Doctors, Chemists, Stockists all do.
        <div className="pr-toolbar justify-between flex-wrap gap-2">
          <SectionEyebrow label="Courses" />

          <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
            <SearchInput containerClassName="min-w-56 max-w-sm flex-1" placeholder="Search courses…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search courses" />
            {filters.map((f) => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                aria-pressed={filter === f}
                className="rounded-full border px-3 py-1.5 text-xs font-medium transition-colors"
                style={{
                  borderColor: filter === f ? "var(--pr-brand-500)" : "var(--pr-border)",
                  background: filter === f ? "color-mix(in srgb, var(--pr-brand-500) 10%, transparent)" : "transparent",
                  color: filter === f ? "var(--pr-brand-600)" : "var(--pr-text-muted)",
                }}
              >
                {FILTER_LABEL[f]}
                {/* The count belongs on the filter that produces it, rather
                    than as a lone "3 of 3" adrift at the far right. */}
                <span className="ml-1.5 tabular-nums opacity-70">
                  {all.filter((c) => matchesFilter(c, f)).length}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {coursesQ.isLoading ? (
        <div className="grid gap-4 md:grid-cols-3">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-44 w-full" />)}</div>
      ) : coursesQ.isError ? (
        <FormError message={errText(coursesQ.error)} />
      ) : items.length === 0 ? (
        all.length === 0 ? (
          <EmptyState Icon={GraduationCap} title="No courses yet" description={isAdmin ? "Create a course to get started." : "No training has been published for you yet."} />
        ) : (
          <EmptyState
            Icon={GraduationCap}
            title="Nothing matches"
            description="Try a different search or filter."
            action={<Button variant="secondary" onClick={() => { setSearch(""); setFilter("all"); }}>Clear filters</Button>}
          />
        )
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {items.map((c) => (
            <CourseCard key={c.id} course={c} isAdmin={isAdmin} onOpen={() => setActiveCourseId(c.id)} />
          ))}
        </div>
      )}

      {createOpen && <CourseFormModal onClose={() => setCreateOpen(false)} onSaved={(id) => { setCreateOpen(false); setActiveCourseId(id); }} />}

      {editCourse && (
        <CourseFormModal
          course={editCourse}
          onClose={() => setEditCourse(null)}
          onSaved={() => setEditCourse(null)}
        />
      )}

      {activeCourseId && (
        <CourseDetail
          courseId={activeCourseId}
          isAdmin={isAdmin}
          onClose={() => setActiveCourseId(null)}
          onEdit={(c) => { setActiveCourseId(null); setEditCourse(c); }}
        />
      )}
    </div>
  );
}

/* ── Summary + course card ────────────────────────────────────────────────── */

/**
 * Headline figures over the grid.
 *
 * Every figure is counted from the courses already loaded, so the strip costs
 * no request and cannot disagree with the cards underneath it.
 *
 * The admin set is deliberately not "courses / published / drafts" three ways —
 * the filter row already says that. The fourth is the one that needs acting on:
 * a draft with no materials and no questions cannot be published at all, and
 * nothing on this page said so.
 */
function LearningSummary({ courses, isAdmin }: { courses: Course[]; isAdmin: boolean }) {
  const stats = useMemo(() => {
    if (isAdmin) {
      const published = courses.filter((c) => c.isPublished).length;
      const incomplete = courses.filter(
        (c) => !c.isPublished && ((c.contentCount ?? 0) === 0 || (c.questionCount ?? 0) === 0),
      ).length;
      return [
        { icon: <GraduationCap size={18} />, label: "Courses", value: String(courses.length), tone: "brand" as const },
        { icon: <Eye size={18} />, label: "Published", value: String(published), tone: "success" as const },
        { icon: <Pencil size={18} />, label: "Drafts", value: String(courses.length - published), tone: "neutral" as const },
        {
          icon: <XCircle size={18} />,
          label: "Needs content",
          value: String(incomplete),
          sub: incomplete > 0 ? "Cannot be published yet" : "All drafts are ready",
          tone: incomplete > 0 ? ("warning" as const) : ("neutral" as const),
        },
      ];
    }

    const passed = courses.filter((c) => c.myStatus === "passed").length;
    const retry = courses.filter((c) => c.myStatus === "failed").length;
    const scored = courses.filter((c) => c.myScore != null);
    const average = scored.length
      ? Math.round(scored.reduce((sum, c) => sum + (c.myScore ?? 0), 0) / scored.length)
      : null;
    return [
      { icon: <GraduationCap size={18} />, label: "Assigned", value: String(courses.length), tone: "brand" as const },
      { icon: <CheckCircle2 size={18} />, label: "Passed", value: String(passed), tone: "success" as const },
      { icon: <RotateCcw size={18} />, label: "To retry", value: String(retry), tone: retry > 0 ? ("warning" as const) : ("neutral" as const) },
      {
        icon: <Check size={18} />,
        label: "Average score",
        // Never "0%" for somebody who has not sat one — that reads as a fail.
        value: average == null ? "—" : average + "%",
        sub: average == null ? "No attempts yet" : "Across " + scored.length + " course" + (scored.length === 1 ? "" : "s"),
        tone: "info" as const,
      },
    ];
  }, [courses, isAdmin]);

  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {stats.map((s) => (
        <LearningStat key={s.label} {...s} />
      ))}
    </div>
  );
}

function LearningStat({ icon, label, value, sub, tone }: {
  icon: ReactNode;
  label: string;
  value: string;
  sub?: string;
  tone: "brand" | "success" | "warning" | "info" | "neutral";
}) {
  const color = {
    brand: "var(--pr-brand-500)",
    success: "var(--pr-success-500)",
    warning: "var(--pr-warning-500)",
    info: "var(--pr-info-500)",
    neutral: "var(--pr-text-muted)",
  }[tone];

  return (
    <div className="pr-card flex items-start gap-3 p-4">
      <span
        className="mt-0.5 shrink-0 rounded-lg p-2"
        style={{ background: "color-mix(in srgb, " + color + " 12%, transparent)", color }}
      >
        {icon}
      </span>
      <div className="min-w-0">
        <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>{label}</p>
        <p className="mt-0.5 truncate text-lg font-bold tabular-nums" style={{ color: "var(--pr-text-primary)" }}>{value}</p>
        {sub && <p className="truncate text-xs" style={{ color: "var(--pr-text-secondary)" }}>{sub}</p>}
      </div>
    </div>
  );
}

/**
 * One course in the grid.
 *
 * The old card was a period badge, a status badge pushed to the far right by
 * `justify-between`, a title, and two grey sentences. With three courses the
 * page was mostly empty space, and the two counts that matter most — how much
 * of a course is built, or how much of it you have got through — were buried
 * mid-sentence in one of those grey lines.
 */
function CourseCard({ course: c, isAdmin, onOpen }: {
  course: Course;
  isAdmin: boolean;
  onOpen: () => void;
}) {
  const materials = c.contentCount ?? 0;
  const questions = c.questionCount ?? 0;
  // A draft with nothing in it is the one state an admin has to act on, so the
  // card names which half is missing rather than leaving two zeroes to be read.
  const missing = isAdmin && !c.isPublished
    ? [materials === 0 ? "materials" : null, questions === 0 ? "questions" : null].filter(Boolean)
    : [];

  const done = c.completedCount ?? 0;
  const progress = materials > 0 ? Math.round((done / materials) * 100) : null;

  const status = isAdmin
    ? { label: c.isPublished ? "Published" : "Draft", tone: c.isPublished ? ("success" as const) : ("neutral" as const) }
    : c.myStatus === "passed" ? { label: "Passed", tone: "success" as const }
      : c.myStatus === "failed" ? { label: "Retry", tone: "warning" as const }
        : { label: "Not started", tone: "neutral" as const };

  return (
    <button
      onClick={onOpen}
      className="pr-card flex flex-col gap-3 p-5 text-left transition hover:-translate-y-0.5"
    >
      <div className="flex items-start gap-3">
        {/* A visual anchor. Without it every card read as a block of text and
            the grid had nothing for the eye to land on. */}
        <span
          className="shrink-0 rounded-lg p-2"
          style={{
            background: "color-mix(in srgb, var(--pr-brand-500) 12%, transparent)",
            color: "var(--pr-brand-600)",
          }}
        >
          <GraduationCap size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-semibold">{c.title}</h3>
          <p className="truncate text-xs" style={{ color: "var(--pr-text-muted)" }}>
            {PERIOD_LABEL[c.period]}{c.periodLabel ? " · " + formatPeriodLabel(c.periodLabel) : ""}
          </p>
        </div>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>

      {c.description && (
        <p className="line-clamp-2 text-sm" style={{ color: "var(--pr-text-secondary)" }}>{c.description}</p>
      )}

      {/* Learner progress through the materials. Counted server-side, so it
          survives a reinstall and cannot disagree with mobile. */}
      {!isAdmin && progress != null && (
        <div>
          <div className="mb-1 flex items-center justify-between text-xs" style={{ color: "var(--pr-text-secondary)" }}>
            <span>{done} of {materials} read</span>
            <span className="tabular-nums">{progress}%</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full" style={{ background: "var(--pr-surface-raised)" }}>
            <div
              className="h-full rounded-full"
              style={{
                width: progress + "%",
                background: progress === 100 ? "var(--pr-success-500)" : "var(--pr-brand-500)",
              }}
            />
          </div>
        </div>
      )}

      <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
        <span className="inline-flex items-center gap-1">
          <FileText size={12} aria-hidden /> {materials} material{materials === 1 ? "" : "s"}
        </span>
        <span className="inline-flex items-center gap-1">
          <Check size={12} aria-hidden /> {questions} question{questions === 1 ? "" : "s"}
        </span>
        <span className="inline-flex items-center gap-1">
          <Lock size={12} aria-hidden /> Pass {c.passScore}%
        </span>
        {c.myScore != null && (
          <span
            className="inline-flex items-center gap-1 font-semibold"
            style={{ color: c.myScore >= c.passScore ? "var(--pr-success-500)" : "var(--pr-warning-500)" }}
          >
            Scored {c.myScore}%
          </span>
        )}
      </div>

      {missing.length > 0 && (
        <p className="text-xs font-medium" style={{ color: "var(--pr-warning-500)" }}>
          Add {missing.join(" and ")} before publishing
        </p>
      )}
    </button>
  );
}

/* ── Create / edit course ─────────────────────────────────────────────────── */

/**
 * One form for both paths.
 *
 * Editing was impossible before: the detail modal could only publish,
 * unpublish or delete, so fixing a typo in a title — or correcting a pass mark
 * or audience after publishing — meant deleting the course and rebuilding it,
 * losing every attempt with it. `PATCH /elearning/courses/:id` has always
 * accepted all of these fields.
 */
function CourseFormModal({ course, onClose, onSaved }: {
  course?: Course;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const qc = useQueryClient();
  const isEdit = !!course;
  const [period, setPeriod] = useState<LearningPeriod>(course?.period ?? "monthly");
  const [periodLabel, setPeriodLabel] = useState(
    () => course?.periodLabel || buildPeriodLabel(course?.period ?? "monthly", new Date())
  );
  const [form, setForm] = useState({
    title: course?.title ?? "",
    description: course?.description ?? "",
    passScore: course?.passScore ?? 60,
    // A set, because one course routinely targets reps *and* their managers —
    // which the single value could not express, so an author had to duplicate
    // the course. Falls back to the legacy scalar for a course saved before it.
    audiences: (course?.audiences?.length
      ? course.audiences
      : [course?.audience ?? "all"]) as LearningAudience[],
  });

  const options = useMemo(() => {
    const base = periodOptions(period);
    // An older course's own period key may fall outside the rolling window;
    // keep it selectable so editing something else doesn't silently move it.
    if (isEdit && course!.periodLabel && course!.period === period && !base.some((o) => o.value === course!.periodLabel)) {
      return [{ value: course!.periodLabel, label: formatPeriodLabel(course!.periodLabel) }, ...base];
    }
    return base;
  }, [period, isEdit, course]);

  // Keep the selected period key valid whenever the period type changes.
  function changePeriod(next: LearningPeriod) {
    setPeriod(next);
    setPeriodLabel(next === course?.period && course?.periodLabel ? course.periodLabel : buildPeriodLabel(next, new Date()));
  }

  const createM = useMutation({
    mutationFn: async () => {
      const input = {
        title: form.title.trim(),
        description: form.description.trim() || undefined,
        period,
        periodLabel,
        passScore: form.passScore,
        audiences: form.audiences,
      };
      if (isEdit) {
        await updateCourse(course!.id, { ...input, description: form.description.trim() });
        return { id: course!.id };
      }
      return createCourse(input);
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["courses"] });
      if (isEdit) qc.invalidateQueries({ queryKey: ["course", course!.id] });
      onSaved(res.id);
    },
  });

  return (
    <Modal open onClose={onClose} title={isEdit ? "Edit course" : "New course"}>
      <form onSubmit={(e) => { e.preventDefault(); createM.mutate(); }} className="space-y-4">
        <FormError message={createM.isError ? errText(createM.error) : null} />

        <Field label="Title" htmlFor="c-title" required>
          <input id="c-title" className="pr-input" required minLength={2} value={form.title} onChange={(e) => setForm((s) => ({ ...s, title: e.target.value }))} />
        </Field>

        <Field label="Description" htmlFor="c-desc">
          <textarea id="c-desc" className="pr-input" rows={3} maxLength={2000} value={form.description} onChange={(e) => setForm((s) => ({ ...s, description: e.target.value }))} />
        </Field>

        <div className="grid grid-cols-2 gap-4">
          <Field label="Period" htmlFor="c-period">
            <select id="c-period" className="pr-input" value={period} onChange={(e) => changePeriod(e.target.value as LearningPeriod)}>
              <option value="monthly">Monthly</option>
              <option value="quarterly">Quarterly</option>
              <option value="yearly">Yearly</option>
            </select>
          </Field>
          <Field label={period === "yearly" ? "Year" : period === "quarterly" ? "Quarter" : "Month"} htmlFor="c-plabel">
            <select id="c-plabel" className="pr-input" value={periodLabel} onChange={(e) => setPeriodLabel(e.target.value)}>
              {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </Field>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <Field label="Pass score (%)" htmlFor="c-pass">
            <input id="c-pass" className="pr-input" type="number" min={0} max={100} value={form.passScore} onChange={(e) => setForm((s) => ({ ...s, passScore: Number(e.target.value) }))} />
          </Field>
          <Field label="Audience" htmlFor="c-aud">
            <div id="c-aud" className="flex flex-wrap gap-1.5">
              {(["all", "mr", "manager"] as LearningAudience[]).map((value) => {
                const on = form.audiences.includes(value);
                return (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setForm((st) => {
                      // "Everyone" is exclusive: a course for everybody *and*
                      // managers is a course for everybody, and the server
                      // collapses the pair — so showing both selected would
                      // display a state it will not store.
                      if (value === "all") return { ...st, audiences: ["all"] as LearningAudience[] };
                      const next = st.audiences.filter((a) => a !== "all");
                      const toggled = next.includes(value)
                        ? next.filter((a) => a !== value)
                        : [...next, value];
                      // Never nothing: a course for nobody is not worth saving.
                      return { ...st, audiences: (toggled.length ? toggled : ["all"]) as LearningAudience[] };
                    })}
                    className="rounded-full border px-3 py-1 text-xs"
                    style={{
                      borderColor: on ? "var(--pr-brand-500)" : "var(--pr-border)",
                      background: on ? "var(--pr-brand-50)" : "transparent",
                      color: on ? "var(--pr-brand-700)" : "var(--pr-text-secondary)",
                      fontWeight: on ? 600 : 400,
                    }}
                    aria-pressed={on}
                  >
                    {AUDIENCE_LABEL[value]}
                  </button>
                );
              })}
            </div>
          </Field>
        </div>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={createM.isPending} disabled={form.title.trim().length < 2}>{isEdit ? "Save changes" : "Create"}</Button>
        </div>
      </form>
    </Modal>
  );
}

/* ── Course detail: admin editing + questions/results, rep exam-taking ────── */

function CourseDetail({ courseId, isAdmin, onClose, onEdit }: {
  courseId: string;
  isAdmin: boolean;
  onClose: () => void;
  onEdit: (course: Course) => void;
}) {
  const qc = useQueryClient();
  const courseQ = useQuery({ queryKey: ["course", courseId], queryFn: () => fetchCourse(courseId) });
  const course = courseQ.data;

  // Answers are keyed by question id — the API scores by id, not position.
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [result, setResult] = useState<{ score: number; passed: boolean; correct: number; total: number; attemptId?: string } | null>(null);
  /// The attempt whose answers are open for review, if any.
  const [reviewId, setReviewId] = useState<string | null>(null);
  /// The question open for inline editing, held as a working copy so a
  /// half-finished edit is never written back to the list.
  const [editingQ, setEditingQ] = useState<
    { id: string; text: string; options: string[]; correctIndex: number } | null
  >(null);
  const [newQ, setNewQ] = useState({ text: "", options: ["", "", "", ""], correctIndex: 0 });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["course", courseId] });
    qc.invalidateQueries({ queryKey: ["courses"] });
  };

  const publishM = useMutation({
    mutationFn: (isPublished: boolean) => updateCourse(courseId, { isPublished }),
    onSuccess: refresh,
  });

  const addQM = useMutation({
    mutationFn: () => addCourseQuestion(courseId, { text: newQ.text.trim(), options: newQ.options.map((o) => o.trim()).filter(Boolean), correctIndex: newQ.correctIndex }),
    onSuccess: () => { refresh(); setNewQ({ text: "", options: ["", "", "", ""], correctIndex: 0 }); },
  });

  const deleteQM = useMutation({
    mutationFn: (questionId: string) => deleteCourseQuestion(questionId),
    onSuccess: refresh,
  });

  // Only delete existed before, so correcting a typo meant deleting the
  // question and retyping it — which lost its place in the paper.
  const editQM = useMutation({
    mutationFn: (q: { id: string; text: string; options: string[]; correctIndex: number }) =>
      updateCourseQuestion(q.id, { text: q.text, options: q.options, correctIndex: q.correctIndex }),
    onSuccess: () => { refresh(); setEditingQ(null); },
  });

  const deleteM = useMutation({
    mutationFn: () => deleteCourse(courseId),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["courses"] }); onClose(); },
  });

  const submitM = useMutation({
    mutationFn: () => submitQuiz(courseId, answers),
    onSuccess: (res) => {
      setResult({ score: res.score, passed: res.passed, correct: res.correct, total: res.total, attemptId: res.attemptId });
      qc.invalidateQueries({ queryKey: ["courses"] });
    },
  });

  const resultsQ = useQuery({
    queryKey: ["course-results", courseId],
    queryFn: () => fetchCourseResults(courseId),
    enabled: isAdmin,
  });

  const questions = course?.questions ?? [];
  const validOptions = newQ.options.map((o) => o.trim()).filter(Boolean);
  // The marked answer must survive dropping blank options.
  const correctIsBlank = !newQ.options[newQ.correctIndex]?.trim();

  return (
    <Modal open onClose={onClose} title={course?.title ?? "Course"} maxWidth={720}>
      {courseQ.isLoading || !course ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="info">{PERIOD_LABEL[course.period]}{course.periodLabel ? ` · ${formatPeriodLabel(course.periodLabel)}` : ""}</Badge>
            <Badge tone="neutral">
              {(course.audiences?.length ? course.audiences : [course.audience])
                .map((a) => AUDIENCE_LABEL[a] ?? a)
                .join(" + ")}
            </Badge>
            <Badge tone={course.isPublished ? "success" : "neutral"}>{course.isPublished ? "Published" : "Draft"}</Badge>
            <Badge tone="neutral">Pass {course.passScore}%</Badge>
          </div>

          {course.description && <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>{course.description}</p>}

          {isAdmin ? (
            <>
              <CourseContentManager courseId={courseId} contents={course.contents ?? []} onChanged={refresh} />

              <div>
                <h4 className="mb-2 text-sm font-semibold">Questions ({questions.length})</h4>
                {questions.length === 0 && (
                  <p className="mb-2 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                    Add at least one question — a course can&apos;t be published without an assessment.
                  </p>
                )}
                {/* `DELETE /elearning/questions/:id` has always existed but had
                    no client, so a mistyped question could only be fixed by
                    deleting the whole course and losing its attempts. */}
                <ul className="mb-3 space-y-1 text-sm">
                  {questions.map((q, i) => (
                    editingQ?.id === q.id ? (
                      <li key={q.id} className="rounded-lg border p-2.5" style={{ borderColor: "var(--pr-brand-500)" }}>
                        <QuestionEditor
                          draft={editingQ}
                          onChange={setEditingQ}
                          saving={editQM.isPending}
                          error={editQM.isError ? errText(editQM.error) : null}
                          onCancel={() => setEditingQ(null)}
                          onSave={() => editQM.mutate(editingQ)}
                        />
                      </li>
                    ) : (
                    <li key={q.id} className="flex items-start gap-2 rounded-lg px-2 py-1.5" style={{ background: "var(--pr-surface-raised)" }}>
                      <span className="min-w-0 flex-1">
                        {i + 1}. {q.text}
                        {q.correctIndex != null && q.options[q.correctIndex] && (
                          <span className="ml-2 text-xs" style={{ color: "var(--pr-success-500)" }}>
                            ✓ {q.options[q.correctIndex]}
                          </span>
                        )}
                      </span>
                      <button
                        type="button"
                        aria-label={`Edit question ${i + 1}`}
                        onClick={() => setEditingQ({
                          id: q.id, text: q.text, options: [...q.options],
                          correctIndex: q.correctIndex ?? 0,
                        })}
                        className="shrink-0 p-1"
                        style={{ color: "var(--pr-brand-600)", cursor: "pointer" }}
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete question ${i + 1}`}
                        disabled={deleteQM.isPending}
                        onClick={() => deleteQM.mutate(q.id)}
                        className="shrink-0 p-1 disabled:opacity-40"
                        style={{ color: "var(--pr-danger-500)", cursor: "pointer" }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </li>
                    )
                  ))}
                </ul>
                <FormError message={deleteQM.isError ? errText(deleteQM.error) : null} />
                <div className="space-y-2 rounded-lg border p-3" style={{ borderColor: "var(--pr-border)" }}>
                  <FormError message={addQM.isError ? errText(addQM.error) : null} />
                  <input className="pr-input" placeholder="Question text" value={newQ.text} onChange={(e) => setNewQ((s) => ({ ...s, text: e.target.value }))} />
                  <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>Select the radio next to the correct answer.</p>
                  {newQ.options.map((opt, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <input type="radio" name="correct" aria-label={`Mark option ${i + 1} correct`} checked={newQ.correctIndex === i} onChange={() => setNewQ((s) => ({ ...s, correctIndex: i }))} />
                      <input className="pr-input" placeholder={`Option ${i + 1}`} value={opt} onChange={(e) => setNewQ((s) => { const o = [...s.options]; o[i] = e.target.value; return { ...s, options: o }; })} />
                    </div>
                  ))}
                  {correctIsBlank && validOptions.length >= 2 && (
                    <p className="text-xs" style={{ color: "var(--pr-danger-500)" }}>The option marked correct is empty — fill it in or mark a different one.</p>
                  )}
                  <Button
                    size="sm"
                    loading={addQM.isPending}
                    disabled={!newQ.text.trim() || validOptions.length < 2 || correctIsBlank}
                    onClick={() => addQM.mutate()}
                  >
                    Add question
                  </Button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant={course.isPublished ? "secondary" : "primary"}
                  loading={publishM.isPending}
                  disabled={!course.isPublished && questions.length === 0}
                  onClick={() => publishM.mutate(!course.isPublished)}
                >
                  {course.isPublished ? "Unpublish" : "Publish"}
                </Button>
                <Button size="sm" variant="outline" onClick={() => onEdit(course)}>
                  <Pencil size={13} /> Edit details
                </Button>
                <Button size="sm" variant="destructive" loading={deleteM.isPending} onClick={() => deleteM.mutate()}>Delete course</Button>
              </div>
              <FormError message={publishM.isError ? errText(publishM.error) : deleteM.isError ? errText(deleteM.error) : null} />

              {resultsQ.data && resultsQ.data.items.length > 0 && (
                <ResultsPanel
                  items={resultsQ.data.items}
                  contentCount={resultsQ.data.contentCount}
                  onReview={setReviewId}
                />
              )}
            </>
          ) : (
            <>
              {/* Learner: material first, then the exam */}
              {course.contents && course.contents.length > 0 && (
                <div>
                  <h4 className="mb-2 text-sm font-semibold">Learning material</h4>
                  <ul className="space-y-1 text-sm">
                    {course.contents.map((ct) => {
                      const Icon = CONTENT_ICON[ct.type] ?? FileText;
                      return (
                        <li key={ct.id} className="flex items-center gap-2">
                          <OpenContentButton
                            content={ct}
                            courseId={courseId}
                            onProgress={() => qc.invalidateQueries({ queryKey: ["course", courseId] })}
                            className="inline-flex items-center gap-2 text-(--pr-brand-600) hover:underline"
                          >
                            <Icon size={14} /> {ct.title} <span className="text-xs uppercase opacity-60">{ct.type}</span>
                          </OpenContentButton>
                          {/* Read state comes from the server now, so it is the
                              same on every device the learner signs in on. */}
                          {ct.viewed ? (
                            <span className="inline-flex items-center gap-1 text-xs" style={{ color: "var(--pr-success-600)" }}>
                              <Check size={11} /> Read
                            </span>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              <div className="space-y-4">
                {reviewId ? (
                  <AttemptReviewPanel attemptId={reviewId} onBack={() => setReviewId(null)} />
                ) : result ? (
                  <div className="rounded-lg border p-4 text-center" style={{ borderColor: "var(--pr-border)" }}>
                    {result.passed
                      ? <CheckCircle2 className="mx-auto mb-2 text-(--pr-success-500)" />
                      : <XCircle className="mx-auto mb-2 text-(--pr-danger-500)" />}
                    <p className="text-lg font-semibold">{result.score}%</p>
                    <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                      {result.correct} of {result.total} correct · {result.passed ? "Passed" : `Pass mark is ${course.passScore}%`}
                    </p>
                    {/* The result panel replaced the exam with no way back, so
                        a learner who failed had to close and reopen the course
                        to try again. */}
                    <div className="mt-3 flex flex-wrap justify-center gap-2">
                      <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>
                      {/* Which questions were wrong — the whole reason a failed
                          attempt is worth showing at all. */}
                      {result.attemptId ? (
                        <Button size="sm" variant="secondary" onClick={() => setReviewId(result.attemptId!)}>
                          <Eye size={13} /> Review answers
                        </Button>
                      ) : null}
                      <Button size="sm" variant="secondary" onClick={() => { setResult(null); setAnswers({}); }}>
                        <RotateCcw size={13} /> {result.passed ? "Retake" : "Try again"}
                      </Button>
                    </div>
                  </div>
                ) : questions.length > 0 ? (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="flex items-center gap-2 text-sm font-semibold"><Play size={14} /> Exam</h4>
                      <span className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                        {Object.keys(answers).length} of {questions.length} answered
                      </span>
                    </div>
                    {/* A previous attempt was invisible until the card in the
                        grid was read — surface it where the retake happens. */}
                    {course.myStatus === "passed" || course.myStatus === "failed" ? (
                      <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                        Last attempt: {course.myScore}% ·{" "}
                        {course.myStatus === "passed" ? "passed" : `below the ${course.passScore}% pass mark`}
                      </p>
                    ) : null}
                    <FormError message={submitM.isError ? errText(submitM.error) : null} />
                    {questions.map((q, i) => (
                      <div key={q.id}>
                        <p className="mb-1 text-sm font-medium">{i + 1}. {q.text}</p>
                        <div className="space-y-1">
                          {q.options.map((opt, oi) => (
                            <label key={oi} className="flex items-center gap-2 text-sm">
                              <input type="radio" name={`q-${q.id}`} checked={answers[q.id] === oi} onChange={() => setAnswers((a) => ({ ...a, [q.id]: oi }))} />
                              {opt}
                            </label>
                          ))}
                        </div>
                      </div>
                    ))}
                    {course.quizBlockedReason ? (
                      <p className="flex items-center gap-1.5 text-xs" style={{ color: "var(--pr-warning-600)" }}>
                        <Lock size={12} /> {course.quizBlockedReason}
                      </p>
                    ) : null}
                    <Button
                      loading={submitM.isPending}
                      // The server decides; this reports that decision rather
                      // than re-deriving it, so the button can never offer what
                      // submit would refuse.
                      disabled={
                        questions.some((q) => answers[q.id] === undefined) ||
                        course.canTakeQuiz === false
                      }
                      onClick={() => submitM.mutate()}
                    >
                      Submit exam
                    </Button>
                    {course.attemptsLeft != null ? (
                      <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                        {course.attemptsLeft} attempt{course.attemptsLeft === 1 ? "" : "s"} left
                      </p>
                    ) : null}
                  </>
                ) : (
                  <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>No exam questions for this course.</p>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

/**
 * One submitted attempt, question by question.
 *
 * The chosen answers were always stored and never returned, so a failed attempt
 * told a learner *that* they failed and nothing else — no way to know what to
 * study before sitting it again.
 */
function AttemptReviewPanel({ attemptId, onBack }: { attemptId: string; onBack: () => void }) {
  const q = useQuery({ queryKey: ["attempt", attemptId], queryFn: () => fetchAttemptReview(attemptId) });

  if (q.isLoading) return <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>Loading your answers…</p>;
  if (q.isError) return <FormError message={errText(q.error)} />;
  const r = q.data!;
  if (!r) return null;

  const right = r.questions.filter((x) => x.correct).length;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold">Answer review</h4>
        <Button size="sm" variant="ghost" onClick={onBack}>Back</Button>
      </div>
      <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
        {r.score}% · {right} of {r.questions.length} correct · pass mark {r.passScore}%
      </p>

      {r.questions.map((q2, i) => (
        <div key={q2.id} className="rounded-lg border p-2.5" style={{ borderColor: "var(--pr-border)" }}>
          <p className="mb-1.5 flex items-start gap-1.5 text-sm font-medium">
            {q2.correct
              ? <Check size={14} className="mt-0.5 shrink-0" style={{ color: "var(--pr-success-600)" }} />
              : <X size={14} className="mt-0.5 shrink-0" style={{ color: "var(--pr-danger-500)" }} />}
            <span>{i + 1}. {q2.text}</span>
          </p>
          <ul className="space-y-0.5 pl-5">
            {q2.options.map((opt, oi) => {
              const isCorrect = oi === q2.correctIndex;
              const isChosen = oi === q2.chosenIndex;
              // Three states worth telling apart: the right answer, what was
              // picked instead, and everything else.
              const colour = isCorrect ? "var(--pr-success-600)" : isChosen ? "var(--pr-danger-500)" : "var(--pr-text-secondary)";
              const note = isCorrect && isChosen ? " — your answer, correct"
                : isCorrect ? " — correct answer"
                : isChosen ? " — your answer"
                : "";
              return (
                <li key={oi} className="text-xs" style={{ color: colour, fontWeight: isCorrect ? 600 : 400 }}>
                  {opt}{note}
                </li>
              );
            })}
          </ul>
          {q2.chosenIndex === null ? (
            <p className="mt-1 pl-5 text-xs" style={{ color: "var(--pr-warning-600)" }}>
              You did not answer this question.
            </p>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/**
 * Inline editor for one existing question.
 *
 * Editing does not rescore attempts already submitted against the old wording —
 * a stored attempt is a record of what happened, and silently moving somebody
 * from pass to fail on a typo fix is not a decision an edit should make.
 */
function QuestionEditor({ draft, onChange, saving, error, onCancel, onSave }: {
  draft: { id: string; text: string; options: string[]; correctIndex: number };
  onChange: (next: { id: string; text: string; options: string[]; correctIndex: number }) => void;
  saving: boolean;
  error: string | null;
  onCancel: () => void;
  onSave: () => void;
}) {
  const filled = draft.options.filter((o) => o.trim()).length;
  // The marked answer must survive dropping blank options, exactly as the
  // add-question form already guards.
  const correctIsBlank = !draft.options[draft.correctIndex]?.trim();

  return (
    <div className="space-y-2">
      <FormError message={error} />
      <input
        className="pr-input"
        value={draft.text}
        placeholder="Question text"
        onChange={(e) => onChange({ ...draft, text: e.target.value })}
      />
      <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
        Select the radio next to the correct answer.
      </p>
      {draft.options.map((opt, i) => (
        <div key={i} className="flex items-center gap-2">
          <input
            type="radio"
            name={`edit-${draft.id}`}
            checked={draft.correctIndex === i}
            onChange={() => onChange({ ...draft, correctIndex: i })}
          />
          <input
            className="pr-input flex-1"
            value={opt}
            placeholder={`Option ${i + 1}`}
            onChange={(e) => {
              const options = [...draft.options];
              options[i] = e.target.value;
              onChange({ ...draft, options });
            }}
          />
        </div>
      ))}
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          loading={saving}
          disabled={!draft.text.trim() || filled < 2 || correctIsBlank}
          onClick={onSave}
        >
          <Check size={13} /> Save question
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

/* ── Admin: assessment results ────────────────────────────────────────────── */

type ResultRow = {
  id: string; userId: string; userName: string; score: number; status: string;
  submittedAt: string | null;
  /// Sittings by this learner. The row is their best, not their latest.
  attemptCount?: number;
  /// Materials opened, out of `contentCount`.
  viewedCount?: number;
};

/**
 * Attempts, with the roll-up a manager actually reads first.
 *
 * The old panel was a bare name/score list, so answering "how is the team
 * doing on this course?" meant counting rows by eye.
 */
function ResultsPanel({ items, contentCount, onReview }: {
  items: ResultRow[];
  contentCount?: number;
  onReview?: (attemptId: string) => void;
}) {
  const stats = useMemo(() => {
    // One row per learner now — the API dedupes — so these counts are of
    // people, not sittings. They used to be of attempts, which made "pass rate"
    // read low for a course a whole team had eventually passed.
    const passed = items.filter((r) => r.status === "passed");
    return {
      learners: items.length,
      passRate: items.length ? Math.round((passed.length / items.length) * 100) : 0,
      average: items.length ? Math.round(items.reduce((s, r) => s + r.score, 0) / items.length) : 0,
      sittings: items.reduce((sum, r) => sum + (r.attemptCount ?? 1), 0),
    };
  }, [items]);

  return (
    <div>
      <h4 className="mb-2 text-sm font-semibold">Results</h4>
      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {([
          ["Learners", String(stats.learners)],
          ["Pass rate", `${stats.passRate}%`],
          ["Average (best)", `${stats.average}%`],
          ["Total sittings", String(stats.sittings)],
        ] as const).map(([label, value]) => (
          <div key={label} className="rounded-lg border px-3 py-2" style={{ borderColor: "var(--pr-border)" }}>
            <div className="text-lg font-semibold tabular-nums">{value}</div>
            <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{label}</div>
          </div>
        ))}
      </div>
      <ul className="space-y-1 text-sm">
        {items.map((r) => (
          <li key={r.id} className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate">
              {r.userName}
              {r.attemptCount && r.attemptCount > 1 ? (
                <span className="ml-2 text-xs" style={{ color: "var(--pr-text-muted)" }}>
                  {r.attemptCount} sittings
                </span>
              ) : null}
              {contentCount ? (
                // What the score alone cannot say: whether they read anything.
                <span className="ml-2 text-xs" style={{ color: "var(--pr-text-muted)" }}>
                  {r.viewedCount ?? 0}/{contentCount} read
                </span>
              ) : null}
              {onReview ? (
                <button
                  type="button"
                  onClick={() => onReview(r.id)}
                  className="ml-2 text-xs underline"
                  style={{ color: "var(--pr-brand-600)" }}
                >
                  answers
                </button>
              ) : null}
              {r.submittedAt && (
                <span className="ml-2 text-xs" style={{ color: "var(--pr-text-muted)" }}>
                  {new Date(r.submittedAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short" })}
                </span>
              )}
            </span>
            <span className="flex shrink-0 items-center gap-2 tabular-nums">
              {r.score}% <Badge tone={r.status === "passed" ? "success" : "warning"}>{r.status}</Badge>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ── Admin: upload / reorder / remove learning material ───────────────────── */

function CourseContentManager({ courseId, contents, onChanged }: { courseId: string; contents: LearningContent[]; onChanged: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Titles are seeded from the uploaded filename, which is rarely what a
  // learner should see. `PATCH /elearning/content/:id` accepts a title, but
  // nothing here ever sent one — so "Q3_CME_final_v2" stayed on screen.
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");

  const ordered = [...contents].sort((a, b) => a.order - b.order);

  async function commitRename(id: string) {
    const title = draftTitle.trim();
    setRenaming(null);
    if (!title) return;
    setError(null);
    try {
      await updateCourseContent(id, { title });
      onChanged();
    } catch (err) {
      setError(errText(err));
    }
  }

  async function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    setError(null);
    setUploading(true);
    try {
      let nextOrder = ordered.length;
      for (const file of Array.from(files)) {
        if (!contentTypeForFile(file)) {
          setError(`"${file.name}" isn't a supported format. Upload a PDF, PPT/PPTX, or video (MP4/MOV/WEBM).`);
          continue;
        }
        const { key, type } = await uploadLearningFile(file);
        await addCourseContent(courseId, {
          title: file.name.replace(/\.[^.]+$/, ""),
          type,
          s3Key: key,
          order: nextOrder++,
        });
      }
      onChanged();
    } catch (err) {
      setError(errText(err));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function move(index: number, dir: -1 | 1) {
    const a = ordered[index];
    const b = ordered[index + dir];
    if (!a || !b) return;
    setError(null);
    try {
      await Promise.all([
        updateCourseContent(a.id, { order: b.order }),
        updateCourseContent(b.id, { order: a.order }),
      ]);
      onChanged();
    } catch (err) {
      setError(errText(err));
    }
  }

  async function remove(id: string) {
    setError(null);
    try {
      await deleteCourseContent(id);
      onChanged();
    } catch (err) {
      setError(errText(err));
    }
  }

  return (
    <div>
      <h4 className="mb-2 text-sm font-semibold">Learning material ({ordered.length})</h4>
      <FormError message={error} className="mb-2" />

      {ordered.length > 0 && (
        <ul className="mb-3 space-y-1">
          {ordered.map((ct, i) => {
            const Icon = CONTENT_ICON[ct.type] ?? FileText;
            return (
              <li key={ct.id} className="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm" style={{ borderColor: "var(--pr-border)" }}>
                <Icon size={14} className="shrink-0" />
                {renaming === ct.id ? (
                  <>
                    <input
                      className="pr-input min-w-0 flex-1 py-1 text-sm"
                      autoFocus
                      value={draftTitle}
                      aria-label={`Rename ${ct.title}`}
                      onChange={(e) => setDraftTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") commitRename(ct.id);
                        if (e.key === "Escape") setRenaming(null);
                      }}
                    />
                    <button type="button" aria-label="Save title" onClick={() => commitRename(ct.id)} className="p-1" style={{ color: "var(--pr-success-500)" }}><Check size={14} /></button>
                    <button type="button" aria-label="Cancel rename" onClick={() => setRenaming(null)} className="p-1"><X size={14} /></button>
                  </>
                ) : (
                  <>
                    <span className="min-w-0 flex-1 truncate">
                      <OpenContentButton content={ct} className="text-(--pr-brand-600) hover:underline">{ct.title}</OpenContentButton>
                    </span>
                    <span className="text-xs uppercase opacity-60">{ct.type}</span>
                    <button type="button" aria-label={`Rename ${ct.title}`} onClick={() => { setRenaming(ct.id); setDraftTitle(ct.title); }} className="p-1"><Pencil size={13} /></button>
                  </>
                )}
                <button type="button" aria-label={`Move ${ct.title} up`} disabled={i === 0} onClick={() => move(i, -1)} className="p-1 disabled:opacity-30"><ArrowUp size={14} /></button>
                <button type="button" aria-label={`Move ${ct.title} down`} disabled={i === ordered.length - 1} onClick={() => move(i, 1)} className="p-1 disabled:opacity-30"><ArrowDown size={14} /></button>
                <button type="button" aria-label={`Remove ${ct.title}`} onClick={() => remove(ct.id)} className="p-1 text-(--pr-danger-500)"><Trash2 size={14} /></button>
              </li>
            );
          })}
        </ul>
      )}

      <input
        ref={fileRef}
        type="file"
        multiple
        accept=".pdf,.ppt,.pptx,.mp4,.mov,.m4v,.webm"
        className="hidden"
        onChange={(e) => handleFiles(e.target.files)}
      />
      <Button size="sm" variant="secondary" loading={uploading} onClick={() => fileRef.current?.click()}>
        <Upload size={14} /> {uploading ? "Uploading…" : "Upload material"}
      </Button>
      <p className="mt-1 text-xs" style={{ color: "var(--pr-text-secondary)" }}>PDF, PPT/PPTX, or video (MP4/MOV/WEBM).</p>
    </div>
  );
}
