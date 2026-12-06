import { SectionEyebrow } from "@/components/ui/SectionEyebrow";

/**
 * Canonical page header (Overview/Directory/Analytics archetypes).
 * Eyebrow + title + description on the left, actions on the right, optional
 * trailing content (KPI pills, filters) as children.
 */
export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  children,
}: {
  eyebrow: string;
  title: string;
  description?: string;
  actions?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <section className="pr-page-heading">
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div className="min-w-0 max-w-2xl space-y-2">
          <SectionEyebrow label={eyebrow} />
          <h1 className="pr-page-title font-semibold">{title}</h1>
          {description && (
            <p className="pr-page-copy text-base leading-6">
              {description}
            </p>
          )}
        </div>
        {actions && <div className="pr-page-header-actions">{actions}</div>}
      </div>
      {children}
    </section>
  );
}
