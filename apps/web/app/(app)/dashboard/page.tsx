"use client";

import { useQuery } from "@tanstack/react-query";
import { motion, useInView } from "motion/react";
import { useRef } from "react";
import {
  CalendarDays,
  Activity,
  UserCheck,
  ClipboardList,
  CalendarPlus,
  Users,
  FlaskConical,
  Tractor,
  FileSignature,
  UsersRound,
} from "lucide-react";
import { fetchDashboardStats } from "@/lib/api";
import { HeroBanner } from "@/components/dashboard/HeroBanner";
import { KPICard } from "@/components/dashboard/KPICard";
import { SkeletonCard } from "@/components/ui/SkeletonCard";
import { QuickActionCard } from "@/components/dashboard/QuickActionCard";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { AIInsightsPanel } from "@/components/dashboard/AIInsightsPanel";
import { ApprovalsPanel } from "@/components/dashboard/ApprovalsPanel";
import { AlertsPanel } from "@/components/dashboard/AlertsPanel";
import { CelebrationsPanel } from "@/components/dashboard/CelebrationsPanel";
import { RecentActivity } from "@/components/dashboard/RecentActivity";
import { UpcomingVisits } from "@/components/dashboard/UpcomingVisits";
import { staggerContainer, staggerItem } from "@/lib/animations";
import { usePermStore } from "@/stores/permStore";
import { useAuthStore } from '@/stores/authStore';
import { RoleDashboard } from '@/components/dashboard/RoleDashboard';

export default function DashboardPage() {
  const enabled = useAuthStore(state => state.user?.roleDashboardEnabled === true);
  return enabled ? <RoleDashboard fallback={<LegacyDashboard />} /> : <LegacyDashboard />;
}

