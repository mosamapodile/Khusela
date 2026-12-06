#!/bin/sh
cd "$(dirname "$0")"
echo "Starting Khusela (build 6) on http://localhost:8090 ..."
( sleep 2; (open http://localhost:8090/ 2>/dev/null || xdg-open http://localhost:8090/ 2>/dev/null) ) &
python3 server.py
