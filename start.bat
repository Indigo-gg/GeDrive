@echo off
echo ========================================
echo   GeDrive Backup - Google Drive 备份管理
echo ========================================
echo.

cd /d "%~dp0"

:: 检查 node_modules
if not exist "node_modules" (
    echo [INFO] 首次运行，正在安装依赖...
    call npm install
    if errorlevel 1 (
        echo [ERROR] 依赖安装失败！
        pause
        exit /b 1
    )
    echo [INFO] 依赖安装完成
    echo.
)

:: 启动应用
echo [INFO] 正在启动应用...
call npm start

pause
