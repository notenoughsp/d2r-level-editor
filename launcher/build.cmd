@echo off
rem Builds D2REditor.exe (the editor launcher).
setlocal
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul
cd /d "%~dp0"
rem version info of the exe (Explorer's Details tab; scanners trust files with it more) from ..\VERSION
for /f "usebackq tokens=1-3 delims=." %%a in ("..\VERSION") do (set V1=%%a& set V2=%%b& set V3=%%c)
(echo #define VER_NUM %V1%,%V2%,%V3%,0& echo #define VER_STR "%V1%.%V2%.%V3%")>version.h
rc /nologo /fo launcher.res launcher.rc || exit /b 1
cl /nologo /utf-8 /std:c++20 /O2 /EHsc /MT /W4 /DUNICODE /D_UNICODE launcher.cpp launcher.res /Fe:D2REditor.exe /link /NOLOGO /SUBSYSTEM:WINDOWS user32.lib shell32.lib ole32.lib advapi32.lib gdi32.lib
rem the one-file editor: a stub that unpacks the program appended to it (tools/build_app.py --single)
cl /nologo /utf-8 /std:c++20 /O2 /EHsc /MT /W4 /DUNICODE /D_UNICODE single.cpp launcher.res /Fe:D2REditorStub.exe /link /NOLOGO /SUBSYSTEM:WINDOWS user32.lib shell32.lib ole32.lib gdi32.lib || exit /b 1