function LegacyDashboard() {
  const canAi = usePermStore((state) => state.canAi);
  const { data, isLoading } = useQuery({
    queryKey: ["dashboard-stats"],
    queryFn: fetchDashboardStats,
  });

  const kpiRef = useRef<HTMLDivElement>(null);
  const kpiInView = useInView(kpiRef, { once: true, margin: "-80px" });

  const qaRef = useRef<HTMLDivElement>(null);
  const qaInView = useInView(qaRef, { once: true, margin: "-80px" });

  return (
    <div className="space-y-7">
      <HeroBanner
        visitsToday={data?.visitsToday  ?? 0}
        activeReps={data?.activeReps    ?? 0}
        pendingDcrs={data?.pendingDcrs  ?? 0}
        visitsMonth={data?.visitsMonth  ?? 0}
      />

      {/* Decision queue first — it is the only section that blocks other
          people's work, and it had no home on this page before. */}
      {data && <ApprovalsPanel approvals={data.approvals} scope={data.scope} />}

      {/* KPI grid */}
      <section aria-label="Key metrics">
        <SectionEyebrow label="Operating metrics" />
        <motion.div
          ref={kpiRef}
          variants={staggerContainer}
          initial="hidden"
          animate={kpiInView ? "visible" : "hidden"}
          className="grid grid-cols-2 lg:grid-cols-4 gap-4"
        >
          {isLoading || !data ? (
            <>
              <SkeletonCard />
              <SkeletonCard />
              <SkeletonCard />
              <SkeletonCard />
            </>
          ) : (
            <>
              <motion.div variants={staggerItem}>
                <KPICard
                  label="Today's Visits"
                  value={data.visitsToday}
                  delta={data.visitsTodayDelta}
                  spark={data.sparkVisits}
                  tone="blue"
                  Icon={CalendarDays}
                />
              </motion.div>
              <motion.div variants={staggerItem}>
                <KPICard
                  label="Visits This Month"
                  value={data.visitsMonth}
                  spark={data.sparkVisitsMonth}
                  tone="violet"
                  Icon={Activity}
                />
              </motion.div>
              <motion.div variants={staggerItem}>
                <KPICard
                  label="Active Reps"
                  value={data.activeReps}
                  delta={data.activeRepsDelta}
                  spark={data.sparkActiveReps}
                  tone="emerald"
                  Icon={UserCheck}
                />
              </motion.div>
              <motion.div variants={staggerItem}>
                <KPICard
                  label="Pending DCRs"
                  value={data.pendingDcrs}
                  delta={data.pendingDcrsDelta}
                  spark={data.sparkPendingDcrs}
                  tone="amber"
                  Icon={ClipboardList}
                />
              </motion.div>
            </>
          )}
        </motion.div>
      </section>

      {/* Quick actions */}
      <section aria-label="Quick actions">
        <SectionEyebrow label="Priority actions" />
        <motion.div
          ref={qaRef}
          variants={staggerContainer}
          initial="hidden"
          animate={qaInView ? "visible" : "hidden"}
          className="grid grid-cols-2 lg:grid-cols-4 gap-4"
        >
          <motion.div variants={staggerItem}>
            <QuickActionCard
              href="/visits/new"
              label="Plan Visit"
              description="Schedule doctor coverage"
              Icon={CalendarPlus}
              accent="var(--pr-brand-500)"
            />
          </motion.div>
          <motion.div variants={staggerItem}>
            <QuickActionCard
              href="/doctors"
              label="Doctors"
              description="Manage HCP relationships"
              Icon={Users}
              accent="var(--pr-accent-500)"
            />
          </motion.div>
          <motion.div variants={staggerItem}>
            <QuickActionCard
              href="/chemists"
              label="Chemists"
              description="Retail & pharmacy network"
              Icon={FlaskConical}
              accent="var(--pr-info-500)"
            />
          </motion.div>
          <motion.div variants={staggerItem}>
            <QuickActionCard
              href="/farms"
              label="Farms"
              description="Veterinary & farm clients"
              Icon={Tractor}
              accent="var(--pr-success-500)"
            />
          </motion.div>
          <motion.div variants={staggerItem}>
            <QuickActionCard
              href="/dcr"
              label="DCR List"
              description="Review field submissions"
              Icon={FileSignature}
              accent="var(--pr-warning-500)"
            />
          </motion.div>
          <motion.div variants={staggerItem}>
            <QuickActionCard
              href="/team"
              label="Team"
              description="Track rep execution"
              Icon={UsersRound}
              accent="var(--pr-success-500)"
            />
          </motion.div>
        </motion.div>
      </section>

      {/* Field insights + Alerts */}
      <section aria-label="Field insights and alerts">
        <SectionEyebrow
          label={canAi() ? "Manager intelligence" : "Alerts"}
          action={canAi() ? (
            <a
              href="/insights"
              className="pr-underline-reveal text-xs font-medium"
              style={{ color: "var(--pr-brand-600)" }}
            >
              View all →
            </a>
          ) : undefined}
        />
        <div className={canAi() ? "grid lg:grid-cols-2 gap-4" : "grid gap-4"}>
          {canAi() && <AIInsightsPanel />}
          <AlertsPanel />
        </div>
      </section>

      {/* Visits + Activity */}
      <section aria-label="Today's visits and activity">
        <SectionEyebrow
          label="Field activity"
          action={
            <a
              href="/visits"
              className="pr-underline-reveal text-xs font-medium"
              style={{ color: "var(--pr-brand-600)" }}
            >
              View all →
            </a>
          }
        />
        <div className="grid lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2">
            <UpcomingVisits />
          </div>
          <RecentActivity />
        </div>
      </section>

      {/* Doctor celebrations */}
      <section aria-label="Doctor celebrations">
        <SectionEyebrow
          label="Relationship moments"
          action={
            <a
              href="/doctors"
              className="pr-underline-reveal text-xs font-medium"
              style={{ color: "var(--pr-brand-600)" }}
            >
              View doctors →
            </a>
          }
        />
        <CelebrationsPanel />
      </section>
    </div>
  );
}
