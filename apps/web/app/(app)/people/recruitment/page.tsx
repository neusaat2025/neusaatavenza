"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Briefcase, ExternalLink, Plus } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { OfferModal } from "@/components/people/offer";
import { RatingStars, StatusPill } from "@/components/people/recruitment";
import { LoadError, Loading, Row, Table, muted } from "@/components/people/leave";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { Pagination } from "@/components/ui/Pagination";
import { Tabs } from "@/components/ui/Tabs";
import { useToast } from "@/components/ui/Toast";
import { errorText, fmtDay, hr } from "@/lib/hr";
import { useCompanyHr } from "@/lib/hrTools";
import {
  APPLICATION_LABEL, APPLICATION_STATUSES, INTERVIEW_LABEL, JOB_ACTION, JOB_LABEL, JOB_NEXT, JOB_STATUSES, JOB_TYPE_LABEL, RESULT_LABEL,
  canCancelJob, experienceText, recruitment, salaryText, splitList,
  type Application, type ApplicationStatus, type Interview, type InterviewResult, type InterviewStatus, type Job, type JobStatus, type JobType,
} from "@/lib/recruitment";
import { usePermStore } from "@/stores/permStore";

const PAGE = 50;
const TABS = [{ id: "overview", label: "Overview" }, { id: "jobs", label: "Jobs" }, { id: "applications", label: "Applications" }];

export default function RecruitmentPage() {
  return <ModuleGuard module="hr_recruitment"><Body /></ModuleGuard>;
}

function Body() {
  const params = useSearchParams();
  const companyHr = useCompanyHr("hr_recruitment");
  const [tab, setTab] = useState(params.get("tab") === "applications" ? "applications" : params.get("tab") === "jobs" ? "jobs" : "overview");
  const [jobFilter, setJobFilter] = useState(params.get("jobId") ?? "");
  if (!companyHr) return <EmptyState Icon={Briefcase} title="Company admins and HR only" description="Ask your company admin for a recruitment role." />;
  const showApplications = (jobId: string) => { setJobFilter(jobId); setTab("applications"); };
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="People" title="Recruitment" description="Jobs, applications and interviews. Open jobs show on your careers page." />
      <CareersLink />
      <Tabs tabs={TABS} value={tab} onChange={setTab} aria-label="Recruitment sections" />
      <div role="tabpanel" aria-label={TABS.find((t) => t.id === tab)?.label}>
        {tab === "jobs" ? <Jobs onApplications={showApplications} /> : tab === "applications" ? <Applications jobId={jobFilter} setJobId={setJobFilter} /> : <Overview />}
      </div>
    </div>
  );
}

function CareersLink() {
  const options = useQuery({ queryKey: ["recruitment", "options"], queryFn: recruitment.options, staleTime: 60_000 });
  const slug = options.data?.careersSlug;
  if (!slug) return null;
  const href = `/careers/${slug}`;
  return (
    <p className="pr-panel flex flex-wrap items-center gap-2 p-3 text-sm">
      <span>Your careers page:</span>
      <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium underline">{typeof window === "undefined" ? href : `${window.location.origin}${href}`}<ExternalLink size={14} aria-hidden /></a>
      <span className="text-xs" style={muted}>Share it on your website and job posts. People apply there without signing in.</span>
    </p>
  );
}

/* ---------------------------------------------------------------- overview */

function Overview() {
  const q = useQuery({ queryKey: ["recruitment", "dashboard"], queryFn: recruitment.dashboard });
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  const { overview: o, jobsByStatus, applicationsByStatus } = q.data;
  const tiles: [string, number][] = [["Jobs", o.totalJobs], ["Open jobs", o.openJobs], ["Applications", o.totalApplications], ["Interviews scheduled", o.activeInterviews]];
  return (
    <div className="space-y-6">
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {tiles.map(([label, n]) => (
          <li key={label} className="pr-panel p-4"><div className="text-xs" style={muted}>{label}</div><div className="text-2xl font-semibold tabular-nums">{n}</div></li>
        ))}
      </ul>
      <div className="grid gap-4 lg:grid-cols-2">
        <Counts title="Jobs by status" rows={JOB_STATUSES.map((s) => [JOB_LABEL[s], jobsByStatus[s]])} />
        <Counts title="Applications by status" rows={APPLICATION_STATUSES.map((s) => [APPLICATION_LABEL[s], applicationsByStatus[s]])} />
      </div>
    </div>
  );
}

