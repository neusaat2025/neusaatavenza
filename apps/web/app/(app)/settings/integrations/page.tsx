"use client";

import { useState, useEffect, useMemo } from "react";
import Link from "next/link";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  XCircle,
  RefreshCw,
  Plug,
  Loader2,
  Trash2,
  ChevronDown,
  ChevronRight,
  Lock,
  Clock,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { useAuthStore } from "@/stores/authStore";
import {
  fetchHrmsIntegration,
  fetchHrmsOrg,
  type HrmsOrgOption,
  saveHrmsIntegration,
  testHrmsConnection,
  syncHrmsEmployees,
  deleteHrmsIntegration,
  type HrmsSaveInput,
  type HrmsFieldMappings,
} from "@/lib/api";

// ---- default field mappings -----------------------------------------------
const DEFAULT_MAPPINGS: HrmsFieldMappings = {
  id: "id",
  name: "name",
  email: "email",
  phone: "phone",
  designation: "designation",
  status: "status",
  role: "role",
  roles: "roles",
  privileges: "privileges",
  activeValue: "active",
};

/**
 * A checklist of departments or divisions.
 *
 * Deliberately a plain list rather than a searchable multi-select: a company has
 * a handful of these, an administrator needs to see every one at a glance to
 * judge who is being left out, and the count beside each name is what makes that
 * judgement possible.
 */
function OrgPicker({
  label,
  options,
  error,
  selected,
  onToggle,
}: {
  label: string;
  options: HrmsOrgOption[];
  error: string | null;
  selected: string[];
  onToggle: (id: string) => void;
}) {
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <span className="text-xs font-medium" style={{ color: "var(--pr-text-primary)" }}>
          {label}
        </span>
        <span className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
          {selected.length} selected
        </span>
      </div>

      {error && (
        // Named rather than shown as an empty list. "This company has no
        // departments" is never the true answer.
        <p className="mt-2 text-xs" style={{ color: "var(--pr-danger)" }}>
          Could not load from HRMS: {error}
        </p>
      )}

      {!error && options.length === 0 && (
        <p className="mt-2 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
          None found in HRMS.
        </p>
      )}

      <div className="mt-2 space-y-1">
        {options.map((o) => (
          <label key={o.id} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={selected.includes(o.id)}
              onChange={() => onToggle(o.id)}
            />
            <span style={{ color: "var(--pr-text-primary)" }}>{o.name}</span>
            {o.employeeCount != null && (
              <span className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                ({o.employeeCount} active in HRMS)
              </span>
            )}
          </label>
        ))}
      </div>
    </div>
  );
}

// ---- tiny inline input -----------------------------------------------------
function Field({
  label,
  id,
  value,
  onChange,
  type = "text",
  placeholder,
  required,
  name,
  autoComplete,
  inputMode,
  hint,
  error,
  onBlur,
}: {
  label: string;
  id: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  placeholder?: string;
  required?: boolean;
  name?: string;
  autoComplete?: string;
  inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"];
  hint?: string;
  error?: string | null;
  onBlur?: () => void;
}) {
  const descriptionId = error ? `${id}-error` : hint ? `${id}-hint` : undefined;

  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs font-medium" style={{ color: "var(--pr-text-secondary)" }}>
        {label}
        {required && <span className="ml-1" style={{ color: "var(--pr-danger)" }}>*</span>}
      </label>
      <input
        id={id}
        name={name ?? id}
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        placeholder={placeholder}
        autoComplete={autoComplete}
        inputMode={inputMode}
        aria-invalid={error ? true : undefined}
        aria-describedby={descriptionId}
        spellCheck={false}
        className="w-full rounded-(--pr-radius-md) border px-3 py-2 text-sm transition-colors focus:outline-none focus:border-(--pr-brand-400)"
        style={{
          background: "var(--pr-surface)",
          borderColor: error ? "var(--pr-danger-500)" : "var(--pr-border)",
          color: "var(--pr-text-primary)",
        }}
      />
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-xs font-medium" style={{ color: "var(--pr-danger-500)" }}>
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function validateHrmsBaseUrl(value: string): string | null {
  const candidate = value.trim();
  if (!candidate) return "Enter the HRMS API base URL.";

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return "Enter a complete URL beginning with https:// (not an email address).";
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return "The URL must begin with https:// or http://.";
  }
  if (parsed.username || parsed.password) {
    return "Do not include credentials in the URL; use the bearer-token field below.";
  }
  if (/\/api\/(employees|auth\/validate|departments|divisions)\/?$/i.test(parsed.pathname)) {
    return "Enter only the base URL; Avenza adds the required /api paths automatically.";
  }

  return null;
}

function normalizeHrmsBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

// ---- toggle ----------------------------------------------------------------
function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <label className="flex items-center gap-3 cursor-pointer select-none">
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className="relative h-6 w-11 rounded-full transition-colors focus:outline-none focus-visible:ring-2"
        style={{
          background: checked ? "var(--pr-brand-500)" : "var(--pr-border)",
        }}
      >
        <span
          className="absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform"
          style={{ transform: checked ? "translateX(20px)" : "translateX(0)" }}
        />
      </button>
      <span className="text-sm" style={{ color: "var(--pr-text-primary)" }}>
        {label}
      </span>
    </label>
  );
}

