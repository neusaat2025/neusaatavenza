import { prisma } from "../src/db.js";
import { kvGetJson } from "../src/lib/kv.js";
import { permissionFor } from "../src/routes/rbac.js";
import { mirrorLegacyNotifications } from "../src/services/notification-inbox.service.js";

const users = await prisma.user.findMany({
  where: { accountStatus: "ACTIVE" },
  select: { id: true, tenantId: true, role: true },
});
let completed = 0;
for (const user of users) {
  const redisRows = await kvGetJson<Array<Record<string, unknown>>>(`notifications:${user.tenantId}:${user.id}`) ?? [];
  const includeAdminPayroll = ["admin", "super_admin"].includes(user.role)
    && await permissionFor(user.tenantId, user.role, "integrations") === "full";
  await mirrorLegacyNotifications({
    tenantId: user.tenantId, userId: user.id, role: user.role,
    redisRows, includeAdminPayroll,
  });
  completed += 1;
}
console.log(JSON.stringify({ usersScanned: users.length, usersCompleted: completed }));
await prisma.$disconnect();