function Counts({ title, rows }: { title: string; rows: [string, number][] }) {
  return (
    <section className="pr-panel p-4">
      <h2 className="mb-2 text-sm font-semibold">{title}</h2>
      <table className="w-full text-sm"><tbody>
        {rows.map(([label, n]) => <tr key={label}><td className="py-1">{label}</td><td className="py-1 text-right tabular-nums">{n}</td></tr>)}
      </tbody></table>
    </section>
  );
}

/* -------------------------------------------------------------------- jobs */

function Jobs({ onApplications }: { onApplications: (jobId: string) => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const can = usePermStore((s) => s.can);
  const canWrite = can("hr_recruitment", "write"), canFull = can("hr_recruitment", "full");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Job | "new" | null>(null);
  const list = useQuery({
    queryKey: ["recruitment", "jobs", status, search, page],
    queryFn: () => recruitment.jobs({ status: status || undefined, q: search.trim() || undefined, page, pageSize: PAGE }),
    placeholderData: (prev) => prev,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["recruitment"] });
  const move = useMutation({
    mutationFn: ({ job, to }: { job: Job; to: JobStatus | "cancel" }) => (to === "cancel" ? recruitment.cancelJob(job.id) : recruitment.moveJob(job.id, to)),
    onSuccess: ({ job }) => toast({ title: `${job.title}: ${JOB_LABEL[job.status].toLowerCase()}`, tone: "success" }),
    onError: (e) => toast({ title: errorText(e), tone: "danger" }),
    onSettled: refresh,
  });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <select aria-label="Status" className="pr-select max-w-48" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All jobs</option>
          {JOB_STATUSES.map((s) => <option key={s} value={s}>{JOB_LABEL[s]}</option>)}
        </select>
        <input type="search" aria-label="Search jobs" placeholder="Title, code or department" className="pr-input max-w-xs" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        {canWrite && <Button onClick={() => setEditing("new")}><Plus size={16} aria-hidden /> New job</Button>}
      </div>
      {list.isError ? <LoadError error={list.error} /> : !list.data ? <Loading /> : list.data.items.length === 0 ? (
        <EmptyState Icon={Briefcase} title="No jobs" description={status || search ? "Nothing matches these filters." : "Create a job, then publish it to your careers page."} />
      ) : (
        <>
          <Table head={["Job", "Department", "Openings", "Applications", "Status", ""]}>
            {list.data.items.map((j) => (
              <Row key={j.id}>
                <td className="px-4 py-3"><div className="font-medium">{j.title}</div><div className="text-xs" style={muted}>{j.code} · {JOB_TYPE_LABEL[j.employmentType]}{j.closesAt ? ` · closes ${fmtDay(j.closesAt)}` : ""}</div></td>
                <td className="px-4 py-3">{j.department.name}{j.location ? <div className="text-xs" style={muted}>{j.location.name}</div> : null}</td>
                <td className="px-4 py-3 tabular-nums">{j.filled} of {j.vacancies} filled</td>
                <td className="px-4 py-3"><Button size="sm" variant="ghost" aria-label={`${j.applications} applications for ${j.title}`} onClick={() => onApplications(j.id)}>{j.applications}</Button></td>
                <td className="px-4 py-3"><StatusPill kind="job" status={j.status} /></td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap justify-end gap-2">
                    {canWrite && JOB_NEXT[j.status].map((to) => (
                      <Button key={to} size="sm" variant={to === "open" ? "primary" : "secondary"} loading={move.isPending && move.variables?.job.id === j.id && move.variables.to === to} onClick={() => move.mutate({ job: j, to })}>
                        {j.status === "on_hold" && to === "open" ? "Reopen" : JOB_ACTION[to]}
                      </Button>
                    ))}
                    {canWrite && canCancelJob(j.status) && <Button size="sm" variant="secondary" onClick={() => setEditing(j)}>Edit</Button>}
                    {canFull && canCancelJob(j.status) && (
                      <Button size="sm" variant="ghost" onClick={() => { if (window.confirm(`Cancel ${j.title}? It cannot be reopened.`)) move.mutate({ job: j, to: "cancel" }); }}>Cancel job</Button>
                    )}
                  </div>
                </td>
              </Row>
            ))}
          </Table>
          {list.data.total > PAGE && <Pagination page={page} pageCount={Math.ceil(list.data.total / PAGE)} onPageChange={setPage} totalItems={list.data.total} pageSize={PAGE} />}
        </>
      )}
      {editing && <JobModal job={editing === "new" ? null : editing} onClose={() => { setEditing(null); refresh(); }} />}
    </div>
  );
}

