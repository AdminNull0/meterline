@echo off
cd /d %~dp0..
if not exist ..\.tools mkdir ..\.tools
if not exist ..\.tools\cloudflared.exe curl -sSL -o ..\.tools\cloudflared.exe https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe
if "%1"=="deploy" goto deploy
python infra\publish.py tunnel
:deploy
python infra\publish.py deploy
