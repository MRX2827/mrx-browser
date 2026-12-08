#!/usr/bin/env bash
# MRX: npm ci, then build for the selected supported target.
set -euo pipefail
cd "$(dirname "$0")/.."
MRX_TARGET="${1:-mac:intel}"
npm ci --no-audit --no-fund
export CSC_IDENTITY_AUTO_DISCOVERY=false
npm run "dist:$MRX_TARGET"
