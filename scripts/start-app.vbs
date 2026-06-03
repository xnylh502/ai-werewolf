' AI 狼人杀 · 静默启动器
'
' 这个脚本被双击时:
'   1. 切到项目根目录
'   2. 静默(不弹 cmd 窗口)执行 `npm run app`
'      → concurrently 并行起 backend(Express)、frontend(Vite)、electron(GUI)
'      → 关闭 Electron 窗口时,concurrently 的 -k 会自动杀掉另两个进程
'
' 桌面快捷方式指向这个 .vbs。

Option Explicit

Dim sh, fso, scriptPath, projectDir
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

' 脚本所在目录的父目录就是项目根
scriptPath = WScript.ScriptFullName
projectDir = fso.GetParentFolderName(fso.GetParentFolderName(scriptPath))

sh.CurrentDirectory = projectDir

' 第二个参数 0 = 隐藏窗口;第三个参数 False = 不等待返回
sh.Run "cmd /c npm run app", 0, False

Set sh = Nothing
Set fso = Nothing
