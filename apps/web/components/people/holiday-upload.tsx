"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { SelectInput } from "@/components/people/fields";
import { muted } from "@/components/people/leave";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { downloadHolidayTemplate, readHolidayFile } from "@/lib/holidayExcel";
import { errorText, fmtDay } from "@/lib/hr";
import { leave, type HolidayInput } from "@/lib/leave";

/** Download, edit, upload, check the changes, then save. */
export function HolidayUpload({ year, locations, onClose }: { year: number; locations: Array<{ value: string; label: string }>; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [locationId, setLocationId] = useState("");
  const [holidays, setHolidays] = useState<HolidayInput[] | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const place = locations.find((l) => l.value === locationId)?.label ?? "Every location";
  const body = (list: HolidayInput[], preview: boolean) => ({ year, workLocationId: locationId || null, holidays: list, preview });

  const download = useMutation({
    mutationFn: async () => downloadHolidayTemplate(year, locationId, place, (await leave.holidays(year)).items),
  });
  const check = useMutation({
    mutationFn: async (file: File) => {
      setHolidays(null);
      const read = await readHolidayFile(file, year, locationId);
      setErrors(read.errors);
      if (read.errors.length) return null;
      const changes = await leave.syncHolidays(body(read.holidays, true));
      setHolidays(read.holidays);
      return changes;
    },
  });
  const save = useMutation({
    mutationFn: () => leave.syncHolidays(body(holidays!, false)),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["leave"] });
      toast({ title: `Holidays saved: ${r.added} added, ${r.updated} changed, ${r.removed} removed`, tone: "success" });
      onClose();
    },
  });
  const changes = holidays ? check.data : null;
  const failed = [download, check, save].find((m) => m.isError);

  return (
    <Modal open onClose={onClose} title={`Upload holidays for ${year}`} description="One file holds the whole list for one place. Other years and places are not changed.">
      <div className="space-y-4 text-sm">
        <FormError message={failed ? errorText(failed.error) : null} />
        <SelectInput
          form={{ uploadLocation: locationId }} name="uploadLocation" label="Work location" empty="Every location" options={locations}
          set={(_, value) => { setLocationId(value); setHolidays(null); setErrors([]); }}
        />
        <Button variant="secondary" loading={download.isPending} onClick={() => download.mutate()}><Download size={14} aria-hidden /> Download the current list</Button>
        <Field label="Upload the edited file" htmlFor="holiday-file">
          <input
            id="holiday-file" type="file" accept=".xlsx" disabled={check.isPending}
            // Cleared, so choosing the same file again after fixing it works.
            onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) check.mutate(file); }}
          />
        </Field>
        {errors.length > 0 && (
          <ul role="alert" className="pr-alert pr-alert-danger block max-h-48 list-disc space-y-1 overflow-y-auto pl-8">
            {errors.map((e) => <li key={e}>{e}</li>)}
          </ul>
        )}
        {changes && (
          <div role="status" className="space-y-2">
            <p className="font-medium">{changes.added} to add, {changes.updated} to change, {changes.removed} to remove</p>
            {changes.removedHolidays.length > 0 && (
              <ul className="max-h-40 list-disc overflow-y-auto pl-5" style={muted}>
                {changes.removedHolidays.map((h) => <li key={`${h.date}:${h.name}`}>Remove {h.name}, {fmtDay(h.date)}</li>)}
              </ul>
            )}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button
            variant={changes?.removed ? "destructive" : undefined} loading={save.isPending}
            disabled={!changes || changes.added + changes.updated + changes.removed === 0} onClick={() => save.mutate()}
          >
            Save changes
          </Button>
        </div>
      </div>
    </Modal>
  );
}