// ---- status pill -----------------------------------------------------------
function StatusPill({ ok }: { ok: boolean }) {
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-[4px] border px-2 py-0.5 text-xs font-medium"
      style={{
        background: ok ? "var(--pr-success-subtle)" : "var(--pr-danger-subtle)",
        borderColor: ok ? "color-mix(in srgb, var(--pr-success-500) 24%, transparent)" : "color-mix(in srgb, var(--pr-danger-500) 24%, transparent)",
        color: ok ? "var(--pr-success-500)" : "var(--pr-danger-500)",
      }}
    >
      {ok ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
      {ok ? "Connected" : "Not connected"}
    </span>
  );
}

// ===========================================================================
// Main page
// ===========================================================================
export default function IntegrationsSettingsPage() {
  const user = useAuthStore((s) => s.user);
  const isAdmin = user?.role === "admin" || user?.role === "super_admin";
  const qc = useQueryClient();
  const { toast } = useToast();

  // ---- remote state --------------------------------------------------------
  const { data: existing, isLoading } = useQuery({
    queryKey: ["hrms-integration"],
    queryFn: fetchHrmsIntegration,
    retry: 1,
    // 404 simply means "not configured yet" — treat as null
  });

  // ---- local form state ----------------------------------------------------
  const [providerName, setProviderName] = useState("Custom");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [isEnabled, setIsEnabled] = useState(false);
  const [syncIntervalHours, setSyncIntervalHours] = useState(0);
  const [mappings, setMappings] = useState<HrmsFieldMappings>(DEFAULT_MAPPINGS);
  const [showMappings, setShowMappings] = useState(false);
  const [baseUrlTouched, setBaseUrlTouched] = useState(false);

  // Which departments and divisions are onboarded, and who is exempt from a
  // derived role. Ids, never names -- see the note on HrmsSaveInput.
  const [departmentIds, setDepartmentIds] = useState<string[]>([]);
  const [divisionIds, setDivisionIds] = useState<string[]>([]);
  // A different question from the two above: who runs inventory and samples.
  const [custodyIds, setCustodyIds] = useState<string[]>([]);
  const [exceptions, setExceptions] = useState<Array<{ email: string; role: string }>>([]);

  // The live lists to choose from. Only fetched once an integration exists --
  // there is nothing to ask before a base URL and key are saved.
  const { data: org, isLoading: orgLoading } = useQuery({
    queryKey: ["hrms-org"],
    queryFn: fetchHrmsOrg,
    enabled: Boolean(existing),
    retry: 1,
  });

  // Hydrate form when existing config loads
  useEffect(() => {
    if (existing) {
      setProviderName(existing.providerName);
      setBaseUrl(existing.baseUrl);
      setApiKey(existing.apiKey); // masked from server
      setIsEnabled(existing.isEnabled);
      setSyncIntervalHours(existing.syncIntervalHours ?? 0);
      setMappings({ ...DEFAULT_MAPPINGS, ...existing.fieldMappings });
      setDepartmentIds(existing.onboardDepartmentIds ?? []);
      setDivisionIds(existing.onboardDivisionIds ?? []);
      setCustodyIds(existing.custodyDepartmentIds ?? []);
      setExceptions(
        Object.entries(existing.roleExceptions ?? {}).map(([email, role]) => ({
          email,
          role: String(role),
        })),
      );
    }
  }, [existing]);

  /**
   * Custody departments that nobody is onboarded from.
   *
   * Names rather than ids, because an id means nothing to the person reading
   * it. Divisions count as onboarding too, so a tenant scoping by division is
   * not nagged about a department it never listed.
   */
  const custodyNotOnboarded = useMemo(() => {
    if (divisionIds.length > 0) return [];
    const onboarded = new Set(departmentIds);
    return custodyIds
      .filter((id) => !onboarded.has(id))
      .map((id) => org?.departments.find((d) => d.id === id)?.name ?? id);
  }, [custodyIds, departmentIds, divisionIds, org]);

  // ---- dirty detection -----------------------------------------------------
  const savedState = useMemo(() => ({
    providerName:      existing?.providerName      ?? "Custom",
    baseUrl:           existing?.baseUrl           ?? "",
    apiKey:            existing?.apiKey            ?? "",
    isEnabled:         existing?.isEnabled         ?? false,
    syncIntervalHours: existing?.syncIntervalHours ?? 0,
    mappings: { ...DEFAULT_MAPPINGS, ...(existing?.fieldMappings ?? {}) },
    departmentIds: existing?.onboardDepartmentIds ?? [],
    divisionIds: existing?.onboardDivisionIds ?? [],
    custodyIds: existing?.custodyDepartmentIds ?? [],
    exceptions: existing?.roleExceptions ?? {},
  }), [existing]);

  const isDirty = useMemo(() =>
    providerName      !== savedState.providerName      ||
    baseUrl           !== savedState.baseUrl           ||
    apiKey            !== savedState.apiKey            ||
    isEnabled         !== savedState.isEnabled         ||
    syncIntervalHours !== savedState.syncIntervalHours ||
    JSON.stringify(mappings) !== JSON.stringify(savedState.mappings) ||
    // Sorted before comparing: ticking a box and unticking it should leave the
    // form clean, and the order a checklist produces is not meaningful.
    JSON.stringify([...departmentIds].sort()) !==
      JSON.stringify([...savedState.departmentIds].sort()) ||
    JSON.stringify([...divisionIds].sort()) !==
      JSON.stringify([...savedState.divisionIds].sort()) ||
    JSON.stringify([...custodyIds].sort()) !==
      JSON.stringify([...savedState.custodyIds].sort()) ||
    JSON.stringify(
      Object.fromEntries(
        exceptions
          .filter((x) => x.email.trim())
          .map((x): [string, string] => [x.email.trim().toLowerCase(), x.role])
          .sort((a, b) => a[0].localeCompare(b[0])),
      ),
    ) !== JSON.stringify(savedState.exceptions),
    [
      providerName, baseUrl, apiKey, isEnabled, syncIntervalHours, mappings,
      // `custodyIds` was compared above but missing here, so ticking a custody
      // box never re-ran this and Save stayed on "No changes". Every value the
      // comparison reads has to be listed, or that value cannot make the form
      // dirty on its own.
      departmentIds, divisionIds, custodyIds, exceptions, savedState,
    ],
  );

  // ---- test status ---------------------------------------------------------
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const baseUrlError = baseUrlTouched ? validateHrmsBaseUrl(baseUrl) : null;

  // ---- mutations -----------------------------------------------------------
  const saveMut = useMutation({
    mutationFn: (input: HrmsSaveInput) => saveHrmsIntegration(input),
    onSuccess: (saved) => {
      qc.invalidateQueries({ queryKey: ["hrms-integration"] });
      setTestResult(null);
      toast({
        tone: saved.sourceChanged ? "warning" : "success",
        title: saved.sourceChanged ? "New HRMS source saved" : "Configuration saved",
        description: saved.sourceChanged
          ? "The previous roster baseline was cleared. Run “Sync employees now” to import this source and archive previous-source accounts that are no longer present."
          : "Settings are saved. Run “Sync employees now” to apply department membership in Avenza.",
      });
    },
    onError: (err: Error) => {
      toast({ tone: "danger", title: "Save failed", description: err.message ?? "Could not save HRMS configuration." });
    },
  });

  const testMut = useMutation({
    mutationFn: testHrmsConnection,
    onSuccess: (res) => {
      setTestResult(
        res.ok
          ? { ok: true, msg: `Connection successful — ${res.employeeCount ?? 0} employee records found.` }
          : { ok: false, msg: res.error ?? "Connection failed" },
      );
    },
    onError: (err: Error) => {
      setTestResult({ ok: false, msg: err.message });
    },
  });

  const syncMut = useMutation({
    mutationFn: (options: { acceptRosterChange?: boolean; dryRun?: boolean } = {}) => syncHrmsEmployees(options),
    onSuccess: (res, options) => {
      qc.invalidateQueries({ queryKey: ["hrms-integration"] });
      setTestResult({
        ok: true,
        msg: `${options.dryRun ? "Preview complete — no changes saved" : "Sync complete"}. ` +
          `${res.created} users to create, ${res.updated} to update, ${res.deactivated} to inactivate; ` +
          `Headquarters: ${res.headquartersCreated} create, ${res.headquartersUpdated} update, ` +
          `${res.headquartersSetupRequired} need setup, ${res.headquartersReconciliationRequired} need reconciliation, ` +
          `${res.unresolvedHeads} unresolved heads.`,
      });
    },
    onError: (err: Error) => {
      qc.invalidateQueries({ queryKey: ["hrms-integration"] });
      setTestResult({ ok: false, msg: err.message });
    },
  });

  const deleteMut = useMutation({
    mutationFn: deleteHrmsIntegration,
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["hrms-integration"] });
      qc.invalidateQueries({ queryKey: ["admin", "users"] });
      setProviderName("Custom");
      setBaseUrl("");
      setApiKey("");
      setIsEnabled(false);
      setSyncIntervalHours(0);
      setMappings(DEFAULT_MAPPINGS);
      setDepartmentIds([]);
      setDivisionIds([]);
      setExceptions([]);
      setTestResult(null);
      toast({
        tone: "success",
        title: "HRMS connection removed",
        description: result.archivedUsers > 0
          ? `${result.archivedUsers} previously synced users were moved to Inactive. Their historical records were retained.`
          : "No active HRMS-managed users remained to archive.",
      });
    },
    onError: (err: Error) => {
      toast({ tone: "danger", title: "Cleanup failed", description: err.message });
    },
  });

  // ---- handlers ------------------------------------------------------------
  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setBaseUrlTouched(true);

    if (!providerName.trim()) {
      document.getElementById("hrms-provider")?.focus();
      toast({ tone: "danger", title: "Provider name required", description: "Enter the name of the connected HRMS." });
      return;
    }

    const urlError = validateHrmsBaseUrl(baseUrl);
    if (urlError) {
      document.getElementById("hrms-url")?.focus();
      toast({ tone: "danger", title: "Check the HRMS URL", description: urlError });
      return;
    }

    if (apiKey.trim().length < 4) {
      document.getElementById("hrms-apikey")?.focus();
      toast({ tone: "danger", title: "Bearer token required", description: "Enter the API token issued by your HRMS." });
      return;
    }

    const invalidExceptionIndex = exceptions.findIndex(
      (row) => row.email.trim() && !isValidEmail(row.email.trim()),
    );
    if (invalidExceptionIndex >= 0) {
      document.getElementById(`hrms-role-exception-${invalidExceptionIndex}`)?.focus();
      toast({ tone: "danger", title: "Check the role exception", description: "Enter a complete employee email address." });
      return;
    }

    saveMut.mutate({
      providerName: providerName.trim(),
      baseUrl: normalizeHrmsBaseUrl(baseUrl),
      apiKey: apiKey.trim(),
      fieldMappings: mappings,
      isEnabled,
      syncIntervalHours,
      onboardDepartmentIds: departmentIds,
      onboardDivisionIds: divisionIds,
      custodyDepartmentIds: custodyIds,
      // Blank rows are dropped rather than saved as an empty key, which would
      // match nobody and sit in the config looking like it did something.
      roleExceptions: Object.fromEntries(
        exceptions
          .filter((x) => x.email.trim())
          .map((x) => [x.email.trim().toLowerCase(), x.role]),
      ),
    });
  }

  function setMapping(key: keyof HrmsFieldMappings, val: string) {
    setMappings((m) => ({ ...m, [key]: val }));
  }

  // ---- access guard --------------------------------------------------------
  if (!isAdmin) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-semibold tracking-tight">Integrations</h1>
        <div
          className="flex items-center gap-3 rounded-xl border p-6"
          style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}
        >
          <Lock size={20} style={{ color: "var(--pr-text-secondary)" }} />
          <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
            Only admins can manage integrations.
          </p>
        </div>
      </div>
    );
  }

  const isBusy = saveMut.isPending || testMut.isPending || syncMut.isPending || deleteMut.isPending;
  const hasConfig = !!existing;
  const hasOnboardingScope =
    departmentIds.length > 0 ||
    divisionIds.length > 0 ||
    exceptions.some((row) => row.email.trim().length > 0);

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="pr-page-header">
        <div className="space-y-2">
          <div className="pr-eyebrow">
            Enterprise connectivity
            <span className="pr-eyebrow-dot" aria-hidden />
            HRMS bridge
          </div>
          <h1 className="pr-page-title">Integrations</h1>
          <p className="pr-page-copy mt-1 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
            Connect your HRMS to automatically sync employees and enable federated login.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {hasConfig && <StatusPill ok={!!existing?.isEnabled} />}
          <Badge tone="neutral">{hasConfig ? "Configured" : "Not configured"}</Badge>
        </div>
      </div>

      <div className="pr-toolbar justify-between">
        <span className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
          Configure the connection once, then test, sync, and manage login delegation from the same screen.
        </span>
        <Badge tone="brand">Admin only</Badge>
      </div>

      <section
        className="pr-panel overflow-hidden"
        style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}
      >
        <div
          className="flex items-center gap-3 px-4 sm:px-6 py-4 border-b"
          style={{ borderColor: "var(--pr-border)", background: "var(--pr-bg)" }}
        >
          <Plug size={18} style={{ color: "var(--pr-brand-600)" }} />
          <div>
            <h2 className="font-semibold text-lg">HRMS / HR System</h2>
            <Link href="/settings/integrations/payroll" className="text-xs underline" style={{ color: "var(--pr-brand-600)" }}>Payroll delivery & reconciliation</Link>
            <p className="mt-1 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
              Employee sync, role mapping, and federated login.
            </p>
          </div>
          {hasConfig && (
            <Badge>{existing?.providerName}</Badge>
          )}
        </div>

        {isLoading ? (
          <div className="px-6 py-8 space-y-4">
            <Skeleton className="h-8 w-1/2" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        ) : (
          <form onSubmit={handleSave} noValidate autoComplete="off" className="px-4 py-5 sm:px-6 space-y-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field
                id="hrms-provider"
                label="Provider name"
                placeholder="GreytHR / Keka / Custom"
                value={providerName}
                onChange={setProviderName}
                name="hrms_provider_name"
                autoComplete="off"
                required
              />
              <Field
                id="hrms-url"
                label="API base URL"
                placeholder="https://hrms.yourcompany.com"
                value={baseUrl}
                onChange={setBaseUrl}
                onBlur={() => setBaseUrlTouched(true)}
                type="url"
                name="hrms_api_base_url"
                autoComplete="url"
                inputMode="url"
                error={baseUrlError}
                hint="Enter only the HRMS host/base URL. Avenza adds /api/employees and the other endpoint paths."
                required
              />
            </div>

            <Field
              id="hrms-apikey"
              label="API key / Bearer token"
              type="password"
              placeholder={hasConfig ? "Leave unchanged to keep existing key" : "Paste your HRMS API key"}
              value={apiKey}
              onChange={setApiKey}
              name="hrms_bearer_token"
              autoComplete="new-password"
              hint="Use the bearer token issued by your HRMS—not your Avenza email or password."
              required={!hasConfig}
            />

            <div
              className="rounded-2xl border p-5"
              style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}
            >
              <Toggle
                checked={isEnabled}
                onChange={setIsEnabled}
                label="Enable HRMS automation and federated login"
              />
              <p className="mt-2 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                When enabled, scheduled sync runs automatically and HRMS-managed users authenticate against
                the HR system. The live Team directory and manual sync remain available from a saved configuration.
              </p>
            </div>

            {/* ── Auto-sync schedule ── */}
            <div
              className="rounded-2xl border p-5 space-y-3"
              style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}
            >
              <div className="flex items-center gap-2">
                <Clock size={15} style={{ color: "var(--pr-brand-600)" }} />
                <span className="text-sm font-medium" style={{ color: "var(--pr-text-primary)" }}>
                  Automatic sync schedule
                </span>
                {syncIntervalHours > 0 && (
                  <span className="ml-auto inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium"
                    style={{ background: "color-mix(in oklab, var(--pr-brand-500) 14%, transparent)", color: "var(--pr-brand-600)" }}>
                    Active
                  </span>
                )}
              </div>
              <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                The server automatically syncs employees from your HRMS at the chosen interval.
                No action required after saving — the background job handles it.
              </p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {([
                  { value: 0,   label: "Off (manual only)" },
                  { value: 1,   label: "Every hour" },
                  { value: 6,   label: "Every 6 hours" },
                  { value: 12,  label: "Every 12 hours" },
                  { value: 24,  label: "Daily" },
                  { value: 168, label: "Weekly" },
                ] as const).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setSyncIntervalHours(opt.value)}
                    className="rounded-xl border px-3 py-2 text-xs font-medium text-left transition-colors"
                    style={{
                      borderColor: syncIntervalHours === opt.value ? "var(--pr-brand-500)" : "var(--pr-border)",
                      background: syncIntervalHours === opt.value
                        ? "color-mix(in oklab, var(--pr-brand-500) 10%, var(--pr-surface))"
                        : "var(--pr-surface)",
                      color: syncIntervalHours === opt.value ? "var(--pr-brand-600)" : "var(--pr-text-secondary)",
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {syncIntervalHours > 0 && existing?.lastSyncAt && (
                <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                  Next sync:{" "}
                  {new Date(new Date(existing.lastSyncAt).getTime() + syncIntervalHours * 3_600_000).toLocaleString()}
                </p>
              )}
              {syncIntervalHours > 0 && !existing?.lastSyncAt && (
                <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                  First auto-sync will run within the hour after saving.
                </p>
              )}
            </div>

            {/*
              Who gets onboarded.
              
              The most consequential setting on this screen: an employee outside
              every selected department or division simply does not exist in this
              app. Empty selects nobody, which is the safe direction -- the
              alternative reading, "no filter means everyone", would hand the
              whole company access the first time somebody saved this form
              without choosing.
            */}
            <div className="rounded-2xl border p-5" style={{ borderColor: "var(--pr-border)" }}>
              <h3 className="text-sm font-medium" style={{ color: "var(--pr-text-primary)" }}>
                Who gets onboarded
              </h3>
              <p className="mt-1 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                Employees in the selected departments or divisions are created in
                Neusaat Avenza and can sign in. Everyone else is left out. Selecting
                nothing onboards nobody.
              </p>

              {!existing && (
                <p className="mt-4 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                  Save the connection first, then choose from the live list.
                </p>
              )}

              {existing && orgLoading && (
                <p className="mt-4 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                  Loading departments…
                </p>
              )}

              {existing && !orgLoading && (
                <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-6">
                  <OrgPicker
                    label="Departments"
                    options={org?.departments ?? []}
                    error={org?.errors.departments ?? null}
                    selected={departmentIds}
                    onToggle={(id) =>
                      setDepartmentIds((ids) =>
                        ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id],
                      )
                    }
                  />
                  <OrgPicker
                    label="Divisions"
                    options={org?.divisions ?? []}
                    error={org?.errors.divisions ?? null}
                    selected={divisionIds}
                    onToggle={(id) =>
                      setDivisionIds((ids) =>
                        ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id],
                      )
                    }
                  />
                </div>
              )}
            </div>

            {/*
              Who runs the warehouse.

              A different question from the one above, and worth keeping
              visually separate for that reason: that list decides who *exists*,
              this one decides who holds custody of stock. Until now the only
              way to say "the warehouse team" was "every admin", so a
              storekeeper either had the run of the tenant or could not do their
              job.

              It only ever grants. Nobody loses anything by a department being
              chosen here, and choosing none leaves every permission exactly as
              the role matrix sets it.
            */}
            <div className="rounded-2xl border p-5" style={{ borderColor: "var(--pr-border)" }}>
              <h3 className="text-sm font-medium" style={{ color: "var(--pr-text-primary)" }}>
                Who manages inventory and samples
              </h3>
              <p className="mt-1 text-xs leading-relaxed" style={{ color: "var(--pr-text-secondary)" }}>
                Members of these departments get full access to Inventory Hub,
                Samples, Batch Tracking and Product Master, whatever their role.
                Once a stock request clears every approval level it reaches them
                to fulfil, and they are alerted when a sample shelf runs low or a
                batch is near expiry. Non-admin members use a dedicated warehouse
                workspace instead of field-sales menus. Department membership
                grants fulfilment only; approval requires a separate recorded
                reviewer assignment and never permits self-approval.
              </p>

              {!existing && (
                <p className="mt-3 text-xs" style={{ color: "var(--pr-text-muted)" }}>
                  Save the connection first, then choose from the live list.
                </p>
              )}
              {existing && orgLoading && (
                <p className="mt-3 text-xs" style={{ color: "var(--pr-text-muted)" }}>Loading departments&hellip;</p>
              )}

              {existing && !orgLoading && (
                <div className="mt-4">
                  <OrgPicker
                    label="Inventory &amp; sample custody"
                    options={org?.departments ?? []}
                    error={org?.errors.departments ?? null}
                    selected={custodyIds}
                    onToggle={(id) =>
                      setCustodyIds((ids) =>
                        ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id],
                      )
                    }
                  />

                  {/*
                    Caught here as well as on the server, because the server's
                    refusal arrives after a save and this is visible while the
                    two lists are still side by side. A custody department that
                    is not onboarded has no members in this app at all, so the
                    setting would look saved and do nothing.
                  */}
                  {custodyNotOnboarded.length > 0 && (
                    <p className="mt-3 text-xs" style={{ color: "var(--pr-danger)" }}>
                      {custodyNotOnboarded.length === 1 ? "This department is" : "These departments are"}{" "}
                      not onboarded, so nobody in{" "}
                      {custodyNotOnboarded.length === 1 ? "it" : "them"} exists in this app:{" "}
                      {custodyNotOnboarded.join(", ")}. Add{" "}
                      {custodyNotOnboarded.length === 1 ? "it" : "them"} above, or remove{" "}
                      {custodyNotOnboarded.length === 1 ? "it" : "them"} from custody.
                    </p>
                  )}
                </div>
              )}
            </div>

            {/*
              The handful of people whose authority does not follow the org
              chart. Everyone else has their role derived: somebody with reports
              manages, somebody without does not.
            */}
            <div className="rounded-2xl border p-5" style={{ borderColor: "var(--pr-border)" }}>
              <h3 className="text-sm font-medium" style={{ color: "var(--pr-text-primary)" }}>
                Role exceptions
              </h3>
              <p className="mt-1 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                Roles are worked out from the reporting line — anyone with reports
                is a manager, anyone without is a field rep. List here only the
                people that does not describe, such as the MD or a finance admin.
                Naming somebody here also onboards them, whatever their department.
              </p>

              <div className="mt-4 space-y-2">
                {exceptions.map((row, i) => (
                  <div key={i} className="flex gap-2">
                    <input
                      id={`hrms-role-exception-${i}`}
                      name={`hrms_role_exception_${i}`}
                      type="email"
                      autoComplete="off"
                      value={row.email}
                      placeholder="name@company.com"
                      onChange={(e) =>
                        setExceptions((xs) =>
                          xs.map((x, j) => (j === i ? { ...x, email: e.target.value } : x)),
                        )
                      }
                      className="flex-1 rounded-lg border px-3 py-2 text-sm"
                      style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)", color: "var(--pr-text-primary)" }}
                    />
                    <select
                      value={row.role}
                      onChange={(e) =>
                        setExceptions((xs) =>
                          xs.map((x, j) => (j === i ? { ...x, role: e.target.value } : x)),
                        )
                      }
                      className="rounded-lg border px-3 py-2 text-sm"
                      style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)", color: "var(--pr-text-primary)" }}
                    >
                      {/* super_admin is deliberately absent: a screen that
                          chooses which departments to onboard must not also mint
                          a platform superuser. The sync refuses it too. */}
                      <option value="admin">Admin</option>
                      <option value="manager">Manager</option>
                      <option value="mr">Field rep</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => setExceptions((xs) => xs.filter((_, j) => j !== i))}
                      className="rounded-lg border px-3 text-sm"
                      style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-secondary)" }}
                    >
                      Remove
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => setExceptions((xs) => [...xs, { email: "", role: "admin" }])}
                  className="rounded-lg border px-3 py-2 text-sm"
                  style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-primary)" }}
                >
                  Add an exception
                </button>
              </div>
            </div>

            <div className="rounded-2xl border" style={{ borderColor: "var(--pr-border)" }}>
              <button
                type="button"
                onClick={() => setShowMappings((v) => !v)}
                className="flex w-full items-center justify-between px-5 py-4 text-sm font-medium"
                style={{ color: "var(--pr-text-primary)" }}
              >
                <span>Field mappings</span>
                {showMappings ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              </button>
              {showMappings && (
                <div className="border-t px-5 py-5 grid grid-cols-1 sm:grid-cols-2 gap-4" style={{ borderColor: "var(--pr-border)" }}>
                  <p className="text-xs col-span-full mb-1" style={{ color: "var(--pr-text-secondary)" }}>
                    Map the JSON field names in your HRMS employee response to PharmaRep fields.
                  </p>
                  {(
                    [
                      { key: "id", label: "ID field" },
                      { key: "name", label: "Full name field" },
                      { key: "email", label: "Email field" },
                      { key: "phone", label: "Phone field" },
                      { key: "designation", label: "Designation field" },
                      { key: "status", label: "Status field" },
                      { key: "role", label: "Primary role field" },
                      { key: "roles", label: "Roles array field" },
                      { key: "privileges", label: "Privileges array field" },
                      { key: "activeValue", label: "Active status value" },
                    ] as Array<{ key: keyof HrmsFieldMappings; label: string }>
                  ).map(({ key, label }) => (
                    <Field
                      key={key}
                      id={`map-${key}`}
                      label={label}
                      value={mappings[key]}
                      onChange={(v) => setMapping(key, v)}
                    />
                  ))}
                </div>
              )}
            </div>

            {testResult && (
              <div
                className="flex items-start gap-3 rounded-(--pr-radius-sm) border px-4 py-3 text-sm"
                style={{
                  borderColor: testResult.ok ? "color-mix(in srgb, var(--pr-success-500) 28%, transparent)" : "color-mix(in srgb, var(--pr-danger-500) 28%, transparent)",
                  background: testResult.ok ? "var(--pr-success-subtle)" : "var(--pr-danger-subtle)",
                  color: testResult.ok ? "var(--pr-success-500)" : "var(--pr-danger-500)",
                }}
              >
                {testResult.ok ? <CheckCircle2 size={16} className="mt-0.5 shrink-0" /> : <XCircle size={16} className="mt-0.5 shrink-0" />}
                <span>{testResult.msg}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-2">
              {/*
                Blocked rather than left to the server's 400: the two lists are
                on screen together right now, and they will not be by the time a
                save round-trips.
              */}
              <Button
                type="submit"
                disabled={isBusy || !isDirty || custodyNotOnboarded.length > 0}
                title={custodyNotOnboarded.length > 0
                  ? "Every inventory-custody department must also be onboarded"
                  : undefined}
              >
                {saveMut.isPending && <Loader2 size={14} className="animate-spin" />}
                {saveMut.isPending ? "Saving…" : isDirty ? "Save configuration" : "No changes"}
              </Button>

              {hasConfig && (
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={isBusy || isDirty}
                    title={isDirty ? "Save your changes before testing the connection" : undefined}
                    onClick={() => testMut.mutate()}
                  >
                    {testMut.isPending ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <CheckCircle2 size={14} />
                    )}
                    Test connection
                  </Button>

                  <Button
                    type="button"
                    variant="secondary"
                    disabled={isBusy || isDirty || !hasOnboardingScope}
                    title={
                      isDirty
                        ? "Save your changes before syncing employees"
                        : !hasOnboardingScope
                          ? "Select a department or division, or add a role exception, before syncing"
                          : undefined
                    }
                    onClick={() => syncMut.mutate({})}
                  >
                    {syncMut.isPending ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <RefreshCw size={14} />
                    )}
                    Sync employees now
                  </Button>

                  <Button
                    type="button"
                    variant="ghost"
                    disabled={isBusy || isDirty || !hasOnboardingScope}
                    title={isDirty ? "Save your changes before previewing the sync" : undefined}
                    onClick={() => syncMut.mutate({ dryRun: true })}
                  >
                    <RefreshCw size={14} />
                    Preview sync
                  </Button>

                  <Button
                    type="button"
                    variant="ghost"
                    disabled={isBusy}
                    className="ml-auto"
                    style={{ color: "var(--pr-danger)" }}
                    onClick={() => {
                      if (confirm("Remove the HRMS connection and move every active HRMS-managed user to Inactive? Historical visits, DCRs, expenses and audit records will be retained.")) {
                        deleteMut.mutate();
                      }
                    }}
                  >
                    <Trash2 size={14} />
                    Remove
                  </Button>
                </>
              )}
            </div>

            {!hasConfig && (
              <div className="rounded-2xl border px-4 py-4 text-xs space-y-3" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)", color: "var(--pr-text-secondary)" }}>
                <p className="font-semibold" style={{ color: "var(--pr-text-primary)" }}>Already removed a previous HRMS connection?</p>
                <p>If previously synced users are still Active, archive them here. This preserves their historical records and removes their current reporting and territory-head authority.</p>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={deleteMut.isPending}
                  onClick={() => {
                    if (confirm("Move all active users previously linked to HRMS into Inactive? Their historical records will remain.")) {
                      deleteMut.mutate();
                    }
                  }}
                >
                  {deleteMut.isPending ? <Loader2 size={14} className="animate-spin" /> : <Lock size={14} />}
                  Archive disconnected HRMS users
                </Button>
              </div>
            )}

            {hasConfig && isDirty && (
              <p className="text-xs" style={{ color: "var(--pr-warning-500)" }}>
                Save the visible changes before testing or syncing; those actions use the last saved configuration.
              </p>
            )}
            {hasConfig && !isDirty && !hasOnboardingScope && (
              <p className="text-xs" style={{ color: "var(--pr-warning-500)" }}>
                Select at least one department or division, or add a role exception, before syncing. An empty scope intentionally onboards nobody.
              </p>
            )}

            {existing?.lastSyncStatus === "refused" && (
              <div className="rounded-2xl border px-4 py-4 text-xs space-y-3" style={{ color: "var(--pr-warning-600)", borderColor: "var(--pr-warning-400)", background: "var(--pr-warning-subtle)" }}>
                <p className="font-semibold">Roster reconciliation required</p>
                <p>{existing.lastSyncError || "The HRMS roster changed too much for an automatic sync."}</p>
                <p>First verify that the saved URL and onboarding scope point to the intended new HRMS. This action keeps historical users but locks accounts absent from the accepted roster.</p>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={isBusy || isDirty || !hasOnboardingScope}
                  onClick={() => {
                    if (confirm("Accept the current HRMS roster as the new baseline? Accounts absent from it will be locked and moved to Inactive; historical records will remain.")) {
                      syncMut.mutate({ acceptRosterChange: true });
                    }
                  }}
                >
                  <RefreshCw size={14} />
                  Accept and reconcile current roster
                </Button>
              </div>
            )}

            {existing?.lastSyncStatus === "source_changed" && (
              <div className="rounded-2xl border px-4 py-4 text-xs space-y-2" style={{ color: "var(--pr-warning-600)", borderColor: "var(--pr-warning-400)", background: "var(--pr-warning-subtle)" }}>
                <p className="font-semibold">New HRMS source is waiting for reconciliation</p>
                <p>{existing.lastSyncError}</p>
                <p>Use “Sync employees now” above. Accounts missing from the new source will move to Inactive while their historical records remain available.</p>
              </div>
            )}

            {existing?.lastSyncAt && (
              <div className="rounded-2xl border px-4 py-4 text-xs space-y-2" style={{ color: "var(--pr-text-secondary)", borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
                <p>
                  Last sync: {new Date(existing.lastSyncAt).toLocaleString()} —{" "}
                  {existing.lastSyncCount ?? 0} users synced
                </p>
                <p>
                  View synced users in <a href="/users" className="underline">Org → Users</a>.
                </p>
              </div>
            )}
          </form>
        )}
      </section>

      <section
        className="pr-panel space-y-4 p-6"
        style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}
      >
        <h3 className="font-semibold text-sm">What your HRMS system must expose</h3>
        <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
          Share the spec below with your HRMS developer to implement these endpoints.
        </p>
        <div className="space-y-2">
          {[
            {
              method: "GET",
              path: "/api/employees",
              desc: "Returns the complete employee roster as an array (or { employees: [] }). Include id, name, email, phone, designation, status, department_id, division_id, reporting_manager_id, roles, and privileges where available.",
            },
            {
              method: "GET",
              path: "/api/departments",
              desc: "Returns departments as an array (or { items: [] }). Each item needs id and name; code, employee_count, and is_active are optional.",
            },
            {
              method: "GET",
              path: "/api/divisions",
              desc: "Returns divisions as an array (or { items: [] }). Each item needs id and name; code, employee_count, and is_active are optional.",
            },
            {
              method: "POST",
              path: "/api/auth/validate",
              desc: 'Accepts { email, password }. Returns { valid: true|false, user: { id, name, email } }. Required for federated login.',
            },
            {
              method: "POST",
              path: "/api/employees/:id/deactivate",
              desc: "Optional write-back used when an administrator withdraws an HRMS-managed user's access in Avenza.",
            },
          ].map((ep) => (
            <div
              key={ep.path}
              className="rounded-xl border p-3"
              style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}
            >
              <div className="flex items-center gap-2 mb-1">
                <span
                  className="rounded px-1.5 py-0.5 text-xs font-bold font-mono"
                  style={{
                    background: ep.method === "GET" ? "var(--pr-info-subtle)" : "var(--pr-success-subtle)",
                    color: ep.method === "GET" ? "var(--pr-info-500)" : "var(--pr-success-500)",
                  }}
                >
                  {ep.method}
                </span>
                <code className="text-xs font-mono" style={{ color: "var(--pr-text-primary)" }}>
                  {ep.path}
                </code>
              </div>
              <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                {ep.desc}
              </p>
            </div>
          ))}
        </div>
        <div
          className="rounded-xl border p-3 text-xs space-y-1"
          style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}
        >
          <p className="font-medium" style={{ color: "var(--pr-text-primary)" }}>Auth &amp; security requirements:</p>
          <ul className="list-disc pl-4 space-y-1" style={{ color: "var(--pr-text-secondary)" }}>
            <li>All endpoints must accept <code>Authorization: Bearer &lt;apiKey&gt;</code></li>
            <li>The endpoints must be reachable from the PharmaRep OS API server/VPS</li>
            <li>HTTPS strongly recommended in production</li>
            <li><code>GET /api/employees</code> must return the complete roster in one response</li>
          </ul>
        </div>
      </section>
    </div>
  );
}
