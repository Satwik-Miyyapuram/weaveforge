#!/usr/bin/env bash
# Daily copy of the production database, so a bad migration or a broken disk
# costs at most one day.
#
# Install on the OCI VM:
#   sudo install -m 755 pg-backup.sh /usr/local/bin/weaveforge-pg-backup
#   sudo systemctl enable --now weaveforge-pg-backup.timer
#
# with these two units in /etc/systemd/system/:
#
#   weaveforge-pg-backup.service
#     [Unit]
#     Description=Daily dump of the WeaveForge database
#     [Service]
#     Type=oneshot
#     ExecStart=/usr/local/bin/weaveforge-pg-backup
#
#   weaveforge-pg-backup.timer
#     [Unit]
#     Description=Dump the WeaveForge database once a day
#     [Timer]
#     OnCalendar=*-*-* 03:30:00 UTC
#     Persistent=true
#     [Install]
#     WantedBy=timers.target
#
# Each run writes daily-<UTC time>.dump (pg_dump custom format) and keeps the
# newest KEEP of them. Dumps taken by hand (pre-0165.dump and so on) are never
# pruned. Restore one with:
#   docker exec -i weaveforge-postgres pg_restore -U $POSTGRES_USER -d <empty db> < daily-....dump
#
# A failed run leaves no file behind and writes a line to the system journal.

set -euo pipefail

CONTAINER=${CONTAINER:-weaveforge-postgres}
DIR=${DIR:-/home/ubuntu/backups}
KEEP=${KEEP:-14}

mkdir -p "$DIR"
out="$DIR/daily-$(date -u +%Y%m%d-%H%M).dump"
tmp="$out.part"
trap 'rm -f "$tmp"' EXIT

fail() {
  logger -t weaveforge-pg-backup -p user.err "$1"
  echo "$1" >&2
  exit 1
}

docker exec "$CONTAINER" sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$tmp" \
  || fail "pg_dump of $CONTAINER failed"
# A dump pg_restore cannot list is not a backup.
docker exec -i "$CONTAINER" pg_restore --list < "$tmp" > /dev/null \
  || fail "dump of $CONTAINER does not read back"
mv "$tmp" "$out"

ls -1t "$DIR"/daily-*.dump | tail -n +"$((KEEP + 1))" | xargs -r rm -f --
echo "$out $(du -h "$out" | cut -f1)"
