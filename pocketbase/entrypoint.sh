#!/bin/sh
set -eu

# Default mode: serve PocketBase with immutable mounted release folders when present.
if [ "${1:-serve}" = "serve" ]; then
	shift || true
	set -- /usr/local/bin/pocketbase serve \
		--http="${PB_HTTP:-0.0.0.0:8090}" \
		--dir="${PB_DATA_DIR:-/pb/pb_data}" \
		"$@"
	[ -d /pb/release/pb_hooks ] && set -- "$@" --hooksDir=/pb/release/pb_hooks
	[ -d /pb/release/pb_migrations ] && set -- "$@" --migrationsDir=/pb/release/pb_migrations
	[ -d /pb/release/pb_public ] && set -- "$@" --publicDir=/pb/release/pb_public
	exec "$@"
fi

# Direct PocketBase subcommand (e.g. superuser, migrate) or utility command.
if [ "$1" = "pocketbase" ]; then
	shift
	exec /usr/local/bin/pocketbase "$@"
fi

exec "$@"
