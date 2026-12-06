"use client";

import { useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeft, Briefcase, CheckCircle2, MapPin } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { CareersError, JOB_TYPE_LABEL, careers, experienceText, salaryText, splitList, type PublicJob } from "@/lib/recruitment";

const muted = { color: "var(--pr-text-secondary)" };
const fmtDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

/**
 * A company's public careers page, moved from HRMS `careers`: its open jobs,
 * each job's details, and the application form. Nobody signs in. HRMS's page
 * read jobs through a signed-in route, so it never showed any; this one reads
 * `/careers/:slug`, one company per address.
 */
export default function CareersPage() {
  const { slug } = useParams<{ slug: string }>();
  const q = useQuery({ queryKey: ["careers", slug], queryFn: () => careers.page(slug), retry: (n, e) => !(e instanceof CareersError && e.status === 404) && n < 2 });
  const [openId, setOpenId] = useState<string | null>(null);

  if (q.isError) {
    const gone = q.error instanceof CareersError && q.error.status === 404;
    return <Shell><Notice title={gone ? "This careers page was not found" : "The careers page could not load"} text={gone ? "Check the address, or ask the company for its careers link." : "Please try again in a minute."} /></Shell>;
  }
  if (!q.data) return <Shell><p className="p-8 text-center" style={muted} role="status">Loading jobs…</p></Shell>;
  const { company, jobs } = q.data;
  return (
    <Shell>
      <header className="flex items-center gap-3 border-b px-4 py-5 sm:px-8" style={{ borderColor: "var(--pr-border-subtle)" }}>
        {company.logoUrl && <img src={company.logoUrl} alt="" className="h-10 w-10 rounded object-contain" />}
        <div>
          <h1 className="text-xl font-semibold">Careers at {company.name}</h1>
          <p className="text-sm" style={muted}>{jobs.length ? `${jobs.length} open position${jobs.length === 1 ? "" : "s"}` : "No open positions right now"}</p>
        </div>
      </header>
      <div className="px-4 py-6 sm:px-8">
        {openId ? <JobDetail slug={slug} id={openId} company={company.name} onBack={() => setOpenId(null)} /> : <JobList jobs={jobs} onOpen={setOpenId} />}
      </div>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main id="main-content" className="min-h-screen" style={{ background: "var(--pr-surface-raised)" }}>
      <div className="mx-auto max-w-4xl">{children}</div>
    </main>
  );
}

function Notice({ title, text }: { title: string; text: string }) {
  return <div className="p-10 text-center"><h1 className="text-lg font-semibold">{title}</h1><p className="mt-2 text-sm" style={muted}>{text}</p></div>;
}

