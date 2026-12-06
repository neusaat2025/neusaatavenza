"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Camera, Save } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { Skeleton } from "@/components/ui/Skeleton";
import { useTheme, type ThemePreference } from "@/components/providers/ThemeProvider";
import { useAuthStore } from "@/stores/authStore";
import { useNavStore, type NavMode } from "@/stores/navStore";
import { usePermStore } from "@/stores/permStore";
import { api, API_BASE_URL } from "@/lib/apiClient";

type Tab = "profile" | "preferences";

interface MeResp {
  user: {
    id: string;
    name: string;
    email: string;
    role: string;
    phone?: string | null;
    tenantId: string;
    tenantName: string;
    territory: { id: string; name: string } | null;
  } | null;
  preferences: Record<string, unknown> | null;
}

const BASE_URL = API_BASE_URL;

export default function ProfilePage() {
  const [tab, setTab] = useState<Tab>("profile");
  return (
    <div className="space-y-6">
      <section className="pr-card-featured p-6 md:p-7">
        <SectionEyebrow label="Personal workspace controls" />
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">My account</h1>
        <p className="text-sm mt-2" style={{ color: "var(--pr-text-secondary)" }}>
          Review your account details and adjust interface preferences from one place.
        </p>
      </section>
      <Tabs value={tab} onChange={setTab} />
      {tab === "profile" && <ProfileTab />}
      {tab === "preferences" && <PreferencesTab />}
    </div>
  );
}

function Tabs({ value, onChange }: { value: Tab; onChange: (t: Tab) => void }) {
  const tabs: Array<{ id: Tab; label: string }> = [
    { id: "profile", label: "My Profile" },
    { id: "preferences", label: "Preferences" },
  ];
  return (
    <div className="pr-segmented">
      {tabs.map((t) => (
        <button
          key={t.id}
          onClick={() => onChange(t.id)}
          aria-pressed={value === t.id}
          className={`pr-segment ${value === t.id ? "pr-segment-active" : ""}`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/* -------------------- Profile -------------------- */

function ProfileTab() {
  const qc = useQueryClient();
  const authUser = useAuthStore((s) => s.user);
  const accessToken = useAuthStore((s) => s.accessToken);
  const { data, isLoading } = useQuery({ queryKey: ["me"], queryFn: () => api<MeResp>("/users/me") });
  const [phone, setPhone] = useState("");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(authUser?.avatarUrl ?? null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (data?.user) {
      setPhone(data.user.phone ?? "");
    }
  }, [data?.user]);

  const save = useMutation({
    mutationFn: (body: { phone?: string }) => api("/users/me", { method: "PATCH", body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["me"] }),
  });

  async function uploadAvatar(file: File) {
    setUploading(true);
    try {
      const form = new FormData();
      form.append("avatar", file);
      const res = await fetch(`${BASE_URL}/users/me/avatar`, {
        method: "POST",
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
        credentials: "include",
        body: form,
      });
      if (!res.ok) throw new Error(`Upload failed (${res.status})`);
      const out = (await res.json()) as { url: string };
      setAvatarUrl(out.url);
    } finally {
      setUploading(false);
    }
  }

  if (isLoading) return <Skeleton className="h-64" />;

  return (
    <div className="pr-card-glass rounded-2xl p-6 space-y-4">
      <SectionEyebrow label="Profile" />
      <div className="flex items-center gap-4">
        <div
          className="h-20 w-20 rounded-full overflow-hidden flex items-center justify-center text-2xl font-semibold"
          style={{ background: "var(--pr-brand-50)", color: "var(--pr-brand-600)" }}
        >
          {avatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={avatarUrl} alt="avatar" className="h-full w-full object-cover" />
          ) : (
            (data?.user?.name ?? "?").slice(0, 1).toUpperCase()
          )}
        </div>
        <div>
          <Button
            variant="secondary"
            disabled={uploading}
            onClick={() => fileRef.current?.click()}
          >
            <Camera size={14} />{uploading ? "Uploading…" : "Change avatar"}
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) uploadAvatar(f);
            }}
          />
          <div className="text-xs mt-1" style={{ color: "var(--pr-text-secondary)" }}>PNG or JPG, max 5MB.</div>
        </div>
      </div>
      <Field label="Full name" value={data?.user?.name ?? ""} onChange={() => {}} disabled />
      <Field label="Email" value={data?.user?.email ?? ""} onChange={() => {}} disabled />
      <Field label="Phone" value={phone} onChange={setPhone} />
      <Field label="Role" value={data?.user?.role ?? ""} onChange={() => {}} disabled />
      <Field label="Headquarter" value={data?.user?.territory?.name ?? "—"} onChange={() => {}} disabled />
      <div className="flex justify-end">
        <Button magnetic shine onClick={() => save.mutate({ phone })} disabled={save.isPending}>
          <Save size={14} />{save.isPending ? "Saving…" : "Save changes"}
        </Button>
      </div>
    </div>
  );
}

/* -------------------- Preferences -------------------- */

function PreferencesTab() {
  const qc = useQueryClient();
  const canAi = usePermStore((s) => s.canAi);
  const { data, isLoading } = useQuery({ queryKey: ["me"], queryFn: () => api<MeResp>("/users/me") });
  const { preference, setPreference } = useTheme();
  const navMode = useNavStore((s) => s.navMode);
  const setNavMode = useNavStore((s) => s.setNavMode);
  const prefs = (data?.preferences ?? {}) as {
    theme?: "light" | "dark" | "system";
    navMode?: "sidebar" | "tabbar";
    language?: string;
    notifications?: { dcrPending?: boolean; dailyBrief?: boolean; lowInventory?: boolean; repCheckIn?: boolean };
  };

  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api("/users/me/preferences", { method: "PATCH", body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["me"] }),
  });

  useEffect(() => {
    if (prefs.theme) setPreference(prefs.theme);
    if (prefs.navMode) setNavMode(prefs.navMode);
  }, [prefs.theme, prefs.navMode, setPreference, setNavMode]);

  if (isLoading) return <Skeleton className="h-64" />;

  return (
    <div className="space-y-4">
      <div className="pr-card-glass p-5 rounded-2xl space-y-3">
        <SectionEyebrow label="Appearance" />
        <RadioRow
          label="Theme"
          value={preference}
          onChange={(v: ThemePreference) => {
            setPreference(v);
            save.mutate({ theme: v });
          }}
          options={[{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }, { value: "system", label: "System" }]}
        />
        <RadioRow
          label="Navigation"
          value={navMode}
          onChange={(v: NavMode) => {
            setNavMode(v);
            save.mutate({ navMode: v });
          }}
          options={[{ value: "sidebar", label: "Sidebar" }, { value: "tabbar", label: "Tabs" }]}
        />
      </div>
      <div className="pr-card-glass p-5 rounded-2xl space-y-3">
        <SectionEyebrow label="Notifications" />
        <ToggleRow
          label="DCR pending"
          value={prefs.notifications?.dcrPending ?? true}
          onChange={(b) => save.mutate({ notifications: { ...prefs.notifications, dcrPending: b } })}
        />
        {canAi() && <ToggleRow
          label="Daily brief"
          value={prefs.notifications?.dailyBrief ?? true}
          onChange={(b) => save.mutate({ notifications: { ...prefs.notifications, dailyBrief: b } })}
        />}
        <ToggleRow
          label="Low inventory"
          value={prefs.notifications?.lowInventory ?? true}
          onChange={(b) => save.mutate({ notifications: { ...prefs.notifications, lowInventory: b } })}
        />
        <ToggleRow
          label="Rep check-in"
          value={prefs.notifications?.repCheckIn ?? true}
          onChange={(b) => save.mutate({ notifications: { ...prefs.notifications, repCheckIn: b } })}
        />
      </div>
    </div>
  );
}

