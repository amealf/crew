Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

Function FindNode()
  Dim candidates, item, pathEnv, parts, p, candidate
  pathEnv = shell.ExpandEnvironmentStrings("%PATH%")
  parts = Split(pathEnv, ";")
  For Each p In parts
    p = Trim(p)
    If p <> "" Then
      If Right(p, 1) <> "\" Then p = p & "\"
      candidate = p & "node.exe"
      If fso.FileExists(candidate) Then
        FindNode = candidate
        Exit Function
      End If
    End If
  Next
  candidates = Array( _
    shell.ExpandEnvironmentStrings("%ProgramFiles%\nodejs\node.exe"), _
    shell.ExpandEnvironmentStrings("%ProgramFiles(x86)%\nodejs\node.exe"), _
    shell.ExpandEnvironmentStrings("%LOCALAPPDATA%\Programs\nodejs\node.exe") _
  )
  For Each item In candidates
    If fso.FileExists(item) Then
      FindNode = item
      Exit Function
    End If
  Next
  FindNode = ""
End Function

Dim scriptDir, nodeExe, launchScript, cmd
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
launchScript = fso.BuildPath(scriptDir, "launch-ui.mjs")
nodeExe = FindNode()

If nodeExe = "" Then
  MsgBox "Crew needs Node.js 20 or later. Install Node.js from https://nodejs.org/ and reopen Crew.", vbExclamation, "Crew"
  WScript.Quit 1
End If

cmd = """" & nodeExe & """ """ & launchScript & """"
shell.Run cmd, 0, False
