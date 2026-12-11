@echo off
rem Unit tests, then the live E2E against a running server (start it with run.cmd first).
cd /d %~dp0..
call npm test
node test\live.e2e.mjs %1
