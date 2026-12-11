#!/usr/bin/env bash
# One-time (idempotent) server preparation: Docker, and the web ports opened in the OS firewall.
set -euo pipefail
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER" || true
fi
# Oracle's Ubuntu images block everything but SSH in iptables: allow HTTP/HTTPS (for Caddy's certificate and the API)
for port in 80 443; do
  if ! sudo iptables -C INPUT -p tcp --dport "$port" -j ACCEPT 2>/dev/null; then
    sudo iptables -I INPUT 5 -p tcp --dport "$port" -j ACCEPT
  fi
done
if command -v netfilter-persistent >/dev/null 2>&1; then sudo netfilter-persistent save || true; fi
