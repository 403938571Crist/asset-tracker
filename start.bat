@echo off
echo 正在安装依赖（首次运行需要几分钟）...
call npm install
echo.
echo 启动资产管理系统...
node server.js
pause
