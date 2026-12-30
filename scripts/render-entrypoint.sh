#!/bin/sh
set -eu
if [ -n "${GARAMUT_MEDIA_DIR:-}" ]; then
  install -d -m 0700 -o node -g node "$GARAMUT_MEDIA_DIR"
fi
exec gosu node "$@"
