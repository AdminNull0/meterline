@echo off
rem Local launcher (hackathon-factory machine): loads the AI gateway token from the vault without printing it.
cd /d %~dp0
for /f "usebackq delims=" %%t in (`python ..\..\..\scripts\vault_secret.py get null_gateway_token`) do set GATEWAY_TOKEN=%%t
if "%GATEWAY_TOKEN%"=="" (echo GATEWAY_TOKEN missing & exit /b 1)
for /f "usebackq delims=" %%t in (`python ..\..\..\scripts\vault_secret.py get meterline_edge_secret`) do set EDGE_SECRET=%%t
node --disable-warning=ExperimentalWarning server\index.mjs