const optionalNumber = (v: string) => (v.trim() === "" ? null : Number(v));

function JobModal({ job, onClose }: { job: Job | null; onClose: () => void }) {
  const options = useQuery({ queryKey: ["recruitment", "options"], queryFn: recruitment.options, staleTime: 60_000 });
  const [f, setF] = useState({
    title: job?.title ?? "", departmentId: job?.department.id ?? "", locationId: job?.location?.id ?? "", gradeId: job?.grade?.id ?? "",
    employmentType: (job?.employmentType ?? "full_time") as JobType, experienceMin: String(job?.experienceMin ?? 0), experienceMax: job?.experienceMax?.toString() ?? "",
    salaryMin: job?.salaryMin?.toString() ?? "", salaryMax: job?.salaryMax?.toString() ?? "", vacancies: String(job?.vacancies ?? 1), closesAt: job?.closesAt ?? "",
    skills: job?.skills.join(", ") ?? "", description: job?.description ?? "", requirements: job?.requirements ?? "", responsibilities: job?.responsibilities ?? "",
    hiringManagerId: job?.hiringManager?.id ?? "",
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: () => recruitment.saveJob(job?.id ?? null, {
      title: f.title.trim(), departmentId: f.departmentId, locationId: f.locationId || null, gradeId: f.gradeId || null, employmentType: f.employmentType,
      experienceMin: Number(f.experienceMin || 0), experienceMax: optionalNumber(f.experienceMax), salaryMin: optionalNumber(f.salaryMin), salaryMax: optionalNumber(f.salaryMax),
      vacancies: Number(f.vacancies || 1), closesAt: f.closesAt || null, skills: splitList(f.skills, 50),
      description: f.description, requirements: f.requirements, responsibilities: f.responsibilities,
      ...(f.hiringManagerId || job ? { hiringManagerId: f.hiringManagerId || null } : {}),
    }),
    onSuccess: onClose,
  });
  const o = options.data;
  const select = (k: "departmentId" | "locationId" | "gradeId", label: string, items: { id: string; name: string }[], required = false) => (
    <Field label={label} htmlFor={`job-${k}`} required={required}>
      <select id={`job-${k}`} className="pr-select" required={required} value={f[k]} onChange={set(k)}>
        <option value="">{required ? "Choose…" : "None"}</option>
        {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
      </select>
    </Field>
  );
  const area = (k: "description" | "requirements" | "responsibilities", label: string) => (
    <Field label={label} htmlFor={`job-${k}`}><textarea id={`job-${k}`} className="pr-input min-h-20" maxLength={10000} value={f[k]} onChange={set(k)} /></Field>
  );
  return (
    <Modal open onClose={onClose} title={job ? `Edit ${job.code}` : "New job"} maxWidth={760} protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : options.isError ? errorText(options.error) : null} />
        <Field label="Job title" htmlFor="job-title" required><input id="job-title" required maxLength={200} className="pr-input" placeholder="Medical Representative" value={f.title} onChange={set("title")} /></Field>
        <div className="grid gap-4 sm:grid-cols-3">
          {select("departmentId", "Department", o?.departments ?? [], true)}
          {select("locationId", "Work location", o?.locations ?? [])}
          {select("gradeId", "Grade", o?.grades ?? [])}
        </div>
        {o && !o.departments.length && <p className="text-xs" style={{ color: "var(--pr-warning-600)" }}>Add a department in HR Setup first.</p>}
        <div className="grid gap-4 sm:grid-cols-4">
          <Field label="Type" htmlFor="job-type">
            <select id="job-type" className="pr-select" value={f.employmentType} onChange={set("employmentType")}>
              {(Object.keys(JOB_TYPE_LABEL) as JobType[]).map((t) => <option key={t} value={t}>{JOB_TYPE_LABEL[t]}</option>)}
            </select>
          </Field>
          <Field label="Openings" htmlFor="job-vacancies" required><input id="job-vacancies" type="number" min={1} required className="pr-input" value={f.vacancies} onChange={set("vacancies")} /></Field>
          <Field label="Experience from (years)" htmlFor="job-exp-min"><input id="job-exp-min" type="number" min={0} max={60} className="pr-input" value={f.experienceMin} onChange={set("experienceMin")} /></Field>
          <Field label="Experience to (years)" htmlFor="job-exp-max"><input id="job-exp-max" type="number" min={0} max={60} className="pr-input" value={f.experienceMax} onChange={set("experienceMax")} /></Field>
          <Field label="Salary from (₹ a year)" htmlFor="job-sal-min"><input id="job-sal-min" type="number" min={0} className="pr-input" value={f.salaryMin} onChange={set("salaryMin")} /></Field>
          <Field label="Salary to (₹ a year)" htmlFor="job-sal-max"><input id="job-sal-max" type="number" min={0} className="pr-input" value={f.salaryMax} onChange={set("salaryMax")} /></Field>
          <Field label="Applications close" htmlFor="job-closes"><input id="job-closes" type="date" className="pr-input" value={f.closesAt} onChange={set("closesAt")} /></Field>
        </div>
        <p className="text-xs" style={muted}>The salary shows on the careers page when given. Leave it empty to keep it private.</p>
        <Field label="Skills (comma separated)" htmlFor="job-skills"><input id="job-skills" className="pr-input" placeholder="Pharma selling, Doctor calls" value={f.skills} onChange={set("skills")} /></Field>
        {area("description", "About the job")}
        {area("responsibilities", "Responsibilities")}
        {area("requirements", "Requirements")}
        <HiringManager value={f.hiringManagerId} onChange={(v) => setF((x) => ({ ...x, hiringManagerId: v }))} fallback={job ? "None" : "You"} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>{job ? "Save job" : "Create as draft"}</Button>
        </div>
      </form>
    </Modal>
  );
}

