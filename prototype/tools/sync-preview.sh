#!/bin/bash
# Copies the prototype into the visual companion's folder so the browser pane shows the latest build.
set -e
P="$(cd "$(dirname "$0")/.." && pwd)"
C=/private/tmp/claude-501/-Users-isaacwinters/ce78c996-f990-4fd2-9549-db3ef70004b0/scratchpad/companion/.superpowers/brainstorm/21932-1792600143/content
cp "$P"/files/{proto.css,proto-data.js,proto-components.js,proto-app.js} "$P"/files/page-*.js "$C/"
sed 's|"files/|"/files/|g' "$P/index.html" > "$C/dashboard.html"
echo synced
