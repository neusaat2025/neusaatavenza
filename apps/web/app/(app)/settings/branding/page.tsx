"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, CheckCircle2, Image, Save, ShieldAlert, UploadCloud, X } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { Skeleton } from "@/components/ui/Skeleton";
import { api } from "@/lib/apiClient";
import { ApiError, API_BASE_URL } from "@/lib/apiClient";
import { useAuthStore } from "@/stores/authStore";
import { OrderDocumentSettings } from "@/components/orders/OrderDocumentSettings";
import { PACKAGED_BRANDING } from "@/lib/branding";

const BASE_URL = API_BASE_URL;

interface Branding {
  appName: string;
  title: string;
  subtitle: string;
  browserTitle: string;
  iconText: string;
  iconUrl?: string;
}

const DEFAULT_BRANDING: Branding = {
  ...PACKAGED_BRANDING,
  iconUrl: "",
};

function errorMessage(error: unknown) {
  if (error instanceof ApiError && error.details && typeof error.details === "object") {
    const details = error.details as { error?: { fieldErrors?: Record<string, string[]> } };
    const fieldErrors = details.error?.fieldErrors;
    if (fieldErrors) {
      const first = Object.entries(fieldErrors).find(([, messages]) => messages.length > 0);
      if (first) return `${first[0]}: ${first[1][0]}`;
    }
  }
  return error instanceof Error ? error.message : "Request failed";
}

