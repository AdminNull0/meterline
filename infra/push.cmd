@echo off
rem Push the Meterline repo as AdminNull0 (factory workspace only). Usage: infra\push.cmd "message"
cd /d %~dp0..\..\..\..
if exist submissions\fiber-nervos\app\infra\rekey.py del submissions\fiber-nervos\app\infra\rekey.py
if exist submissions\fiber-nervos\app\infra\fix_rpc.py del submissions\fiber-nervos\app\infra\fix_rpc.py
python .logs\gh_create_repo.py meterline "Pay per AI answer over Fiber Network (CKB): HTTP 402 seller kit + pay-as-you-go app"
python scripts\git_push_null.py submissions\fiber-nervos\app meterline %1
cd submissions\fiber-nervos\app
git ls-files
