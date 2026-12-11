@echo off
cd /d %~dp0..
findstr /c:"test/*.test.mjs" package.json
call npm test