export default function BrandingSettingsPage() {
  const qc = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const accessToken = useAuthStore((s) => s.accessToken);
  const canManage = user?.role === "admin" || user?.role === "super_admin";
  const [form, setForm] = useState<Branding>(DEFAULT_BRANDING);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const query = useQuery({
    queryKey: ["admin", "branding"],
    queryFn: () => api<{ branding: Branding }>("/admin/branding"),
    enabled: canManage,
  });

  useEffect(() => {
    if (query.data?.branding) setForm({ ...DEFAULT_BRANDING, ...query.data.branding });
  }, [query.data]);

  const savedBranding = useMemo(
    () => ({ ...DEFAULT_BRANDING, ...(query.data?.branding ?? {}) }),
    [query.data?.branding],
  );

  const isDirty = useMemo(
    () => JSON.stringify({ ...form, iconUrl: form.iconUrl ?? "" }) !== JSON.stringify({ ...savedBranding, iconUrl: savedBranding.iconUrl ?? "" }),
    [form, savedBranding],
  );

  useEffect(() => {
    if (isDirty) setSaved(false);
  }, [isDirty]);

  const save = useMutation({
    mutationFn: () =>
      api<{ branding: Branding }>("/admin/branding", {
        method: "PUT",
        body: {
          ...form,
          iconUrl: form.iconUrl ?? "",
        },
      }),
    onSuccess: (data) => {
      qc.setQueryData(["admin", "branding"], data);
      qc.setQueryData(["app", "branding"], data);
      setForm({ ...DEFAULT_BRANDING, ...data.branding });
      setSaved(true);
      window.setTimeout(() => setSaved(false), 3000);
    },
  });

  async function uploadIcon(file: File) {
    setUploading(true);
    setUploadError(null);
    try {
      const body = new FormData();
      body.append("icon", file);
      const res = await fetch(`${BASE_URL}/admin/branding/icon`, {
        method: "POST",
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
        credentials: "include",
        body,
      });
      if (!res.ok) {
        const detail = await res.json().catch(() => null) as { error?: string } | null;
        throw new Error(detail?.error ?? `Upload failed (${res.status})`);
      }
      const data = await res.json() as { url: string; branding: Branding };

      // Patch only the iconUrl — preserve every text field the user has typed
      // but not yet saved. The icon is persisted on the server immediately by
      // this endpoint, so we don't need to mark the whole form as saved.
      setForm((prev) => ({ ...prev, iconUrl: data.url }));

      // Refresh the app-header icon right away. We deliberately do NOT update
      // the ["admin", "branding"] cache here because that would trigger the
      // useEffect below and reset the form, discarding the user's draft text.
      qc.setQueryData(["app", "branding"], (old: { branding: Branding } | undefined) => ({
        branding: { ...(old?.branding ?? DEFAULT_BRANDING), iconUrl: data.url },
      }));
    } catch (err) {
      setUploadError((err as Error).message);
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  if (!canManage) {
    return (
      <div className="space-y-6">
        <h1 className="pr-page-title">Branding</h1>
        <EmptyState Icon={ShieldAlert} title="No access" description="Only Admin and Super Admin users can manage application branding." />
      </div>
    );
  }

  if (query.isLoading) return <Skeleton className="h-96" />;

  return (
    <div className="space-y-6">
      <div className="pr-page-header">
        <div className="space-y-2">
          <div className="pr-eyebrow">
            Settings
            <span className="pr-eyebrow-dot-accent" aria-hidden />
            Application branding
          </div>
          <h1 className="pr-page-title">Branding</h1>
          <p className="pr-page-copy text-sm">
            Control the app identity shown in the header and browser tab for this tenant.
          </p>
        </div>
        <Badge tone="brand">{user?.role === "super_admin" ? "Super Admin" : "Admin"}</Badge>
      </div>

      <section className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="pr-panel p-5 space-y-4">
          <SectionEyebrow label="Application identity" />
          <Field label="Application name" value={form.appName} onChange={(appName) => setForm((prev) => ({ ...prev, appName }))} />
          <Field label="Header title" value={form.title} onChange={(title) => setForm((prev) => ({ ...prev, title }))} />
          <Field label="Header subtitle" value={form.subtitle} onChange={(subtitle) => setForm((prev) => ({ ...prev, subtitle }))} />
          <Field label="Browser tab title" value={form.browserTitle} onChange={(browserTitle) => setForm((prev) => ({ ...prev, browserTitle }))} />
          <div className="grid gap-4 md:grid-cols-[180px_1fr]">
            <Field label="Icon text" value={form.iconText} maxLength={3} onChange={(iconText) => setForm((prev) => ({ ...prev, iconText }))} />
            <div className="pr-field">
              <span className="pr-field-label">Icon image</span>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" onClick={() => fileRef.current?.click()} disabled={uploading}>
                  <UploadCloud size={14} />
                  {uploading ? "Uploading..." : "Select image"}
                </Button>
                {form.iconUrl && (
                  <Button variant="secondary" onClick={() => setForm((prev) => ({ ...prev, iconUrl: "" }))}>
                    <X size={14} />
                    Use text icon
                  </Button>
                )}
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/svg+xml"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void uploadIcon(file);
                }}
              />
              <span className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                PNG, JPG, WEBP, or SVG. Max 2MB.
              </span>
            </div>
          </div>
          {uploadError && (
            <div className="rounded-(--pr-radius-sm) border px-4 py-3 text-sm" style={{ borderColor: "color-mix(in srgb, var(--pr-danger-500) 24%, transparent)", background: "var(--pr-danger-subtle)", color: "var(--pr-danger-500)" }}>
              {uploadError}
            </div>
          )}
          {saved && !isDirty && (
            <div className="flex items-center gap-2 rounded-2xl border px-4 py-3 text-sm" style={{ borderColor: "color-mix(in srgb, var(--pr-success-500) 28%, transparent)", background: "color-mix(in srgb, var(--pr-success-500) 10%, transparent)", color: "var(--pr-success-500)" }}>
              <CheckCircle2 size={15} />
              Branding saved successfully.
            </div>
          )}
          {save.error && (
            <div className="rounded-(--pr-radius-sm) border px-4 py-3 text-sm" style={{ borderColor: "color-mix(in srgb, var(--pr-danger-500) 24%, transparent)", background: "var(--pr-danger-subtle)", color: "var(--pr-danger-500)" }}>
              <div className="flex items-center gap-2">
                <AlertCircle size={15} />
                {errorMessage(save.error)}
              </div>
            </div>
          )}
          <div className="flex justify-end">
            <Button magnetic={isDirty} shine={isDirty} onClick={() => save.mutate()} disabled={save.isPending || !isDirty}>
              <Save size={14} />
              {save.isPending ? "Saving..." : isDirty ? "Save branding" : "No changes"}
            </Button>
          </div>
        </div>

        <div className="pr-panel p-5 space-y-4">
          <SectionEyebrow label="Preview" />
          <div className="rounded-2xl border p-4" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
            <div className="flex items-center gap-3">
              <BrandIcon branding={form} />
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold">{form.title || DEFAULT_BRANDING.title}</div>
                <div className="truncate text-[10px] font-medium uppercase tracking-[0.16em]" style={{ color: "var(--pr-text-muted)" }}>
                  {form.subtitle || DEFAULT_BRANDING.subtitle}
                </div>
              </div>
            </div>
          </div>
          <div className="rounded-2xl border p-4" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
            <div className="flex items-center gap-2 text-sm">
              <Image size={15} style={{ color: "var(--pr-brand-600)" }} />
              <span className="font-medium">Browser tab</span>
            </div>
            <div className="mt-2 truncate text-xs" style={{ color: "var(--pr-text-secondary)" }}>
              {form.browserTitle || DEFAULT_BRANDING.browserTitle}
            </div>
          </div>
        </div>
      </section>
      <OrderDocumentSettings />
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  maxLength,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  maxLength?: number;
}) {
  return (
    <label className="pr-field">
      <span className="pr-field-label">{label}</span>
      <input
        className="pr-input"
        value={value}
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function BrandIcon({ branding }: { branding: Branding }) {
  if (branding.iconUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={branding.iconUrl} alt="" className="h-10 w-10 rounded-2xl object-cover shadow-(--pr-shadow-md)" />
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={PACKAGED_BRANDING.iconUrl} alt="" className="h-10 w-10 rounded-2xl object-contain shadow-(--pr-shadow-md)" />
  );
}
