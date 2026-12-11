@echo off
cd /d %~dp0..
findstr /c:"MERCHANT_P2P = " infra\open-channel.mjs
node infra\open-channel.mjs status
