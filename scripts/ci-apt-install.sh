#!/usr/bin/env bash
# CI（Ubuntu）安裝系統套件：scripts/ci-apt-install.sh <套件…>
# GitHub 機器預設的 Azure 鏡像偶爾慢到十幾分鐘下載不完（2026-12-22 兩次），
# 所以下載限時，逾時就改用 Ubuntu 官方來源接著下載（已下載的套件會沿用）。
set -euo pipefail

fetch() {
  sudo timeout "$1" apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=30 update &&
    sudo timeout "$1" apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=30 install -y --download-only "${@:2}"
}

if ! fetch 180 "$@"; then
  echo "::warning::套件下載太慢或失敗，改用 Ubuntu 官方來源重試"
  for f in /etc/apt/apt-mirrors.txt /etc/apt/sources.list /etc/apt/sources.list.d/*; do
    if [ -f "$f" ]; then
      sudo sed -i 's#azure\.archive\.ubuntu\.com#archive.ubuntu.com#g; s#azure\.ports\.ubuntu\.com#ports.ubuntu.com#g' "$f"
    fi
  done
  fetch 900 "$@"
fi
sudo apt-get install -y "$@"
