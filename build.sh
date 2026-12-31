#!/usr/bin/env bash
set -o pipefail
echo "== env =="
uname -a || true
(google-chrome --version || google-chrome-stable --version || true)
echo "exit4=$(curl -4 -s --max-time 15 https://api.ipify.org || true)"
which xvfb-run || true
echo "== install =="
npm i playwright --no-audit --no-fund 2>&1 | tail -2
export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
node -e "console.log('pw', require('playwright/package.json').version)" 2>&1 || true
echo "== run =="
timeout 700 xvfb-run -a --server-args="-screen 0 1440x900x24" node run.js 2>&1 | tee run.log
rc=${PIPESTATUS[0]}
if [ -f result.json ]; then echo '===R118B64_BEGIN==='; base64 -w0 result.json; echo; echo '===R118B64_END==='; fi
exit $rc
