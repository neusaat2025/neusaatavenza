"use client";

import { ModuleGuard } from "@/components/auth/ModuleGuard";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Webhook, Plus, Trash2, Send, Copy, Check } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { SkeletonTable } from "@/components/ui/SkeletonTable";
import { Modal } from "@/components/ui/Modal";
import { Field } from "@/components/ui/Field";
import { useToast } from "@/components/ui/Toast";
import {
  fetchWebhookConfigs,
  createWebhookConfig,
  updateWebhookConfig,
  deleteWebhookConfig,
  fetchWebhookDeliveries,
  testWebhook,
  WEBHOOK_EVENTS,
  type WebhookConfig,
} from "@/lib/api";

/**
 * Phase 7 — Outbound webhook administration (admin / super-admin).
 *
 * Backend: /api/v1/webhook-config (full CRUD + deliveries + test).
 * The signing secret is shown exactly once at creation time.
 */

function deliveryTone(status: string): "success" | "warning" | "danger" | "neutral" {
  if (status === "success") return "success";
  if (status === "failed") return "danger";
  if (status === "pending") return "warning";
  return "neutral";
}

export default function WebhooksPage() {
  return (
    <ModuleGuard module="integrations">
      <WebhooksPageInner />
    </ModuleGuard>
  );
}

