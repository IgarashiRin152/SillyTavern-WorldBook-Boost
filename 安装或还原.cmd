@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
echo 世界书加速器 / WorldBook Boost
echo 1. 安装普通版（只复制扩展，供本机酒馆所有用户使用）
echo 2. 安装增强版（1.13.x 至 1.19.x，备份并修改 public\scripts\world-info.js）
echo 3. 还原增强版修改（保留普通版）
echo 4. 退出
choice /c 1234 /n /m "请选择 1-4："
if errorlevel 4 exit /b
if errorlevel 3 (set "mode=restore") else if errorlevel 2 (set "mode=enhance") else (set "mode=install")
set "root="
set /p "root=请粘贴酒馆根目录（包含 Start.bat）并回车："
if not defined root exit /b
set "root=%root:"=%"
node "%~dp0setup.mjs" %mode% "%root%\."
pause
