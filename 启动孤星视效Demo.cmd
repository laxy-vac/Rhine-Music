@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
if errorlevel 1 exit /b 1
set "RHINE_DEMO_NODE=%~dp0.tools\source-preview-electron\electron.exe"
if not exist "%RHINE_DEMO_NODE%" goto missing
if not exist "%~dp0node_modules\vite\bin\vite.js" goto missing
set "ELECTRON_RUN_AS_NODE=1"
echo 孤星主题视效 Demo：请在浏览器打开 http://127.0.0.1:5175/lone-trail-demo.html
echo 关闭此窗口或按 Ctrl+C 停止。仅使用示例数据，不启动曲库或音频服务。
"%RHINE_DEMO_NODE%" "%~dp0node_modules\vite\bin\vite.js" --host 127.0.0.1 --port 5175 --strictPort
exit /b %ERRORLEVEL%
:missing
echo 缺少已准备的本地运行时或项目依赖；本入口不会下载或安装组件。
pause
exit /b 1