function HiringManager({ value, onChange, fallback }: { value: string; onChange: (v: string) => void; fallback: string }) {
  const [search, setSearch] = useState("");
  const people = useQuery({ queryKey: ["recruitment", "people", search], queryFn: () => hr.list({ q: search || undefined, status: "active", type: "staff", pageSize: 20 }) });
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <Field label="Find hiring manager" htmlFor="job-hm-search"><input id="job-hm-search" type="search" className="pr-input" placeholder="Name or employee ID" value={search} onChange={(e) => setSearch(e.target.value)} /></Field>
      <Field label="Hiring manager" htmlFor="job-hm" hint="Told about each new application">
        <select id="job-hm" className="pr-select" value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">{fallback}</option>
          {(people.data?.items ?? []).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.employeeCode})</option>)}
        </select>
      </Field>
    </div>
  );
}

/* ------------------------------------------------------------ applications */

function Applications({ jobId, setJobId }: { jobId: string; setJobId: (v: string) => void }) {
  const qc = useQueryClient();
  const canWrite = usePermStore((s) => s.can("hr_recruitment", "write"));
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const jobs = useQuery({ queryKey: ["recruitment", "jobs", "all"], queryFn: () => recruitment.jobs({ page: 1, pageSize: 100 }) });
  const list = useQuery({
    queryKey: ["recruitment", "applications", jobId, status, search, page],
    queryFn: () => recruitment.applications({ jobId: jobId || undefined, status: status || undefined, q: search.trim() || undefined, page, pageSize: PAGE }),
    placeholderData: (prev) => prev,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["recruitment"] });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <select aria-label="Job" className="pr-select max-w-64" value={jobId} onChange={(e) => { setJobId(e.target.value); setPage(1); }}>
          <option value="">All jobs</option>
          {(jobs.data?.items ?? []).map((j) => <option key={j.id} value={j.id}>{j.code} · {j.title}</option>)}
        </select>
        <select aria-label="Status" className="pr-select max-w-48" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All statuses</option>
          {APPLICATION_STATUSES.map((s) => <option key={s} value={s}>{APPLICATION_LABEL[s]}</option>)}
        </select>
        <input type="search" aria-label="Search applications" placeholder="Name, email or job" className="pr-input max-w-xs" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        {canWrite && <Button variant="secondary" onClick={() => setAdding(true)}><Plus size={16} aria-hidden /> Add an application</Button>}
      </div>
      {list.isError ? <LoadError error={list.error} /> : !list.data ? <Loading /> : list.data.items.length === 0 ? (
        <EmptyState Icon={Briefcase} title="No applications" description={jobId || status || search ? "Nothing matches these filters." : "Applications from your careers page show here."} />
      ) : (
        <>
          <Table head={["Applicant", "Job", "Experience", "Applied", "Rating", "Status", ""]}>
            {list.data.items.map((a) => (
              <Row key={a.id}>
                <td className="px-4 py-3"><div className="font-medium">{a.applicantName}</div><div className="text-xs" style={muted}>{a.applicantEmail}</div></td>
                <td className="px-4 py-3">{a.job.title}<div className="text-xs" style={muted}>{a.job.code} · {a.source === "career_portal" ? "Careers page" : a.source}</div></td>
                <td className="px-4 py-3 tabular-nums">{a.experienceYears === null ? "—" : `${a.experienceYears} yrs`}</td>
                <td className="px-4 py-3">{fmtDay(a.createdAt.slice(0, 10))}</td>
                <td className="px-4 py-3"><RatingStars value={a.rating} /></td>
                <td className="px-4 py-3"><StatusPill kind="application" status={a.status} /></td>
                <td className="px-4 py-3 text-right"><Button size="sm" variant="secondary" aria-label={`Open ${a.applicantName}'s application`} onClick={() => setOpen(a.id)}>Open</Button></td>
              </Row>
            ))}
          </Table>
          {list.data.total > PAGE && <Pagination page={page} pageCount={Math.ceil(list.data.total / PAGE)} onPageChange={setPage} totalItems={list.data.total} pageSize={PAGE} />}
        </>
      )}
      {adding && <AddApplicationModal jobs={(jobs.data?.items ?? []).filter((j) => j.status === "open" || j.status === "on_hold")} jobId={jobId} onClose={() => { setAdding(false); refresh(); }} />}
      {open && <ApplicationModal id={open} onClose={() => { setOpen(null); refresh(); }} />}
    </div>
  );
}