/* -------------------- helpers -------------------- */

function Field({
  label,
  value,
  onChange,
  type = "text",
  disabled,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  disabled?: boolean;
}) {
  return (
    <label className="block">
      <span className="text-xs uppercase tracking-wider" style={{ color: "var(--pr-text-secondary)" }}>{label}</span>
      <input
        type={type}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 w-full rounded-md border px-3 py-2 text-sm disabled:opacity-60"
        style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)", color: "var(--pr-text-primary)" }}
      />
    </label>
  );
}

function RadioRow<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: Array<{ value: T; label: string }>;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="text-sm font-medium">{label}</span>
      <div className="flex gap-1">
        {options.map((o) => (
          <button
            key={o.value}
            onClick={() => onChange(o.value)}
            className="px-3 py-1.5 rounded-md text-xs border transition-colors"
            style={{
              borderColor: value === o.value ? "var(--pr-brand-500)" : "var(--pr-border)",
              background: value === o.value ? "color-mix(in oklab, var(--pr-brand-500) 10%, transparent)" : "var(--pr-surface)",
              color: "var(--pr-text-primary)",
            }}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function ToggleRow({ label, value, onChange }: { label: string; value: boolean; onChange: (b: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="text-sm font-medium">{label}</span>
      <button
        type="button"
        onClick={() => onChange(!value)}
        className="h-6 w-11 rounded-full p-0.5 transition-colors"
        style={{ background: value ? "var(--pr-brand-500)" : "var(--pr-border)" }}
        aria-pressed={value}
      >
        <span
          className="block h-5 w-5 rounded-full bg-white transition-transform"
          style={{ transform: value ? "translateX(20px)" : "translateX(0)" }}
        />
      </button>
    </div>
  );
}
