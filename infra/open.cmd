@echo off
rem Usage: infra\open.cmd <merchant_peer_id> [funding_ckb]
cd /d %~dp0..
set MERCHANT_PEER_ID=%1
set AMT=%2
if "%AMT%"=="" set AMT=2000
node infra\open-channel.mjs open %AMT%