function AddApplicationModal({ jobs, jobId, onClose }: { jobs: Job[]; jobId: string; onClose: () => void }) {
  const [f, setF] = useState({
    jobId: jobs.some((j) => j.id === jobId) ? jobId : "", source: "Referral", applicantName: "", applicantEmail: "", applicantPhone: "", resumeUrl: "",
    experienceYears: "", currentCtc: "", expectedCtc: "", noticePeriodDays: "", skills: "", education: "", coverLetter: "",
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: () => recruitment.addApplication({
      jobId: f.jobId, source: f.source.trim(), applicantName: f.applicantName.trim(), applicantEmail: f.applicantEmail.trim(),
      applicantPhone: f.applicantPhone.trim() || null, resumeUrl: f.resumeUrl.trim() || null, coverLetter: f.coverLetter,
      experienceYears: optionalNumber(f.experienceYears), currentCtc: optionalNumber(f.currentCtc), expectedCtc: optionalNumber(f.expectedCtc),
      noticePeriodDays: optionalNumber(f.noticePeriodDays), skills: splitList(f.skills, 30), education: splitList(f.education, 10, true),
    }),
    onSuccess: onClose,
  });
  const input = (k: keyof typeof f, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <Field label={label} htmlFor={`add-${k}`} required={props.required}><input id={`add-${k}`} className="pr-input" value={f[k]} onChange={set(k)} {...props} /></Field>
  );
  return (
    <Modal open onClose={onClose} title="Add an application" maxWidth={720} protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        {!jobs.length && <p className="text-sm" style={{ color: "var(--pr-warning-600)" }}>Applications can be added to open or on-hold jobs. Publish a job first.</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Job" htmlFor="add-job" required>
            <select id="add-job" className="pr-select" required value={f.jobId} onChange={set("jobId")}>
              <option value="">Choose…</option>
              {jobs.map((j) => <option key={j.id} value={j.id}>{j.code} · {j.title}</option>)}
            </select>
          </Field>
          {input("source", "Came from", { required: true, maxLength: 100, placeholder: "Referral, job board, walk-in" })}
          {input("applicantName", "Name", { required: true, maxLength: 200 })}
          {input("applicantEmail", "Email", { required: true, type: "email", maxLength: 255 })}
          {input("applicantPhone", "Phone", { type: "tel", maxLength: 20 })}
          {input("resumeUrl", "Resume link", { type: "url", placeholder: "https://…", maxLength: 1000 })}
          {input("experienceYears", "Experience (years)", { type: "number", min: 0, max: 60, step: 0.1 })}
          {input("noticePeriodDays", "Notice period (days)", { type: "number", min: 0, max: 365 })}
          {input("currentCtc", "Current CTC (₹ a year)", { type: "number", min: 0 })}
          {input("expectedCtc", "Expected CTC (₹ a year)", { type: "number", min: 0 })}
        </div>
        {input("skills", "Skills (comma separated)")}
        <Field label="Education (one a line)" htmlFor="add-education"><textarea id="add-education" className="pr-input min-h-16" value={f.education} onChange={set("education")} /></Field>
        <Field label="Notes from the applicant" htmlFor="add-coverLetter"><textarea id="add-coverLetter" className="pr-input min-h-16" maxLength={5000} value={f.coverLetter} onChange={set("coverLetter")} /></Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending} disabled={!f.jobId}>Add application</Button>
        </div>
      </form>
    </Modal>
  );
}

