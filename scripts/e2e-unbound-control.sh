#!/usr/bin/env bash
# Real-world check of the Unbound remote-control client (src/lib/resolver-flush/unbound-target.ts)
# against a throwaway Unbound container. Requires docker and network access to pull alpine + the
# unbound package. The control port is published on 127.0.0.1 only, on a random free port.
# Usage: scripts/e2e-unbound-control.sh
set -euo pipefail
cd "$(dirname "$0")/.."

command -v docker >/dev/null || { echo "ERROR: docker is required"; exit 1; }

NAME="e2e-unbound-control-$$"
WORK=$(mktemp -d)
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT

docker run -d --name "$NAME" -p 127.0.0.1::8953 alpine:3.22 sh -c '
  set -e
  apk add --no-cache unbound openssl >/dev/null
  unbound-control-setup >/dev/null 2>&1
  cat > /etc/unbound/unbound.conf <<CONF
server:
    interface: 127.0.0.1
    port: 5353
remote-control:
    control-enable: yes
    control-interface: 0.0.0.0
    control-port: 8953
    control-use-cert: yes
    server-key-file: "/etc/unbound/unbound_server.key"
    server-cert-file: "/etc/unbound/unbound_server.pem"
    control-key-file: "/etc/unbound/unbound_control.key"
    control-cert-file: "/etc/unbound/unbound_control.pem"
CONF
  exec unbound -d -c /etc/unbound/unbound.conf
' >/dev/null

PORT=$(docker port "$NAME" 8953/tcp | head -n1 | sed 's/.*://')
echo "container $NAME, control port 127.0.0.1:$PORT"

# Wait until the certificates exist and the control port answers.
for _ in $(seq 1 60); do
  if docker exec "$NAME" sh -c 'test -s /etc/unbound/unbound_control.pem && unbound-control status >/dev/null 2>&1'; then break; fi
  sleep 1
done
docker exec "$NAME" unbound-control status >/dev/null || { echo "ERROR: unbound did not start"; docker logs "$NAME" | tail -20; exit 1; }

docker cp "$NAME":/etc/unbound/unbound_server.pem "$WORK/server.pem"
docker cp "$NAME":/etc/unbound/unbound_control.pem "$WORK/client.pem"
docker cp "$NAME":/etc/unbound/unbound_control.key "$WORK/client.key"

cat > "$WORK/run.ts" <<'TS'
import fs from 'node:fs';
const { E2E_REPO, E2E_WORK, E2E_PORT } = process.env as Record<string, string>;
const rd = (f: string) => fs.readFileSync(`${E2E_WORK}/${f}`, 'utf8');
(async () => {
  const { unboundFlush, unboundStatus } = await import(`${E2E_REPO}/src/lib/resolver-flush/unbound-target`);
  const cfg = { host: '127.0.0.1', port: Number(E2E_PORT), serverCert: rd('server.pem') };
  const secrets = { clientCert: rd('client.pem'), clientKey: rd('client.key') };
  const status = await unboundStatus(cfg, secrets);
  console.log('status:', JSON.stringify(status));
  const flush = await unboundFlush(cfg, secrets, 'example.com');
  console.log('flush_zone example.com:', JSON.stringify(flush));
  if (!status.ok || !flush.ok) process.exit(1);
  console.log('E2E OK');
})();
TS
E2E_REPO="$PWD" E2E_WORK="$WORK" E2E_PORT="$PORT" npx tsx "$WORK/run.ts"
