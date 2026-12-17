#!/usr/bin/env bash
set -euo pipefail

REPO="${1:-SIP-01/open-knowledge-vault}"

if ! command -v gh >/dev/null 2>&1; then
  echo "GitHub CLI (gh) is required. Install it and run: gh auth login" >&2
  exit 1
fi

if [[ "$REPO" != */open-knowledge-vault ]]; then
  echo "Expected an owner-qualified open-knowledge-vault repository name." >&2
  exit 1
fi

git init
git add .
if ! git rev-parse --verify HEAD >/dev/null 2>&1; then
  git commit -m "Initial Open Knowledge Vault release"
fi
gh repo create "$REPO" --public --source=. --remote=origin --push