function JobList({ jobs, onOpen }: { jobs: PublicJob[]; onOpen: (id: string) => void }) {
  const [search, setSearch] = useState("");
  const [department, setDepartment] = useState("");
  const departments = useMemo(() => [...new Set(jobs.map((j) => j.department))].sort(), [jobs]);
  const shown = jobs.filter((j) => (!department || j.department === department) &&
    (!search.trim() || `${j.title} ${j.department} ${j.location ?? ""} ${j.skills.join(" ")}`.toLowerCase().includes(search.trim().toLowerCase())));
  if (!jobs.length) return <Notice title="No open positions" text="Please check again later." />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-3">
        <input type="search" aria-label="Search jobs" placeholder="Search by title, place or skill" className="pr-input max-w-sm flex-1" value={search} onChange={(e) => setSearch(e.target.value)} />
        {departments.length > 1 && (
          <select aria-label="Department" className="pr-select max-w-56" value={department} onChange={(e) => setDepartment(e.target.value)}>
            <option value="">All departments</option>
            {departments.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        )}
      </div>
      {!shown.length ? <p className="text-sm" style={muted}>No jobs match your search.</p> : (
        <ul className="space-y-3">
          {shown.map((j) => (
            <li key={j.id}>
              <button type="button" onClick={() => onOpen(j.id)} className="pr-panel block w-full p-4 text-left transition hover:shadow-md focus-visible:outline focus-visible:outline-2" aria-label={`${j.title}, ${j.department}. View and apply`}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <span className="text-base font-semibold">{j.title}</span>
                  <span className="text-xs" style={muted}>{JOB_TYPE_LABEL[j.employmentType]}</span>
                </div>
                <Facts job={j} />
                {j.skills.length > 0 && <p className="mt-2 text-xs" style={muted}>{j.skills.slice(0, 6).join(" · ")}</p>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Facts({ job: j }: { job: PublicJob }) {
  const salary = salaryText(j.salaryMin, j.salaryMax);
  return (
    <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm" style={muted}>
      <span className="inline-flex items-center gap-1"><Briefcase size={14} aria-hidden />{j.department}</span>
      {j.location && <span className="inline-flex items-center gap-1"><MapPin size={14} aria-hidden />{j.location}</span>}
      <span>{experienceText(j.experienceMin, j.experienceMax)}</span>
      {salary && <span>{salary}</span>}
      {j.closesAt && <span>Apply by {fmtDay(j.closesAt)}</span>}
    </p>
  );
}

function JobDetail({ slug, id, company, onBack }: { slug: string; id: string; company: string; onBack: () => void }) {
  const q = useQuery({ queryKey: ["careers", slug, id], queryFn: () => careers.job(slug, id), retry: false });
  const [applying, setApplying] = useState(false);
  const j = q.data?.job;
  return (
    <div className="space-y-5">
      <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={16} aria-hidden /> All jobs</Button>
      {q.isError ? <Notice title="This job is no longer open" text="It may have been filled or closed." /> : !j ? <p style={muted} role="status">Loading…</p> : (
        <article className="pr-panel space-y-5 p-5">
          <header>
            <h2 className="text-xl font-semibold">{j.title}</h2>
            <p className="text-xs" style={muted}>{j.code} · {JOB_TYPE_LABEL[j.employmentType]} · {j.vacancies} opening{j.vacancies === 1 ? "" : "s"}</p>
            <Facts job={j} />
          </header>
          {j.description && <Section title="About the job" text={j.description} />}
          {j.responsibilities && <Section title="Responsibilities" text={j.responsibilities} />}
          {j.requirements && <Section title="Requirements" text={j.requirements} />}
          {j.skills.length > 0 && <section><h3 className="mb-1 text-sm font-semibold">Skills</h3><ul className="flex flex-wrap gap-2">{j.skills.map((s) => <li key={s} className="rounded-full px-3 py-1 text-xs" style={{ background: "var(--pr-surface-sunken)" }}>{s}</li>)}</ul></section>}
          {applying ? <ApplyForm slug={slug} job={j} company={company} /> : <Button onClick={() => setApplying(true)}>Apply for this job</Button>}
        </article>
      )}
    </div>
  );
}

function Section({ title, text }: { title: string; text: string }) {
  return <section><h3 className="mb-1 text-sm font-semibold">{title}</h3><p className="whitespace-pre-wrap text-sm">{text}</p></section>;
}

const optionalNumber = (v: string) => (v.trim() === "" ? null : Number(v));

function ApplyForm({ slug, job, company }: { slug: string; job: PublicJob; company: string }) {
  const [f, setF] = useState({
    applicantName: "", applicantEmail: "", applicantPhone: "", resumeUrl: "", experienceYears: "", currentCtc: "", expectedCtc: "",
    noticePeriodDays: "", skills: "", education: "", coverLetter: "", website: "", consent: false,
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const send = useMutation({
    mutationFn: () => careers.apply(slug, job.id, {
      applicantName: f.applicantName.trim(), applicantEmail: f.applicantEmail.trim(), applicantPhone: f.applicantPhone.trim() || null,
      resumeUrl: f.resumeUrl.trim() || null, experienceYears: optionalNumber(f.experienceYears), currentCtc: optionalNumber(f.currentCtc),
      expectedCtc: optionalNumber(f.expectedCtc), noticePeriodDays: optionalNumber(f.noticePeriodDays),
      skills: splitList(f.skills, 30), education: splitList(f.education, 10, true), coverLetter: f.coverLetter, consent: f.consent, website: f.website,
    }),
  });
  if (send.isSuccess) {
    return (
      <div role="status" className="flex items-start gap-3 rounded p-4" style={{ background: "var(--pr-success-50, var(--pr-surface-sunken))" }}>
        <CheckCircle2 size={22} aria-hidden style={{ color: "var(--pr-success-600)" }} />
        <div><p className="font-semibold">Thank you. Your application has been sent.</p><p className="text-sm" style={muted}>{company} will contact you if your profile is a fit for {job.title}.</p></div>
      </div>
    );
  }
  const input = (k: Exclude<keyof typeof f, "consent">, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}, hint?: string) => (
    <Field label={label} htmlFor={`apply-${k}`} required={props.required} hint={hint}><input id={`apply-${k}`} className="pr-input" value={f[k]} onChange={set(k)} {...props} /></Field>
  );
  return (
    <form onSubmit={(e) => { e.preventDefault(); send.mutate(); }} className="space-y-4 border-t pt-5" style={{ borderColor: "var(--pr-border-subtle)" }} aria-label={`Apply for ${job.title}`}>
      <h3 className="text-base font-semibold">Apply for {job.title}</h3>
      <FormError message={send.isError ? (send.error instanceof Error ? send.error.message : "Something went wrong. Please try again.") : null} />
      <div className="grid gap-4 sm:grid-cols-2">
        {input("applicantName", "Full name", { required: true, maxLength: 200, autoComplete: "name" })}
        {input("applicantEmail", "Email", { required: true, type: "email", maxLength: 255, autoComplete: "email" })}
        {input("applicantPhone", "Phone", { type: "tel", maxLength: 20, autoComplete: "tel" })}
        {input("resumeUrl", "Link to your resume", { type: "url", maxLength: 1000, placeholder: "https://drive.google.com/…" }, "A link anyone can open, such as Google Drive or OneDrive")}
        {input("experienceYears", "Experience (years)", { type: "number", min: 0, max: 60, step: 0.1 })}
        {input("noticePeriodDays", "Notice period (days)", { type: "number", min: 0, max: 365 })}
        {input("currentCtc", "Current CTC (₹ a year)", { type: "number", min: 0 })}
        {input("expectedCtc", "Expected CTC (₹ a year)", { type: "number", min: 0 })}
      </div>
      {input("skills", "Skills (comma separated)", { maxLength: 2000 })}
      <Field label="Education (one a line)" htmlFor="apply-education"><textarea id="apply-education" className="pr-input min-h-16" maxLength={3000} placeholder="B.Pharm, 2021" value={f.education} onChange={set("education")} /></Field>
      <Field label="Anything else you want to tell us" htmlFor="apply-coverLetter"><textarea id="apply-coverLetter" className="pr-input min-h-20" maxLength={5000} value={f.coverLetter} onChange={set("coverLetter")} /></Field>
      {/* A trap for robots: hidden from people and from screen readers. */}
      <div aria-hidden="true" style={{ position: "absolute", left: "-10000px", width: 1, height: 1, overflow: "hidden" }}>
        <label htmlFor="apply-website">Website</label>
        <input id="apply-website" tabIndex={-1} autoComplete="off" value={f.website} onChange={set("website")} />
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" required className="mt-1" checked={f.consent} onChange={(e) => setF((x) => ({ ...x, consent: e.target.checked }))} />
        <span>I agree that {company} may keep and use these details to consider me for jobs, and contact me about them.</span>
      </label>
      <Button type="submit" loading={send.isPending} disabled={!f.consent}>Send application</Button>
    </form>
  );
}
