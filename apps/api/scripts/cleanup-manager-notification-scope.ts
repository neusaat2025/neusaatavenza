import { prisma } from "../src/db.js";

const commit = process.argv.includes("--commit");
const candidates = await prisma.notification.findMany({
  where: {
    sourceType: "alert",
    recipientBasis: null,
    user: { role: { notIn: ["admin", "super_admin"] } },
  },
  select: {
    id: true,
    tenantId: true,
    userId: true,
    type: true,
    readAt: true,
    dedupeKey: true,
    user: { select: { role: true } },
  },
});

const alertIdFor = new Map<string, string>();
for (const row of candidates) {
  const match = /^alert:(.+)$/.exec(row.dedupeKey);
  if (match) alertIdFor.set(row.id, match[1]);
}
const broadcastAlerts = await prisma.alert.findMany({
  where: { id: { in: [...new Set(alertIdFor.values())] }, userId: null },
  select: { id: true },
});
const broadcastIds = new Set(broadcastAlerts.map(row => row.id));
const removable = candidates.filter(row => broadcastIds.has(alertIdFor.get(row.id) ?? ""));

const grouped = new Map<string, { tenantId: string; type: string; recipientRole: string; rows: number; unread: number; users: Set<string> }>();
for (const row of removable) {
  const key = `${row.tenantId}\u0000${row.type}\u0000${row.user.role}`;
  const current = grouped.get(key) ?? {
    tenantId: row.tenantId, type: row.type, recipientRole: row.user.role,
    rows: 0, unread: 0, users: new Set<string>(),
  };
  current.rows += 1;
  if (!row.readAt) current.unread += 1;
  current.users.add(row.userId);
  grouped.set(key, current);
}

let deleted = 0;
if (commit && removable.length) {
  const result = await prisma.notification.deleteMany({ where: { id: { in: removable.map(row => row.id) } } });
  deleted = result.count;
}

console.log(JSON.stringify({
  mode: commit ? "commit" : "report-only",
  candidatesScanned: candidates.length,
  removableRows: removable.length,
  deleted,
  groups: [...grouped.values()].map(({ users, ...row }) => ({ ...row, affectedUsers: users.size })),
  note: "Unread counts are query-derived and therefore recalculate immediately after deletion.",
}, null, 2));

await prisma.$disconnect();
