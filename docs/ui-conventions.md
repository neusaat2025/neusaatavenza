# UI Conventions — PharmaRep OS

Both front-ends ship a mature design system. **Always reach for the shared
primitive before hand-rolling a styled `div`/`Container`.** Drift (raw cards,
inline status pills, ad-hoc buttons, hardcoded colors) is the main thing this
doc exists to prevent.

## Web (`apps/web`)

### Tokens live in CSS
- Colors, radii, shadows, durations, and **named gradient/elevation recipes**
  are CSS custom properties in [`app/globals.css`](../apps/web/app/globals.css)
  (`:root` for light, `.dark` for dark).
- Reusable recipes: `--pr-grad-primary`, `--pr-grad-danger`, `--pr-grad-surface`,
  `--pr-shadow-primary`, `--pr-shadow-danger`. Reference these instead of pasting
  `linear-gradient(...)`/`box-shadow` literals into component `style={{}}`.
- Text colors: `--pr-text-primary` / `--pr-text-secondary` / `--pr-text-muted`
  (all meet AA on surface). Prefer explicit scale tokens such as
  `var(--pr-danger-500)`; compatibility aliases exist for older screens but
  new presentation code should use the scale token.

### Visual direction
- Use a quiet premium operations aesthetic: neutral surfaces, crisp borders,
  restrained elevation, and brand color reserved for navigation state, primary
  actions, charts, and meaningful emphasis.
- Keep Aurora gradients for deliberate brand moments such as the dashboard hero
  and authentication. Routine panels, directories, filters, forms, and tables
  use semantic surfaces rather than gradients.
- Operational cards and menus use `--pr-radius-sm` or `--pr-radius-md` (6px and
  8px). Avoid
  pill-shaped containers and hover lift for routine controls; reserve pills for
  compact statuses and true segmented choices.
- Headings use Space Grotesk with zero letter spacing. Body and controls use
  Manrope. Do not introduce viewport-scaled font sizes outside the shared fluid
  type tokens.

### Responsive layout
- Authenticated page content uses `.pr-shell-grid.pr-shell-content`; do not add
  per-page outer gutters. The shell provides 16px mobile, 24px tablet, and 32px
  wide-desktop horizontal padding.
- `PageHeader` actions fill and wrap on mobile, then right-align from tablet
  widths. Action controls must retain a minimum 40px touch target.
- `DataTable` keeps every column available through horizontal scrolling; never
  hide operational columns just to fit a phone. Use `.pr-th` and `.pr-td` so
  compact density remains effective.
- Drawers are full-width on narrow screens and constrained by their requested
  desktop width. Use `RightDrawer` so focus trapping, Escape close, scroll
  containment, and focus restoration stay consistent.
- Modals use `Modal` and remain within 90vh. Keep long content in the scrollable
  body and place persistent actions in the component or feature footer.

