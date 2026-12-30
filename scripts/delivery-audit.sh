#!/usr/bin/env bash
set -euo pipefail

# SignalFlow AI — Clean Delivery Audit
# Portable across macOS bash 3.2.57 / BSD grep -E and Linux CI.
# Audits tracked and non-gitignored untracked files from git ls-files.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${REPO_ROOT}"

AUDIT_SELF="scripts/delivery-audit.sh"
OVERALL_FAIL=0
PASS_COUNT=0
FAIL_COUNT=0

TMP_FILES="$(mktemp "${TMPDIR:-/tmp}/sf_audit_files.XXXXXX")"
cleanup() {
  rm -f "${TMP_FILES}"
}
trap cleanup EXIT

git ls-files --cached --others --exclude-standard | while IFS= read -r relpath; do
  if [ -n "${relpath}" ] && [ -f "${relpath}" ]; then
    printf '%s\n' "${relpath}"
  fi
done > "${TMP_FILES}"

pass_check() {
  PASS_COUNT=$((PASS_COUNT + 1))
  printf '[PASS] %s\n' "$1"
}

fail_check() {
  FAIL_COUNT=$((FAIL_COUNT + 1))
  OVERALL_FAIL=1
  printf '[FAIL] %s\n' "$1"
  if [ $# -ge 2 ] && [ -n "$2" ]; then
    printf '%s\n' "$2" | sed 's/^/       /'
  fi
}

# ---------------------------------------------------------------------------
# Check 1: Hardcoded secrets & private key blocks
# ---------------------------------------------------------------------------
SECRET_RE='(sk-[A-Za-z0-9_-]{20,}|gsk_[A-Za-z0-9_-]{20,}|github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|-----BEGIN [A-Z ]*PRIVATE KEY-----)'
SECRET_HITS=""
while IFS= read -r f; do
  [ "${f}" = "${AUDIT_SELF}" ] && continue
  [ "${f}" = "package-lock.json" ] && continue
  hits="$(grep -nE "${SECRET_RE}" "${f}" 2>/dev/null || true)"
  if [ -n "${hits}" ]; then
    if printf '%s\n' "${f}" | grep -qE '^tests/'; then
      hits="$(printf '%s\n' "${hits}" | sed -E 's/sk-(test|fake)-[A-Za-z0-9_-]+//g; s/[A-Za-z0-9_-]*test-placeholder[A-Za-z0-9_-]*//g' | grep -E "${SECRET_RE}" || true)"
    fi
    if [ -n "${hits}" ]; then
      SECRET_HITS="${SECRET_HITS}${f}:"$'\n'"${hits}"$'\n'
    fi
  fi
done < "${TMP_FILES}"
if [ -z "${SECRET_HITS}" ]; then
  pass_check "Check 1: Zero hardcoded secrets or private keys"
else
  fail_check "Check 1: Potential secret or private key detected" "${SECRET_HITS}"
fi

# ---------------------------------------------------------------------------
# Check 2: Concrete personal absolute filesystem paths
# ---------------------------------------------------------------------------
PATH_RE='/(Users|home)/[A-Za-z0-9_-][A-Za-z0-9._-]*'
PATH_HITS=""
while IFS= read -r f; do
  [ "${f}" = "${AUDIT_SELF}" ] && continue
  [ "${f}" = "package-lock.json" ] && continue
  hits="$(grep -nE "${PATH_RE}" "${f}" 2>/dev/null || true)"
  if [ -n "${hits}" ]; then
    PATH_HITS="${PATH_HITS}${f}:"$'\n'"${hits}"$'\n'
  fi
done < "${TMP_FILES}"
if [ -z "${PATH_HITS}" ]; then
  pass_check "Check 2: Zero personal absolute filesystem paths"
else
  fail_check "Check 2: Concrete personal filesystem path detected" "${PATH_HITS}"
fi

# ---------------------------------------------------------------------------
# Check 3: Local proxy hardcoding
# ---------------------------------------------------------------------------
PROXY_RE='(127\.0\.0\.1|localhost|\[::1\]):(7890|7891|1080|8080|8118)|(http|https|all)_proxy='
PROXY_HITS=""
while IFS= read -r f; do
  [ "${f}" = "${AUDIT_SELF}" ] && continue
  case "${f}" in
    src/*|tests/*|scripts/*|.github/*|.env.example|docker-compose.yml|Dockerfile|orca.yaml|package.json|*.config.*|tsconfig.json)
      hits="$(grep -inE "${PROXY_RE}" "${f}" 2>/dev/null || true)"
      if [ -n "${hits}" ]; then
        PROXY_HITS="${PROXY_HITS}${f}:"$'\n'"${hits}"$'\n'
      fi
      ;;
  esac
done < "${TMP_FILES}"
if [ -z "${PROXY_HITS}" ]; then
  pass_check "Check 3: Zero hardcoded local proxies"
else
  fail_check "Check 3: Hardcoded local proxy detected" "${PROXY_HITS}"
fi

# ---------------------------------------------------------------------------
# Check 4: Backdoors, obfuscation, CAPTCHA bypass, and auto-posting in src/
# ---------------------------------------------------------------------------
BACKDOOR_RE='(kill[-_]?switch|license[-_]?lock|hardware[-_]?bind|eval\(|new Function\(|captcha[-_]?bypass|auto[-_]?post)'
BACKDOOR_HITS=""
while IFS= read -r f; do
  case "${f}" in
    src/*)
      hits="$(grep -inE "${BACKDOOR_RE}" "${f}" 2>/dev/null | grep -ivE 'never auto-posts? externally' || true)"
      if [ -n "${hits}" ]; then
        BACKDOOR_HITS="${BACKDOOR_HITS}${f}:"$'\n'"${hits}"$'\n'
      fi
      ;;
  esac
done < "${TMP_FILES}"
if [ -z "${BACKDOOR_HITS}" ]; then
  pass_check "Check 4: Zero backdoors, dynamic eval, CAPTCHA bypass, or auto-post logic in src/"
else
  fail_check "Check 4: Forbidden backdoor or unsafe pattern in src/" "${BACKDOOR_HITS}"
fi

# ---------------------------------------------------------------------------
# Check 5: Framework decoupling (src/core/, src/worker/) & dev-only pglite ban
# ---------------------------------------------------------------------------
DECOUPLE_HITS=""
IMPORT_NEXT_REACT_RE='(from|import)[[:space:]]*['"'"'"](next(/|['"'"'"])|react(-dom)?(/|['"'"'"])|@/(app|components|lib)(/|['"'"'"]))'
IMPORT_REL_ESCAPE_RE='(from|import)[[:space:]]*['"'"'"]\.\./([^'"'"'"]*/)?(app|components|lib)(/|['"'"'"])'
DYNAMIC_IMPORT_BAD_RE='import\([[:space:]]*['"'"'"](next(/|['"'"'"])|react(-dom)?(/|['"'"'"])|@/(app|components|lib)(/|['"'"'"])|\.\./([^'"'"'"]*/)?(app|components|lib)(/|['"'"'"]))'
REQUIRE_BAD_RE='require\([[:space:]]*['"'"'"](next(/|['"'"'"])|react(-dom)?(/|['"'"'"])|@/(app|components|lib)(/|['"'"'"])|\.\./([^'"'"'"]*/)?(app|components|lib)(/|['"'"'"]))'
PGLITE_RE='(@electric-sql/pglite|drizzle-orm/pglite)'

