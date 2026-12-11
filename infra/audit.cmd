@echo off
cd /d %~dp0..
findstr /c:"* 10}%%" web\app.js
findstr /c:"block-size: 1.2em; line-height" web\app.css
echo === quick_audit
python C:\Users\VAI\.gemini\config\skills\enterprise-web-api-security\scripts\quick_audit.py . --strict
echo === ui_audit
python C:\Users\VAI\.gemini\config\skills\enterprise-ui-design-systems\scripts\ui_audit.py . --strict
echo === brand_svg_audit
python C:\Users\VAI\.gemini\config\skills\enterprise-brand-identity-svg\scripts\brand_svg_audit.py . --strict
