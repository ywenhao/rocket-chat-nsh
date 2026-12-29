#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077

signing_key=${RELEASE_SIGNING_SUBKEY:-}
unset RELEASE_SIGNING_SUBKEY
if [[ $# != 2 || ( $1 != sign && $1 != verify ) ]]; then
  echo "Usage: bash scripts/release-signature.sh sign|verify <release-directory>" >&2
  exit 2
fi

primary=CB647498E7BA619790F3C71E8C3A78FCAD06BEBE
subkey=8DA5B935A5C3D5A834177C4328E90E7A57EE0513
project=$(cd "$(dirname "$0")/.." && pwd)
checksums=$(cd "$2" && pwd)/SHA256SUMS.txt
[[ -s $checksums ]] || { echo "Missing or empty checksum list" >&2; exit 1; }

GNUPGHOME=$(mktemp -d)
export GNUPGHOME
cleanup() {
  gpgconf --homedir "$GNUPGHOME" --kill gpg-agent || true
  rm -rf -- "$GNUPGHOME"
}
trap cleanup EXIT

if [[ $1 == sign ]]; then
  : "${signing_key:?Missing RELEASE_SIGNING_SUBKEY}"
  printf '%s\n' "$signing_key" | gpg --batch --no-tty --quiet --import
  unset signing_key

  # The primary key must be a stub. Only the release subkey may sign in CI.
  keys=$(gpg --batch --with-colons --list-secret-keys | awk -F: '
    $1 == "sec" || $1 == "ssb" { type = $1; marker = $15 }
    $1 == "fpr" { print type, marker, $10 }
  ')
  if [[ $keys != "sec # $primary"$'\n'"ssb + $subkey" ]]; then
    echo "Expected only the project signing subkey and an offline primary key" >&2
    exit 1
  fi

  gpg --batch --no-tty --pinentry-mode error --local-user "${subkey}!" \
    --armor --detach-sign --output "$checksums.asc" "$checksums"
fi

# Use only the public key in this checkout, independently of the signing keyring.
gpg --batch --dearmor < "$project/packaging/release-key.asc" > "$GNUPGHOME/public.gpg"
gpgv --keyring "$GNUPGHOME/public.gpg" --status-fd=1 "$checksums.asc" "$checksums" |
  awk -v primary="$primary" -v subkey="$subkey" '
    $2 == "VALIDSIG" { count++; valid = ($3 == subkey && $12 == primary) }
    END { exit !(count == 1 && valid) }
  '
