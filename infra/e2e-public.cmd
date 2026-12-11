@echo off
cd /d %~dp0..
findstr /c:"EDGE_SECRET" server\index.mjs run.cmd | find /c "EDGE"
node test\live.e2e.mjs https://meterline.admin-null0.workers.dev