const money = (n: number | null) => (n === null ? "—" : `₹${n.toLocaleString("en-IN")}`);

function ApplicationModal({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const canWrite = usePermStore((s) => s.can("hr_recruitment", "write"));
  const q = useQuery({ queryKey: ["recruitment", "application", id], queryFn: () => recruitment.application(id) });
  const [draft, setDraft] = useState<{ status: ApplicationStatus; rating: number | null; notes: string } | null>(null);
  const [scheduling, setScheduling] = useState(false);
  const [offering, setOffering] = useState(false);
  const canOffer = usePermStore((s) => s.can("hr_offers", "write"));
  const router = useRouter();
  const a = q.data?.application;
  const form = draft ?? (a ? { status: a.status, rating: a.rating, notes: a.notes ?? "" } : null);
  const save = useMutation({
    mutationFn: () => recruitment.updateApplication(id, { status: form!.status, rating: form!.rating, notes: form!.notes }),
    onSuccess: () => { toast({ title: "Application saved", tone: "success" }); setDraft(null); void qc.invalidateQueries({ queryKey: ["recruitment"] }); },
  });
  const hired = a?.status === "hired";
  const inProgress = a && !["rejected", "withdrawn", "hired"].includes(a.status);
  return (
    <Modal open onClose={onClose} title={a ? `${a.applicantName} · ${a.job.title}` : "Application"} maxWidth={820}>
      {q.isError ? <LoadError error={q.error} /> : !a || !form ? <Loading /> : (
        <div className="space-y-5">
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            <Item label="Email"><a className="underline" href={`mailto:${a.applicantEmail}`}>{a.applicantEmail}</a></Item>
            <Item label="Phone">{a.applicantPhone ? <a className="underline" href={`tel:${a.applicantPhone}`}>{a.applicantPhone}</a> : "—"}</Item>
            <Item label="Resume">{a.resumeUrl ? <a className="inline-flex items-center gap-1 underline" href={a.resumeUrl} target="_blank" rel="noreferrer noopener">Open link <ExternalLink size={12} aria-hidden /></a> : "—"}</Item>
            <Item label="Came from">{a.source === "career_portal" ? `Careers page${a.consentAt ? ", agreed to keep details" : ""}` : a.source}</Item>
            <Item label="Experience">{a.experienceYears === null ? "—" : `${a.experienceYears} years`}</Item>
            <Item label="Notice period">{a.noticePeriodDays === null ? "—" : `${a.noticePeriodDays} days`}</Item>
            <Item label="Current CTC">{money(a.currentCtc)}</Item>
            <Item label="Expected CTC">{money(a.expectedCtc)}</Item>
            <Item label="Skills">{a.skills.length ? a.skills.join(", ") : "—"}</Item>
            <Item label="Education">{a.education.length ? a.education.join("; ") : "—"}</Item>
          </dl>
          {a.coverLetter && <section><h3 className="mb-1 text-sm font-semibold">From the applicant</h3><p className="whitespace-pre-wrap text-sm">{a.coverLetter}</p></section>}

          <section className="space-y-3">
            <h3 className="text-sm font-semibold">Decision</h3>
            <FormError message={save.isError ? errorText(save.error) : null} />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Status" htmlFor="app-status">
                <select id="app-status" className="pr-select" disabled={!canWrite || hired} value={form.status} onChange={(e) => setDraft({ ...form, status: e.target.value as ApplicationStatus })}>
                  {APPLICATION_STATUSES.map((s) => <option key={s} value={s}>{APPLICATION_LABEL[s]}</option>)}
                </select>
              </Field>
              <Field label="Rating" htmlFor="app-rating">
                <select id="app-rating" className="pr-select" disabled={!canWrite} value={form.rating ?? ""} onChange={(e) => setDraft({ ...form, rating: e.target.value ? Number(e.target.value) : null })}>
                  <option value="">Not rated</option>
                  {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} / 5</option>)}
                </select>
              </Field>
            </div>
            {hired && <p className="text-xs" style={muted}>A hire is final: the status no longer changes.</p>}
            <Field label="Notes" htmlFor="app-notes"><textarea id="app-notes" className="pr-input min-h-16" maxLength={5000} disabled={!canWrite} value={form.notes} onChange={(e) => setDraft({ ...form, notes: e.target.value })} /></Field>
            {canWrite && <div className="flex justify-end"><Button loading={save.isPending} disabled={!draft} onClick={() => save.mutate()}>Save</Button></div>}
          </section>

          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Interviews</h3>
              <div className="flex gap-2">
                {canOffer && inProgress && <Button size="sm" variant="secondary" onClick={() => setOffering(true)}>Make an offer</Button>}
                {canWrite && inProgress && <Button size="sm" variant="secondary" onClick={() => setScheduling(true)}><Plus size={14} aria-hidden /> Schedule a round</Button>}
              </div>
            </div>
            {!a.interviews?.length ? <p className="text-sm" style={muted}>No interviews yet.</p> : (
              <ul className="space-y-2">{a.interviews.map((i) => <InterviewItem key={i.id} interview={i} canWrite={canWrite} />)}</ul>
            )}
          </section>
          {offering && (
            <OfferModal offer={null} seed={{ applicationId: a.id, candidateName: a.applicantName, candidateEmail: a.applicantEmail, position: a.job.title, departmentId: a.job.departmentId, expectedCtc: a.expectedCtc }}
              onClose={(saved) => { setOffering(false); if (saved) { toast({ title: `Draft offer for ${saved.candidateName} created`, tone: "success" }); router.push("/people/offers"); } }} />
          )}
          {scheduling && <ScheduleModal application={a} onClose={() => { setScheduling(false); void qc.invalidateQueries({ queryKey: ["recruitment"] }); }} />}
        </div>
      )}
    </Modal>
  );
}

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><dt className="text-xs" style={muted}>{label}</dt><dd>{children}</dd></div>;
}