### Shared primitives (`components/ui/`)
| Need | Use | Notes |
|------|-----|-------|
| Button | `Button` | variants: `primary \| secondary \| ghost \| destructive \| outline` |
| Status pill | `Badge` | tones + opt-in `withIcon` so status isn't color-only |
| Dialog | `Modal` | focus trap + a11y baked in |
| Form field | `Field` | label + control + hint/**error** with `aria-describedby` |
| Form-level error | `FormError` | wraps the shared `.pr-alert pr-alert-danger` |
| Loading | `Skeleton` / `SkeletonCard` / `SkeletonTable` | |
| Empty | `EmptyState` | icon + message + optional action |

Use `.pr-segmented` around `.pr-segment` buttons for compact view/filter mode
choices. Add `.pr-segment-active` and `aria-pressed="true"` to the selected
button. Do not recreate active filters with gradient pills.

Form rule: wrap each control in `<Field htmlFor=… error=…>`, give the control a
matching `id`, and add `pr-input--error` + `aria-invalid`/`aria-describedby`
when it has an error. Use `<FormError message={error} />` for form-level errors.

## Mobile (`apps/mobile`)

### Tokens live in Dart
[`lib/core/theme/tokens.dart`](../apps/mobile/lib/core/theme/tokens.dart):
`AppColors` (semantic — `success/warning/danger/info` + `brand/teal`),
`AppSpacing` (4pt grid), `AppRadius`, `AppTextStyles`, `AppMotion`,
`AppGradients`. Never use raw `Colors.red/green/orange` or inline
`TextStyle(fontSize: …)` — map to the semantic token / text style.

### Shared widgets (`lib/shared/widgets/`)
| Need | Use |
|------|-----|
| Card | `PrCard` (pass `accentColor` for a status stripe) |
| Status pill | `PrBadge` (tone enum) |
| Button | `PrButton` (`primary \| secondary \| ghost \| destructive`, `loading`, `icon`) |
| KPI tile | `PrKpiCard` (renders a sparkline from `sparkValues`) |
| Wizard steps | `PrStepIndicator` |
| **AI output** | `PrAiCallout` — consistent brand-tinted treatment for any AI-generated guidance |
| Loading / empty | `SkeletonCard` / `SkeletonBox` · `EmptyStateView` |

Screen rule: lists use `SkeletonCard` (loading) + `EmptyStateView` (empty/error)
+ staggered entrance (`.animate(delay: (i*N).ms).fadeIn().slideY()`). Save
buttons use `PrButton(loading: …)` — never a raw `FilledButton`/`ElevatedButton`
with an inline spinner. AI surfaces use `PrAiCallout`.

---

## Aurora design language (Phase 4)

A single visual identity propagated through tokens — so refreshing the palette
restyles the whole app at once instead of per-page.

- **Signature gradient** — web `var(--pr-grad-aurora)` (brand → violet → teal) and
  `var(--pr-grad-aurora-soft)`; mobile `AppGradients.aurora`. Use for hero/brand
  moments. The `--pr-violet-500` / `AppColors.violet500` token anchors the mid-stop.
- **Density mode (web)** — `<html data-density="compact">` (toggled in the header,
  persisted to `localStorage["pr_density"]`). Data surfaces read `--pr-pad-cell` /
  `--pr-pad-cell-x`; `DataTable` cells use the `.pr-th` / `.pr-td` classes and inputs
  shrink under compact. New table cells should use `.pr-th`/`.pr-td`, not hardcoded
  `px-/py-`, so they respect density.
- **Motion** — reuse `var(--pr-ease)` (web) / `AppMotion` curves (mobile); respect
  `prefers-reduced-motion`. Web Motion components are wrapped by
  `MotionProvider`, which applies `reducedMotion="user"` globally.

## Visual smoke checks

`e2e/visual-smoke.spec.ts` captures attached screenshots for the dashboard at
1440×900, 768×1024, and 390×844 in light and dark themes. It also captures
representative field, client, sales, inventory, and admin routes and fails on
page-level horizontal overflow. Run it with:

```bash
pnpm --filter @neusaat/web e2e -- visual-smoke.spec.ts
```

## Page archetypes

Every page/screen maps to one archetype; build with the shared shells, don't
reinvent headers/filters.

| Archetype | Web standard | Mobile standard |
|-----------|--------------|-----------------|
| **Overview** | `PageHeader` + bento KPI band + panels | hero header + `PrKpiCard` row + sections |
| **Directory** | `PageHeader` + filter bar + `DataTable` + detail drawer | search + `PrCard` list + tap-through |
| **Detail** | glass header + tabbed body | tabbed `PrCard` detail |
| **Pipeline** | status pills + `DataTable`/board + bulk actions | status-accented `PrCard` list |
| **Form/Wizard** | `Field`/`FormError` + review step | `PrStepIndicator` + `PrButton(loading:)` |
| **Analytics** | `PageHeader` + chart/stat grid | `PrKpiCard` row + painters (sparkline/gauge/radar) |

**Web header rule:** start every page with
[`<PageHeader eyebrow title description actions>`](../apps/web/components/ui/PageHeader.tsx)
(optional trailing `children` for KPI pills / inline alerts). The A1–A3 module
pages (`tour-plan`, `coverage`, `org`, `incentives`, `detailing`, `events`) are
the reference implementations.
