"use client";

/**
 * Standalone route for the rep sample allocation.
 *
 * The same panel is also mounted as the "My Allocation" tab on the Samples
 * page — where the tester expected to find it, between Inventory and History,
 * matching mobile. This route stays so existing links keep working, and both
 * render one implementation rather than a copy.
 */
import { MyAllocationPanel } from "@/components/samples/MyAllocationPanel";

export default function SampleBudgetPage() {
  return <MyAllocationPanel />;
}
