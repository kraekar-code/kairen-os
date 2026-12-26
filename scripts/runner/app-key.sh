#!/bin/bash
# The Kairen GitHub App's private key as actions/create-github-app-token can read it, in every job
# that mints a token (the step's output `pem`). The runner's secret holds "the same value as
# Kairen's", and Kairen reads the key in any form Vercel or a .env file may hold it
# (parsePrivateKey in src/lib/control-plane/github/credentials.ts): a PEM with real or escaped
# newlines, the whole PEM base64-encoded on one line, or a PEM flattened onto one line. The action
# only reads a PEM with real newlines, and fails on the others with "Invalid keyData". So the key
# is read the way Kairen reads it, checked with openssl, and handed on as a canonical PEM, every
# line of it masked. KAIREN_APP_PRIVATE_KEY is the secret, in this step's environment only.
set -euo pipefail
# shellcheck source=scripts/runner/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

key=${KAIREN_APP_PRIVATE_KEY:-}
# No key: the runner uses KAIREN_GITHUB_TOKEN (credentials.sh github has checked there is one).
[ -n "$key" ] || exit 0

refused="KAIREN_GITHUB_APP_PRIVATE_KEY in ${GITHUB_REPOSITORY:-the runner repository}'s Actions secrets is not a private key Kairen's runner can read: paste the whole .pem file GitHub generated for the Kairen GitHub App, from -----BEGIN to -----END, as Kairen's own key."

# Surrounding whitespace and quotes, carriage returns, escaped newlines.
key=$(printf '%s' "$key" | tr -d '\r')
key=$(printf '%s' "$key" | sed -e 's/^[[:space:]]*"//' -e 's/"[[:space:]]*$//')
key=${key//\\n/$'\n'}
# The whole PEM base64-encoded.
if [[ "$key" != *-----BEGIN* ]]; then
  key=$(printf '%s' "$key" | tr -d ' \t\n' | openssl base64 -d -A 2>/dev/null) || fail "$refused"
fi
# The PEM's header, base64 body and footer, whatever whitespace separates them: a PEM flattened
# onto one line (newlines turned into spaces) reads the same as the file.
flat=$(printf '%s' "$key" | tr '\n\t' '  ')
[[ "$flat" =~ (-----BEGIN [A-Z ]+-----)(.*)(-----END [A-Z ]+-----) ]] || fail "$refused"
header=${BASH_REMATCH[1]}
footer=${BASH_REMATCH[3]}
body=$(printf '%s' "${BASH_REMATCH[2]}" | tr -d ' ')
pem=$(printf '%s\n%s\n%s\n' "$header" "$(printf '%s' "$body" | fold -w 64)" "$footer" |
  openssl pkey 2>/dev/null) || fail "$refused"
[ -n "$pem" ] || fail "$refused"

# GitHub masks the secret as stored, not this form of it: every line but the header and footer.
while IFS= read -r line; do
  [[ -z "$line" || "$line" == -----* ]] || printf '::add-mask::%s\n' "$line"
done <<< "$pem"
delimiter="KAIREN_KEY_$(od -An -tx1 -N12 /dev/urandom | tr -d ' \n')"
printf 'pem<<%s\n%s\n%s\n' "$delimiter" "$pem" "$delimiter" >> "${GITHUB_OUTPUT:?GITHUB_OUTPUT is not set: run this from the runner workflow}"
printf 'App key: a private key the token action can read.\n'
