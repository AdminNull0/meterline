@echo off
cd /d %~dp0..
git rm -r --cached --quiet infra/__pycache__ 2>nul
cd /d %~dp0..\..\..\..
python scripts\git_push_null.py submissions\fiber-nervos\app meterline "UI: robust odometer, centered workspace; ignore pycache"
cd submissions\fiber-nervos\app
git ls-files | find /c /v ""
