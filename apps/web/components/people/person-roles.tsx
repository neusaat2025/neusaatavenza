"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { muted } from "@/components/people/leave";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/Field";
import { useToast } from "@/components/ui/Toast";
import { errorText } from "@/lib/hr";
import { LEVEL_LABEL, ROLE_MODULES, hrRoles, type Level } from "@/lib/hrTools";

/** The custom HR roles one person holds. Company admins only (the page checks). */
export function PersonRoles({ userId }: { userId: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const roles = useQuery({ queryKey: ["hr", "roles"], queryFn: hrRoles.list });
  const held = useQuery({ queryKey: ["hr", "roles", "person", userId], queryFn: () => hrRoles.ofPerson(userId) });
  const [chosen, setChosen] = useState<string[] | null>(null);
  useEffect(() => { if (held.data) setChosen(held.data.roleIds); }, [held.data]);
  const save = useMutation({
    mutationFn: () => hrRoles.setForPerson(userId, chosen ?? []),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["hr", "roles"] });
      toast({ title: "HR roles saved", description: "They see the change the next time a page loads.", tone: "success" });
    },
  });
  if (roles.isError || held.isError) return null; // not in the plan, or not allowed
  if (!roles.data || !held.data || !chosen) return null;
  const changed = chosen.slice().sort().join() !== held.data.roleIds.slice().sort().join();
  const summary = (p: Partial<Record<string, Level>>) =>
    ROLE_MODULES.filter((m) => p[m.id]).map((m) => `${m.label}: ${LEVEL_LABEL[p[m.id]!]}`).join(", ");

  return (
    <section aria-label="HR roles" className="pr-panel space-y-3 p-4">
      <div>
        <h2 className="text-sm font-semibold">HR roles</h2>
        <p className="text-xs" style={muted}>
          Extra HR access for the whole company, on top of their own role. <Link href="/people/roles" className="underline">Manage roles</Link>
        </p>
      </div>
      {held.data.warehouse && <p className="pr-alert pr-alert-warning text-sm">Warehouse staff keep their own workspace, so HR roles do not apply to them.</p>}
      <FormError message={save.isError ? errorText(save.error) : null} />
      {roles.data.items.length === 0 ? (
        <p className="text-sm" style={muted}>No HR roles yet. <Link href="/people/roles" className="underline">Create one</Link>, such as HR executive.</p>
      ) : (
        <ul className="space-y-2">
          {roles.data.items.map((r) => (
            <li key={r.id}>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox" className="mt-1" checked={chosen.includes(r.id)}
                  onChange={(e) => setChosen((c) => (e.target.checked ? [...(c ?? []), r.id] : (c ?? []).filter((x) => x !== r.id)))}
                />
                <span>
                  <span className="font-medium">{r.name}</span>{!r.isActive && <span style={muted}> (switched off)</span>}
                  <span className="block text-xs" style={muted}>{summary(r.permissions)}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {roles.data.items.length > 0 && <Button size="sm" disabled={!changed} loading={save.isPending} onClick={() => save.mutate()}>Save HR roles</Button>}
    </section>
  );
}
