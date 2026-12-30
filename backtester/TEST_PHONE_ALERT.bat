@echo off
title ApexFlow PRO — Send Test Alert to Phone
node "%~dp0live_alerts.mjs" 15m --test-phone
pause