const whenText = (iso: string) => new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
/** The value a datetime-local input wants, in the browser's time. */
const localInput = (iso: string) => { const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };

function InterviewItem({ interview: i, canWrite }: { interview: Interview; canWrite: boolean }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [f, setF] = useState({ status: i.status, result: i.result ?? "", rating: i.rating?.toString() ?? "", feedback: i.feedback ?? "", notes: i.notes ?? "" });
  const save = useMutation({
    mutationFn: () => recruitment.updateInterview(i.id, {
      status: f.status, result: f.status === "completed" && f.result ? f.result : null, rating: f.status === "completed" && f.rating ? Number(f.rating) : null,
      feedback: f.feedback, notes: f.notes,
    }),
    onSuccess: () => { setEditing(false); void qc.invalidateQueries({ queryKey: ["recruitment"] }); },
  });
  return (
    <li className="pr-panel space-y-2 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">Round {i.roundNumber}: {i.roundName}</span>
        <span className="flex gap-2">
          <Badge tone={i.status === "completed" ? "success" : i.status === "scheduled" ? "info" : "neutral"}>{INTERVIEW_LABEL[i.status]}</Badge>
          {i.result && <Badge tone={i.result === "pass" ? "success" : i.result === "fail" ? "danger" : "warning"}>{RESULT_LABEL[i.result]}</Badge>}
        </span>
      </div>
      <p className="text-xs" style={muted}>
        {whenText(i.scheduledAt)} · {i.durationMinutes} min · {i.interviewer?.name ?? "No interviewer"}{i.location ? ` · ${i.location}` : ""}
        {i.meetingLink && <> · <a className="underline" href={i.meetingLink} target="_blank" rel="noreferrer noopener">Meeting link</a></>}
      </p>
      {!editing && (i.feedback || i.rating) && <p className="whitespace-pre-wrap">{i.rating ? `${i.rating} / 5. ` : ""}{i.feedback}</p>}
      {canWrite && !editing && <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>Record outcome</Button>}
      {editing && (
        <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-3">
          <FormError message={save.isError ? errorText(save.error) : null} />
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Status" htmlFor={`iv-status-${i.id}`}>
              <select id={`iv-status-${i.id}`} className="pr-select" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as InterviewStatus })}>
                {(Object.keys(INTERVIEW_LABEL) as InterviewStatus[]).map((s) => <option key={s} value={s}>{INTERVIEW_LABEL[s]}</option>)}
              </select>
            </Field>
            <Field label="Result" htmlFor={`iv-result-${i.id}`}>
              <select id={`iv-result-${i.id}`} className="pr-select" disabled={f.status !== "completed"} value={f.result} onChange={(e) => setF({ ...f, result: e.target.value as InterviewResult })}>
                <option value="">None</option>
                {(Object.keys(RESULT_LABEL) as InterviewResult[]).map((r) => <option key={r} value={r}>{RESULT_LABEL[r]}</option>)}
              </select>
            </Field>
            <Field label="Rating" htmlFor={`iv-rating-${i.id}`}>
              <select id={`iv-rating-${i.id}`} className="pr-select" disabled={f.status !== "completed"} value={f.rating} onChange={(e) => setF({ ...f, rating: e.target.value })}>
                <option value="">Not rated</option>
                {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} / 5</option>)}
              </select>
            </Field>
          </div>
          <Field label="Feedback" htmlFor={`iv-feedback-${i.id}`}><textarea id={`iv-feedback-${i.id}`} className="pr-input min-h-16" maxLength={5000} value={f.feedback} onChange={(e) => setF({ ...f, feedback: e.target.value })} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setEditing(false)}>Cancel</Button>
            <Button type="submit" loading={save.isPending}>Save outcome</Button>
          </div>
        </form>
      )}
    </li>
  );
}

