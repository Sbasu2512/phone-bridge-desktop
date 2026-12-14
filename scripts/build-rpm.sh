#!/usr/bin/env bash
# Builds the Fedora RPM into dist/. Run it on Fedora, or inside a fedora container.
# Usage: scripts/build-rpm.sh [version]      (the version defaults to the one in package.json)
set -euo pipefail
cd "$(dirname "$0")/.."

for tool in rpmbuild ruby yarn; do
  command -v "$tool" >/dev/null || {
    echo "Missing '$tool'. On Fedora: sudo dnf install rpm-build ruby ruby-devel gcc make libxcrypt-compat nodejs npm && sudo npm i -g yarn"
    exit 1
  }
done
command -v fpm >/dev/null || gem install --no-document --user-install fpm
export PATH="$(ruby -e 'puts Gem.user_dir')/bin:$PATH"
export USE_SYSTEM_FPM=true

yarn install --frozen-lockfile
if [ -n "${1:-}" ]; then
  yarn dist -c.extraMetadata.version="$1"
else
  yarn dist
fi
ls -l dist/*.rpm
