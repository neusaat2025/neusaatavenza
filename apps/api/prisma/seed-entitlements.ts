// The command lives in src/cli so it is compiled into the production image
// (which has dist/ but not src/). Run locally with:
//   pnpm --filter api prisma:seed-entitlements [-- --assign=slug:planKey]
import "../src/cli/seed-entitlements.js";
