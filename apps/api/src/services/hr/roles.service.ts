import { z } from "zod";
import { prisma } from "../../db.js";
import type { AuthContext } from "../../lib/access-control.js";
import { isCustodian } from "../inventory-custody.service.js";
import { HrError } from "./employees.service.js";
import { GRANTABLE_MODULES, LEVELS } from "./custom-roles.js";

/** Building custom HR roles and giving them to people. Company admins only (see the route). */

const permissions = z
  .record(z.enum(GRANTABLE_MODULES), z.enum(["none", ...LEVELS] as ["none", "read", "write", "full"]))
  .transform((p) => Object.entries(p).filter(([, level]) => level !== "none") as Array<[string, string]>);
const name = z.string().trim().min(2, "Give the role a name").max(60);
const description = z.string().trim().max(300).transform((v) => v || null).nullable().optional();

export const CreateRole = z.object({ name, description, permissions }).strict();
export const UpdateRole = z.object({ name: name.optional(), description, isActive: z.boolean().optional(), permissions: permissions.optional() }).strict();
export const SetPersonRoles = z.object({ roleIds: z.array(z.string().min(1).max(64)).max(20) }).strict();

const INCLUDE = {
  permissions: { select: { module: true, access: true } },
  _count: { select: { members: true } },
} as const;

type Row = { id: string; name: string; description: string | null; isActive: boolean; permissions: Array<{ module: string; access: string }>; _count: { members: number } };
const present = (r: Row) => ({
  id: r.id, name: r.name, description: r.description, isActive: r.isActive, members: r._count.members,
  permissions: Object.fromEntries(r.permissions.map((p) => [p.module, p.access])),
});

/** Roles change what people can open, so open sessions must refresh. */
const refreshSessions = (tenantId: string) => prisma.tenant.update({ where: { id: tenantId }, data: { accessScopeRevision: { increment: 1 } } });

async function assertFreeName(tenantId: string, roleName: string, exceptId?: string) {
  const clash = await prisma.tenantRole.findFirst({ where: { tenantId, name: { equals: roleName, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } });
  if (clash) throw new HrError(409, "DUPLICATE", "A role with that name already exists.", { field: "name" });
}

export async function listRoles(tenantId: string) {
  const rows = await prisma.tenantRole.findMany({ where: { tenantId }, include: INCLUDE, orderBy: [{ name: "asc" }, { id: "asc" }] });
  return rows.map(present);
}

export async function createRole(tenantId: string, input: z.output<typeof CreateRole>) {
  if (!input.permissions.length) throw new HrError(400, "NO_ACCESS", "Choose at least one screen this role can open.", { field: "permissions" });
  await assertFreeName(tenantId, input.name);
  const row = await prisma.tenantRole.create({
    data: { tenantId, name: input.name, description: input.description ?? null, permissions: { create: input.permissions.map(([module, access]) => ({ module, access })) } },
    include: INCLUDE,
  });
  return present(row);
}

export async function updateRole(tenantId: string, id: string, input: z.output<typeof UpdateRole>) {
  const row = await prisma.$transaction(async (tx) => {
    if (!(await tx.tenantRole.findFirst({ where: { id, tenantId }, select: { id: true } }))) throw new HrError(404, "NOT_FOUND", "That role was not found.");
    if (input.name) await assertFreeName(tenantId, input.name, id);
    if (input.permissions && !input.permissions.length) throw new HrError(400, "NO_ACCESS", "Choose at least one screen this role can open.", { field: "permissions" });
    if (input.permissions) {
      await tx.tenantRolePermission.deleteMany({ where: { roleId: id } });
      await tx.tenantRolePermission.createMany({ data: input.permissions.map(([module, access]) => ({ roleId: id, module, access })) });
    }
    return tx.tenantRole.update({
      where: { id },
      data: { ...(input.name !== undefined ? { name: input.name } : {}), ...(input.description !== undefined ? { description: input.description } : {}), ...(input.isActive !== undefined ? { isActive: input.isActive } : {}) },
      include: INCLUDE,
    });
  });
  await refreshSessions(tenantId);
  return present(row);
}

/** As in HRMS, a role somebody holds cannot be deleted. Take it away from them first, or switch it off. */
export async function deleteRole(tenantId: string, id: string) {
  const role = await prisma.tenantRole.findFirst({ where: { id, tenantId }, include: INCLUDE });
  if (!role) throw new HrError(404, "NOT_FOUND", "That role was not found.");
  if (role._count.members) {
    throw new HrError(409, "ROLE_IN_USE", `${role._count.members} ${role._count.members === 1 ? "person holds" : "people hold"} this role. Take it away from them first, or switch the role off.`);
  }
  await prisma.tenantRole.delete({ where: { id } });
}

export async function roleMembers(tenantId: string, id: string) {
  if (!(await prisma.tenantRole.findFirst({ where: { id, tenantId }, select: { id: true } }))) throw new HrError(404, "NOT_FOUND", "That role was not found.");
  const rows = await prisma.userTenantRole.findMany({
    where: { tenantId, roleId: id }, orderBy: { assignedAt: "asc" },
    select: { assignedAt: true, user: { select: { id: true, name: true, email: true, role: true } } },
  });
  return rows.map((r) => ({ ...r.user, assignedAt: r.assignedAt }));
}

export async function rolesOfPerson(tenantId: string, userId: string) {
  const user = await prisma.user.findFirst({ where: { id: userId, tenantId }, select: { id: true, role: true } });
  if (!user) throw new HrError(404, "NOT_FOUND", "That person was not found.");
  const rows = await prisma.userTenantRole.findMany({ where: { tenantId, userId }, select: { roleId: true } });
  // Warehouse staff keep their own workspace; a role would show menus they cannot open.
  const warehouse = user.role !== "admin" && user.role !== "super_admin" && (await isCustodian({ sub: user.id, tenantId, role: user.role } as AuthContext));
  return { roleIds: rows.map((r) => r.roleId), warehouse };
}

/** Replaces the person's custom roles. */
export async function setRolesOfPerson(actor: AuthContext, userId: string, input: z.infer<typeof SetPersonRoles>) {
  const { tenantId } = actor;
  const roleIds = [...new Set(input.roleIds)];
  const result = await prisma.$transaction(async (tx) => {
    if (!(await tx.user.findFirst({ where: { id: userId, tenantId }, select: { id: true } }))) throw new HrError(404, "NOT_FOUND", "That person was not found.");
    const found = await tx.tenantRole.count({ where: { tenantId, id: { in: roleIds } } });
    if (found !== roleIds.length) throw new HrError(400, "UNKNOWN_ROLE", "One of those roles was not found.", { field: "roleIds" });
    const before = (await tx.userTenantRole.findMany({ where: { tenantId, userId }, select: { roleId: true } })).map((r) => r.roleId);
    await tx.userTenantRole.deleteMany({ where: { tenantId, userId, roleId: { notIn: roleIds } } });
    const adding = roleIds.filter((id) => !before.includes(id));
    if (adding.length) await tx.userTenantRole.createMany({ data: adding.map((roleId) => ({ tenantId, userId, roleId, assignedById: actor.sub })) });
    return { added: adding, removed: before.filter((id) => !roleIds.includes(id)) };
  });
  await refreshSessions(tenantId);
  return { roleIds, ...result };
}
