#!/bin/bash
#
rem Gradle Wrapper startup script for Windows
rem
rem Requires:
rem   - JAVA_HOME -> a JDK installation
rem   - (optional) GRADLE_OPTS / JAVA_OPTS
rem
setlocal
set DIRNAME=%~dp0
if "%DIRNAME%" == "" set DIRNAME=.
set APP_BASE_NAME=%~n0
set APP_HOME=%DIRNAME%

if not exist "%APP_HOME%gradle\wrapper\gradle-wrapper.jar" (
    echo gradle-wrapper.jar not found. Verify the gradle wrapper is committed.
    exit /b 2
)

endlocal
"%JAVA_EXE%" -jar "%APP_HOME%gradle\wrapper\gradle-wrapper.jar" %*