function WebhooksPageInner() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [createOpen, setCreateOpen] = useState(false);

  const configsQ = useQuery({ queryKey: ["webhooks", "configs"], queryFn: fetchWebhookConfigs });
  const deliveriesQ = useQuery({
    queryKey: ["webhooks", "deliveries"],
    queryFn: fetchWebhookDeliveries,
    refetchInterval: 15_000,
  });

  const toggleMut = useMutation({
    mutationFn: (c: WebhookConfig) => updateWebhookConfig(c.id, { isActive: !c.isActive }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["webhooks", "configs"] }),
    onError: (e) => toast({ tone: "danger", title: "Update failed", description: msg(e) }),
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => deleteWebhookConfig(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["webhooks", "configs"] });
      toast({ tone: "success", title: "Endpoint removed" });
    },
    onError: (e) => toast({ tone: "danger", title: "Delete failed", description: msg(e) }),
  });

  const testMut = useMutation({
    mutationFn: (id: string) => testWebhook(id),
    onSuccess: () => {
      toast({ tone: "success", title: "Test event queued" });
      qc.invalidateQueries({ queryKey: ["webhooks", "deliveries"] });
    },
    onError: (e) => toast({ tone: "danger", title: "Test failed", description: msg(e) }),
  });

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Integrations"
        title="Webhooks"
        description="Send real-time events to your own systems. Each delivery is signed with a per-endpoint secret so you can verify authenticity."
        actions={
          <Button onClick={() => setCreateOpen(true)}>
            <Plus size={16} /> Add endpoint
          </Button>
        }
      />

      {/* Endpoints */}
      <section
        className="pr-table-scroll rounded-[var(--pr-radius-xl)] border"
        style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}
      >
        <table className="w-full text-sm">
          <thead
            className="pr-table-sticky-header text-left text-xs uppercase"
            style={{ background: "var(--pr-bg)", color: "var(--pr-text-muted)" }}
          >
            <tr>
              <th className="px-4 py-3">Endpoint URL</th>
              <th className="px-4 py-3">Events</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {configsQ.isLoading && (
              <tr>
                <td className="px-2 py-2" colSpan={4}>
                  <SkeletonTable rowCount={3} />
                </td>
              </tr>
            )}
            {configsQ.data && configsQ.data.length === 0 && (
              <tr>
                <td className="px-4 py-6" colSpan={4}>
                  <EmptyState
                    Icon={Webhook}
                    title="No webhook endpoints"
                    description="Add an endpoint to start receiving event notifications."
                  />
                </td>
              </tr>
            )}
            {configsQ.data?.map((c) => (
              <tr key={c.id} className="border-t" style={{ borderColor: "var(--pr-border)" }}>
                <td className="px-4 py-3 font-mono text-xs break-all" style={{ maxWidth: 280 }}>
                  {c.url}
                </td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap gap-1">
                    {c.events.map((e) => (
                      <span
                        key={e}
                        className="rounded px-2 py-0.5 text-xs"
                        style={{ background: "var(--pr-surface-raised)", color: "var(--pr-text-secondary)" }}
                      >
                        {e}
                      </span>
                    ))}
                  </div>
                </td>
                <td className="px-4 py-3">
                  <Badge tone={c.isActive ? "success" : "neutral"} withIcon>
                    {c.isActive ? "Active" : "Paused"}
                  </Badge>
                </td>
                <td className="px-4 py-3">
                  <div className="flex items-center justify-end gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => testMut.mutate(c.id)}
                      disabled={testMut.isPending}
                      title="Send test event"
                    >
                      <Send size={14} /> Test
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => toggleMut.mutate(c)} disabled={toggleMut.isPending}>
                      {c.isActive ? "Pause" : "Resume"}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        if (window.confirm("Remove this webhook endpoint?")) deleteMut.mutate(c.id);
                      }}
                      disabled={deleteMut.isPending}
                      title="Delete endpoint"
                    >
                      <Trash2 size={14} style={{ color: "var(--pr-danger)" }} />
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {/* Recent deliveries */}
      <section>
        <h2 className="mb-2 text-sm font-semibold" style={{ color: "var(--pr-text-secondary)" }}>
          Recent deliveries
        </h2>
        <div
          className="pr-table-scroll rounded-[var(--pr-radius-xl)] border"
          style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}
        >
          <table className="w-full text-sm">
            <thead
              className="pr-table-sticky-header text-left text-xs uppercase"
              style={{ background: "var(--pr-bg)", color: "var(--pr-text-muted)" }}
            >
              <tr>
                <th className="px-4 py-3">Event</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Code</th>
                <th className="px-4 py-3">Attempts</th>
                <th className="px-4 py-3">When</th>
              </tr>
            </thead>
            <tbody>
              {deliveriesQ.isLoading && (
                <tr>
                  <td className="px-2 py-2" colSpan={5}>
                    <SkeletonTable rowCount={4} />
                  </td>
                </tr>
              )}
              {deliveriesQ.data && deliveriesQ.data.length === 0 && (
                <tr>
                  <td className="px-4 py-6" colSpan={5}>
                    <EmptyState Icon={Send} title="No deliveries yet" description="Events appear here once they are sent." />
                  </td>
                </tr>
              )}
              {deliveriesQ.data?.map((d) => (
                <tr key={d.id} className="border-t" style={{ borderColor: "var(--pr-border)" }}>
                  <td className="px-4 py-3 font-mono text-xs">{d.event}</td>
                  <td className="px-4 py-3">
                    <Badge tone={deliveryTone(d.status)} withIcon>
                      {d.status}
                    </Badge>
                  </td>
                  <td className="px-4 py-3" style={{ color: "var(--pr-text-secondary)" }}>
                    {d.statusCode ?? "—"}
                  </td>
                  <td className="px-4 py-3" style={{ color: "var(--pr-text-secondary)" }}>
                    {d.attempts}
                  </td>
                  <td className="px-4 py-3" style={{ color: "var(--pr-text-secondary)" }}>
                    {new Date(d.createdAt).toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {createOpen && <CreateWebhookModal onClose={() => setCreateOpen(false)} />}
    </div>
  );
}

function CreateWebhookModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const createMut = useMutation({
    mutationFn: () => createWebhookConfig({ url: url.trim(), events }),
    onSuccess: (res) => {
      setSecret(res.secret);
      qc.invalidateQueries({ queryKey: ["webhooks", "configs"] });
    },
    onError: (e) => {
      setError(msg(e));
      toast({ tone: "danger", title: "Create failed", description: msg(e) });
    },
  });

  const toggleEvent = (e: string) =>
    setEvents((prev) => (prev.includes(e) ? prev.filter((x) => x !== e) : [...prev, e]));

  const submit = () => {
    setError(null);
    try {
      // eslint-disable-next-line no-new
      new URL(url.trim());
    } catch {
      setError("Enter a valid URL (including https://).");
      return;
    }
    if (events.length === 0) {
      setError("Select at least one event.");
      return;
    }
    createMut.mutate();
  };

  const copySecret = async () => {
    if (!secret) return;
    await navigator.clipboard.writeText(secret);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={secret ? "Endpoint created" : "Add webhook endpoint"}
      description={secret ? undefined : "Pick the events you want to receive."}
      maxWidth={560}
    >
      {secret ? (
        <div className="space-y-4">
          <div
            className="rounded-[var(--pr-radius-lg)] border p-3"
            style={{ borderColor: "var(--pr-warning)", background: "color-mix(in oklab, var(--pr-warning) 10%, transparent)" }}
          >
            <p className="text-sm font-medium" style={{ color: "var(--pr-warning)" }}>
              Copy your signing secret now — it won&apos;t be shown again.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <code
              className="flex-1 break-all rounded px-3 py-2 text-xs"
              style={{ background: "var(--pr-surface-raised)" }}
            >
              {secret}
            </code>
            <Button variant="secondary" size="sm" onClick={copySecret}>
              {copied ? <Check size={14} /> : <Copy size={14} />}
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          <div className="flex justify-end">
            <Button onClick={onClose}>Done</Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <Field label="Endpoint URL" htmlFor="wh-url" required error={error && !url ? error : undefined}>
            <input
              id="wh-url"
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              className="pr-input"
              placeholder="https://example.com/hooks/pharmarep"
            />
          </Field>

          <fieldset>
            <legend className="mb-2 text-sm font-medium">Events</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {WEBHOOK_EVENTS.map((e) => (
                <label key={e} className="flex items-center gap-2 text-sm" htmlFor={`wh-evt-${e}`}>
                  <input
                    id={`wh-evt-${e}`}
                    type="checkbox"
                    checked={events.includes(e)}
                    onChange={() => toggleEvent(e)}
                  />
                  <span className="font-mono text-xs">{e}</span>
                </label>
              ))}
            </div>
          </fieldset>

          {error && (
            <p className="text-sm" style={{ color: "var(--pr-danger)" }}>
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose} disabled={createMut.isPending}>
              Cancel
            </Button>
            <Button onClick={submit} loading={createMut.isPending} disabled={createMut.isPending}>
              Create endpoint
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
