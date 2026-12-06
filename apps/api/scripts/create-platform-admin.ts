/**
 * Create or reset a platform (product owner) admin account.
 *
 *   PLATFORM_ADMIN_PASSWORD='...' pnpm --filter api data:create-platform-admin -- --email=you@company.com --name="Your Name"
 *
 * The password is read from the environment, never from the command line, so it
 * does not end up in shell history. Re-running for an existing email resets the
 * password and re-activates the account.
 */
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient();

function arg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

async function main() {
  const email = arg("email")?.trim().toLowerCase();
  const name = arg("name")?.trim() || "Platform Admin";
  const password = process.env.PLATFORM_ADMIN_PASSWORD;
  if (!email) throw new Error("--email is required");
  if (!password || password.length < 12) {
    throw new Error("Set PLATFORM_ADMIN_PASSWORD (at least 12 characters) in the environment");
  }
  const passwordHash = await bcrypt.hash(password, 12);
  const admin = await prisma.platformAdmin.upsert({
    where: { email },
    create: { email, name, passwordHash },
    update: { name, passwordHash, isActive: true },
  });
  console.log(`platform admin ready: ${admin.email} (${admin.id})`);
}

main()
  .catch((err) => {
    console.error(err.message ?? err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
