@echo off
setlocal

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "WORKER_DIR=%ROOT%\worker"
set "D1_STATE=%WORKER_DIR%\.wrangler\state\v3\d1"

echo ============================================
echo   TSALONGS - Local Dev Launcher
echo ============================================
echo.

if not exist "%WORKER_DIR%\.dev.vars" (
  echo [ERROR] Missing worker\.dev.vars
  echo Copy worker\.dev.vars.example to worker\.dev.vars and set DEEPSEEK_API_KEY.
  pause
  exit /b 1
)

if exist "%ROOT%\.env.local" (
  echo [NOTICE] .env.local detected in repo root.
  echo If VITE_API_BASE_URL is set inside .env.local, frontend will target that URL instead of local :8787.
  echo.
)

if /I "%~1"=="--check" (
  echo [CHECK] ROOT=%ROOT%
  echo [CHECK] WORKER_DIR=%WORKER_DIR%
  echo [CHECK] DEV_VARS=OK
  if exist "%D1_STATE%" (
    echo [CHECK] D1_STATE=READY
  ) else (
    echo [CHECK] D1_STATE=NEEDS_INIT
  )
  exit /b 0
)

if not exist "%D1_STATE%" (
  echo [INIT] Initializing local D1 schema and 210 seed recipes...
  pushd "%WORKER_DIR%"
  call npx wrangler d1 execute tsalongs-db --local --file=./migrations/0001_init.sql
  if errorlevel 1 (
    popd
    echo [ERROR] Failed to apply 0001_init.sql
    pause
    exit /b 1
  )
  call npx wrangler d1 execute tsalongs-db --local --file=./migrations/0002_seed_recipes.sql
  if errorlevel 1 (
    popd
    echo [ERROR] Failed to apply 0002_seed_recipes.sql
    pause
    exit /b 1
  )
  popd
  echo [INIT] Local D1 ready.
  echo.
)

echo [1/2] Starting local Worker on http://127.0.0.1:8787 ...
start "TSALONGS Worker :8787" /D "%WORKER_DIR%" cmd /k npx wrangler dev

echo [2/2] Starting local Vite frontend on http://127.0.0.1:5190 ...
start "TSALONGS Frontend :5190" /D "%ROOT%" cmd /k npm run dev

echo Opening http://127.0.0.1:5190 in 3 seconds...
timeout /t 3 /nobreak >nul
start "" "http://127.0.0.1:5190"

echo Started. Close the two spawned terminal windows to stop services.
endlocal
