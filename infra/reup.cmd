@echo off
cd /d %~dp0..
python c:\Users\VAI\Github\hackathon-factory\.logs\close8228.py
python infra\nodes.py up
ping -n 30 127.0.0.1 >nul
docker ps --filter name=meterline --format "{{.Names}} {{.Status}} {{.Ports}}"
node infra\open-channel.mjs status
cd /d c:\Users\VAI\Github\hackathon-factory
node scripts\shared_browser.mjs open https://signup.cloud.oracle.com/
node scripts\shared_browser.mjs open https://huggingface.co/join
