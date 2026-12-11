@echo off
rem Usage: infra\logs.cmd <merchant|payer> [lines]
set N=%2
if "%N%"=="" set N=40
docker logs --tail %N% meterline-%1 2>&1
