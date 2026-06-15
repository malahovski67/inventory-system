@echo off
chcp 65001 >nul
cd /d "%~dp0"
title מערכת ניהול מלאי
echo ============================================================
echo    מערכת ניהול מלאי פועלת
echo    כתובת:  http://localhost:3000
echo.
echo    חשוב: השאר חלון זה פתוח כל עוד אתה משתמש במערכת.
echo    לסגירת המערכת: סגור חלון זה.
echo ============================================================
echo.

rem פתיחת הדפדפן אחרי 2 שניות (זמן לשרת לעלות)
start "" /min cmd /c "timeout /t 2 >nul & start http://localhost:3000"

rem הפעלת השרת (נתיב מלא ל-Node, עם נפילה ל-PATH אם צריך)
if exist "C:\Program Files\nodejs\node.exe" (
  "C:\Program Files\nodejs\node.exe" server.js
) else (
  node server.js
)

echo.
echo השרת נעצר.
pause
