# Runs a Python script in a Blender of its own, without a window, and prints its log.
# The Store build can only be started through its command alias, which returns at once, so the
# script says it is done by the log it leaves. Usage: blender.ps1 <script.py> <work dir> [args...]
param([Parameter(Mandatory)][string]$Script, [Parameter(Mandatory)][string]$Work, [Parameter(ValueFromRemainingArguments)][string[]]$Rest)
$done = Join-Path $Work "blender.done"; $log = Join-Path $Work "blender.log"
Remove-Item $done, $log -ErrorAction SilentlyContinue
$blender = if (Get-Command blender -ErrorAction SilentlyContinue) { "blender" } else { "$env:LOCALAPPDATA\Microsoft\WindowsApps\blender-launcher.exe" }
$wrap = "import sys,runpy,traceback,contextlib;w=sys.argv[sys.argv.index('--')+2];l=open(w+'/blender.log','w',buffering=1)`nwith contextlib.redirect_stdout(l):`n try: runpy.run_path(sys.argv[sys.argv.index('--')+1],run_name='__main__')`n except BaseException: traceback.print_exc(file=l)`n finally: open(w+'/blender.done','w').close()"
$boot = Join-Path $Work "boot.py"; [IO.File]::WriteAllText($boot, $wrap)
$quoted = @("-b", "--factory-startup", "--python", $boot, "--", $Script, $Work) + $Rest | ForEach-Object { "`"$_`"" }
Start-Process -FilePath $blender -ArgumentList $quoted -WindowStyle Hidden
for ($i = 0; $i -lt 440 -and -not (Test-Path $done); $i++) { Start-Sleep -Milliseconds 250 }
if (Test-Path $log) { Get-Content $log }
if (-not (Test-Path $done)) { Write-Output "Blender did not finish in time"; exit 1 }
