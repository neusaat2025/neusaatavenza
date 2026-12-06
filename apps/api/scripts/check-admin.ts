import { prisma } from "../src/db.js";
import bcrypt from "bcryptjs";

async function main() {
  const email = process.argv[2] ?? "admin@apex.com";
  const password = process.argv[3] ?? "Demo@1234";
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    console.error("User not found:", email);
    process.exit(2);
  }
  console.log("Found user:", user.email, "id:", user.id, "role:", user.role);
  const ok = await bcrypt.compare(password, user.passwordHash);
  console.log("Password match:", ok);
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(3);
});
