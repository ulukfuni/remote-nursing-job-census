#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
node census.mjs --doctor
node census.mjs --out .data --delay 400
node analyze.mjs .data
