const email = process.argv[2] ?? "admin@apex.com";
const password = process.argv[3] ?? "Demo@1234";

async function main() {
  const res = await fetch("http://localhost:4000/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const text = await res.text();
  console.log("status", res.status);
  console.log("headers", Object.fromEntries(res.headers.entries()));
  console.log("body", text);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