function ScheduleModal({ application, onClose }: { application: Application; onClose: () => void }) {
  const [f, setF] = useState({ roundName: "", scheduledAt: "", durationMinutes: "60", location: "", meetingLink: "", interviewerId: "" });
  const [search, setSearch] = useState("");
  const people = useQuery({ queryKey: ["recruitment", "people", search], queryFn: () => hr.list({ q: search || undefined, status: "active", type: "staff", pageSize: 20 }) });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: () => recruitment.schedule(application.id, {
      roundName: f.roundName.trim(), scheduledAt: new Date(f.scheduledAt).toISOString(), durationMinutes: Number(f.durationMinutes || 60),
      location: f.location.trim() || null, meetingLink: f.meetingLink.trim() || null, interviewerId: f.interviewerId || null,
    }),
    onSuccess: onClose,
  });
  return (
    <Modal open onClose={onClose} title={`Schedule a round for ${application.applicantName}`} maxWidth={640} protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Round" htmlFor="sch-round" required><input id="sch-round" required maxLength={100} className="pr-input" placeholder="Technical, HR, Final" value={f.roundName} onChange={set("roundName")} /></Field>
          <Field label="Date and time" htmlFor="sch-at" required><input id="sch-at" type="datetime-local" required className="pr-input" min={localInput(new Date().toISOString())} value={f.scheduledAt} onChange={set("scheduledAt")} /></Field>
          <Field label="Minutes" htmlFor="sch-minutes"><input id="sch-minutes" type="number" min={5} max={1440} className="pr-input" value={f.durationMinutes} onChange={set("durationMinutes")} /></Field>
          <Field label="Place" htmlFor="sch-location"><input id="sch-location" maxLength={200} className="pr-input" placeholder="Head office, 2nd floor" value={f.location} onChange={set("location")} /></Field>
        </div>
        <Field label="Meeting link" htmlFor="sch-link"><input id="sch-link" type="url" maxLength={1000} className="pr-input" placeholder="https://…" value={f.meetingLink} onChange={set("meetingLink")} /></Field>
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label="Find interviewer" htmlFor="sch-search"><input id="sch-search" type="search" className="pr-input" placeholder="Name or employee ID" value={search} onChange={(e) => setSearch(e.target.value)} /></Field>
          <Field label="Interviewer" htmlFor="sch-interviewer" hint="Gets an in-app message">
            <select id="sch-interviewer" className="pr-select" value={f.interviewerId} onChange={set("interviewerId")}>
              <option value="">None yet</option>
              {(people.data?.items ?? []).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.employeeCode})</option>)}
            </select>
          </Field>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Schedule</Button>
        </div>
      </form>
    </Modal>
  );
}