while IFS= read -r f; do
  case "${f}" in
    src/core/*|src/worker/*)
      hits="$(grep -nE "${IMPORT_NEXT_REACT_RE}|${IMPORT_REL_ESCAPE_RE}|${DYNAMIC_IMPORT_BAD_RE}|${REQUIRE_BAD_RE}" "${f}" 2>/dev/null || true)"
      if [ -n "${hits}" ]; then
        DECOUPLE_HITS="${DECOUPLE_HITS}${f}:"$'\n'"${hits}"$'\n'
      fi
      ;;
  esac
  case "${f}" in
    src/*)
      phits="$(grep -nE "${PGLITE_RE}" "${f}" 2>/dev/null || true)"
      if [ -n "${phits}" ]; then
        DECOUPLE_HITS="${DECOUPLE_HITS}${f} (dev-only pglite in src/):"$'\n'"${phits}"$'\n'
      fi
      ;;
  esac
done < "${TMP_FILES}"
if [ -z "${DECOUPLE_HITS}" ]; then
  pass_check "Check 5: src/core/ and src/worker/ are framework-agnostic; zero pglite in src/"
else
  fail_check "Check 5: Framework coupling or dev-only pglite import violation" "${DECOUPLE_HITS}"
fi

# ---------------------------------------------------------------------------
# Check 6: Zero Redis / BullMQ dependencies or source references
# ---------------------------------------------------------------------------
REDIS_HITS=""
for target in package.json docker-compose.yml Dockerfile; do
  if [ -f "${target}" ]; then
    hits="$(grep -inE '\b(redis|ioredis|bullmq)\b' "${target}" 2>/dev/null || true)"
    if [ -n "${hits}" ]; then
      REDIS_HITS="${REDIS_HITS}${target}:"$'\n'"${hits}"$'\n'
    fi
  fi
done
while IFS= read -r f; do
  case "${f}" in
    src/*)
      hits="$(grep -inE '\b(redis|ioredis|bullmq)\b' "${f}" 2>/dev/null || true)"
      if [ -n "${hits}" ]; then
        REDIS_HITS="${REDIS_HITS}${f}:"$'\n'"${hits}"$'\n'
      fi
      ;;
  esac
done < "${TMP_FILES}"
if [ -f "package-lock.json" ]; then
  LOCK_REDIS="$(node -e '
const fs = require("fs");
const lock = JSON.parse(fs.readFileSync("package-lock.json", "utf8"));
const bad = [];
const pkgs = lock.packages || {};
for (const name of Object.keys(pkgs)) {
  if (/(^|\/)(ioredis|bullmq|redis|@upstash\/redis)$/i.test(name)) {
    bad.push(name);
  }
}
if (bad.length > 0) {
  console.log(bad.join("\n"));
}
')"
  if [ -n "${LOCK_REDIS}" ]; then
    REDIS_HITS="${REDIS_HITS}package-lock.json:"$'\n'"${LOCK_REDIS}"$'\n'
  fi
fi
if [ -z "${REDIS_HITS}" ]; then
  pass_check "Check 6: Zero Redis or BullMQ dependencies/references"
else
  fail_check "Check 6: Redis or BullMQ reference detected" "${REDIS_HITS}"
fi

# ---------------------------------------------------------------------------
# Check 7: Zero tracked/unignored artifacts, media, env, or key leaks
# ---------------------------------------------------------------------------
LEAK_HITS=""
while IFS= read -r f; do
  case "${f}" in
    artifacts/*|portfolio-media/*)
      LEAK_HITS="${LEAK_HITS}${f} (should be gitignored)"$'\n'
      ;;
    .env.example)
      ;;
    .env|.env.*|*/.env|*/.env.*)
      LEAK_HITS="${LEAK_HITS}${f} (environment file leak)"$'\n'
      ;;
    *.pem|*.key)
      LEAK_HITS="${LEAK_HITS}${f} (certificate or key file)"$'\n'
      ;;
    docs/orca-runs/*.png|docs/orca-runs/*.jpg|docs/orca-runs/*.jpeg|docs/orca-runs/*.webp|docs/orca-runs/*.mp4|docs/orca-runs/*.webm|docs/orca-runs/*.mov)
      LEAK_HITS="${LEAK_HITS}${f} (binary media under docs/orca-runs)"$'\n'
      ;;
  esac
done < "${TMP_FILES}"
if [ -z "${LEAK_HITS}" ]; then
  pass_check "Check 7: Zero exposed artifacts, portfolio media, .env*, keys, or doc binaries"
else
  fail_check "Check 7: Disallowed tracked or unignored file detected" "${LEAK_HITS}"
fi

# ---------------------------------------------------------------------------
# Check 8: .env.example exists and contains zero real secrets or local proxies
# ---------------------------------------------------------------------------
if [ ! -f ".env.example" ]; then
  fail_check "Check 8: .env.example is missing"
else
  ENV_EX_HITS=""
  s_hits="$(grep -nE "${SECRET_RE}" ".env.example" 2>/dev/null || true)"
  p_hits="$(grep -inE "${PROXY_RE}" ".env.example" 2>/dev/null || true)"
  [ -n "${s_hits}" ] && ENV_EX_HITS="${ENV_EX_HITS}secrets:"$'\n'"${s_hits}"$'\n'
  [ -n "${p_hits}" ] && ENV_EX_HITS="${ENV_EX_HITS}proxies:"$'\n'"${p_hits}"$'\n'
  if [ -z "${ENV_EX_HITS}" ]; then
    pass_check "Check 8: .env.example present and strictly secret/proxy-free"
  else
    fail_check "Check 8: .env.example contains unsafe value" "${ENV_EX_HITS}"
  fi
fi

# ---------------------------------------------------------------------------
# Check 9: BYOK Web Storage ban
# ---------------------------------------------------------------------------
STORAGE_RE='\b(localStorage|sessionStorage|document\.cookie|indexedDB)\b'
STORAGE_HITS=""
while IFS= read -r f; do
  case "${f}" in
    src/*)
      hits="$(grep -nE "${STORAGE_RE}" "${f}" 2>/dev/null || true)"
      if [ -n "${hits}" ]; then
        STORAGE_HITS="${STORAGE_HITS}${f}:"$'\n'"${hits}"$'\n'
      fi
      ;;
  esac
done < "${TMP_FILES}"
if [ -z "${STORAGE_HITS}" ]; then
  pass_check "Check 9: BYOK Web Storage ban clean across all src/ files (memory-only confirmed)"
else
  fail_check "Check 9: Forbidden browser storage API in src/" "${STORAGE_HITS}"
fi

# ---------------------------------------------------------------------------
# Check 10: English-only (zero CJK) & zero marketplace / private NDA vocab
# ---------------------------------------------------------------------------
LANG_HITS="$(node -e '
const fs = require("fs");
const list = fs.readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean);
const cjkRe = /[\u3400-\u9FFF\uF900-\uFAFF]/;
const mktRe = /\b(upwork|fiverr|freelancer\.com|toptal|peopleperhour|guru\.com|upwork-card4-copy|nda[-_ ]protected|nda[-_ ]confidential|proposal[-_ ]pricing)\b/i;
const clientPropRe = /\bclient[-_ ]proposals?\b/i;
const policyLineRe = /(never mix client proposals|freelance\/client-proposal vocabulary)/i;
const hits = [];
for (const f of list) {
  if (f === "scripts/delivery-audit.sh" || f === "package-lock.json") continue;
  if (/\.(png|jpg|jpeg|webp|gif|ico|woff2?|ttf|mp4|webm|mov)$/i.test(f)) continue;
  let txt;
  try {
    txt = fs.readFileSync(f, "utf8");
  } catch {
    continue;
  }
  const lines = txt.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (cjkRe.test(line)) {
      hits.push(`${f}:${i + 1}: non-English CJK character detected`);
    }
    const mm = line.match(mktRe);
    if (mm) {
      hits.push(`${f}:${i + 1}: restricted marketplace/NDA term (${mm[0]})`);
    }
    if (clientPropRe.test(line) && !policyLineRe.test(line)) {
      hits.push(`${f}:${i + 1}: restricted private-proposal term`);
    }
  }
}
if (hits.length > 0) {
  console.log(hits.join("\n"));
}
' "${TMP_FILES}")"
if [ -z "${LANG_HITS}" ]; then
  pass_check "Check 10: English-only and zero marketplace/private-NDA vocabulary"
else
  fail_check "Check 10: Non-English text or restricted vocabulary detected" "${LANG_HITS}"
fi

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------
printf '\nDelivery Audit Summary: %d passed, %d failed\n' "${PASS_COUNT}" "${FAIL_COUNT}"
if [ "${OVERALL_FAIL}" -ne 0 ]; then
  exit 1
fi
exit 0
