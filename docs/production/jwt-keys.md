# JWT key pair (Phase 6)

Production deploys sign access tokens with RS256. Generate the key pair on a
secure operator workstation and copy them into `./secrets/` next to
`docker-compose.prod.yml` (the directory is gitignored).

```bash
mkdir -p secrets
openssl genrsa -out secrets/jwt_private.pem 4096
openssl rsa -in secrets/jwt_private.pem -pubout -out secrets/jwt_public.pem
chmod 600 secrets/jwt_private.pem
chmod 644 secrets/jwt_public.pem
```

`docker-compose.prod.yml` mounts both files into the `api` container at
`/run/secrets/`. The API reads them via `JWT_PRIVATE_KEY_PATH` /
`JWT_PUBLIC_KEY_PATH`.

## Rotation

1. Generate a new pair (`jwt_private.new.pem`, `jwt_public.new.pem`).
2. Swap the files atomically (`mv` is atomic on POSIX).
3. Rolling-restart the API: `docker compose -f docker-compose.prod.yml up -d --no-deps api`.
4. Active access tokens (15 min TTL) expire naturally; refresh tokens are
   stored in the DB and continue to work because they are opaque secrets,
   not JWTs.

## Local development

If `JWT_ALG` is unset (or set to `HS256`) the API falls back to symmetric
HMAC with `JWT_SECRET`. The dev secret has a hardcoded fallback, so the
local stack works out of the box - but production MUST use RS256.
