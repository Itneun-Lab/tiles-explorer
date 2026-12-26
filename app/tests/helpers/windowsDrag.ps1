param([ValidateSet('Arrange','Item','Drag','Close','AppArrange','AppDrag','AppMove')][string]$Action,[int]$AppPid,[string]$Folder,[string]$File,[long]$Handle,[long]$SourceHandle,[long]$TargetHandle,[int]$FromX,[int]$FromY,[int]$ToX,[int]$ToY,[ValidateSet('None','Ctrl','Shift')][string]$Modifier='None',[switch]$Cancel,[ValidateRange(720,1600)][int]$AppWidth=850)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @"
using System;using System.Runtime.InteropServices;
public class QaWin {
 [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
 [DllImport("user32.dll")] public static extern bool SwitchDesktop(IntPtr h);
 [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr h);
 [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h,uint flags);
 [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
 [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint current,uint other,bool attach);
 [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h,int x,int y,int w,int z,bool repaint);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int n);
 [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")] public static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr extra);
 [DllImport("user32.dll")] public static extern void keybd_event(byte key,byte scan,uint flags,UIntPtr extra);
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
 [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h,ref Point p);
 [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h,out Rect r);
 [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
 public struct Point{public int X,Y;} public struct Rect{public int Left,Top,Right,Bottom;}
}
"@
$null=[QaWin]::SetThreadDpiAwarenessContext([IntPtr](-4))
function Assert-Desktop {
 $desktop=[QaWin]::OpenInputDesktop(0,$false,256)
 if($desktop -eq [IntPtr]::Zero){throw 'Desktop locked or inaccessible; no input sent'}
 try{if(![QaWin]::SwitchDesktop($desktop)){throw 'Desktop locked; no input sent'}}finally{$null=[QaWin]::CloseDesktop($desktop)}
}
function Assert-App {
 $process=Get-Process -Id $AppPid -ErrorAction Stop
 if($process.ProcessName -ne 'tiles-explorer'){throw 'Test PID is not Tiles Explorer'}
 $appWindow=$process.MainWindowHandle
 [uint32]$ownerId=0
 if(!$appWindow -or ![QaWin]::IsWindow($appWindow)){throw 'Test app has no valid window'}
 $null=[QaWin]::GetWindowThreadProcessId($appWindow,[ref]$ownerId)
 if($ownerId -ne $AppPid){throw 'Test window PID mismatch'}
 return $appWindow
}
function Root-At([int]$x,[int]$y){$point=New-Object QaWin+Point;$point.X=$x;$point.Y=$y;return [QaWin]::GetAncestor([QaWin]::WindowFromPoint($point),2)}
function Assert-Point([int]$x,[int]$y,[long]$expected){
 if(!$expected -or (Root-At $x $y).ToInt64() -ne $expected){throw "Input blocked: point ($x,$y) is outside the expected test window $expected"}
}
function Activate([long]$window){
 if($window -notin $script:ownedRoots){throw 'Cannot activate an unregistered test window'}
 $null=[QaWin]::SetForegroundWindow([IntPtr]$window)
 for($i=0;$i -lt 20;$i++){
  if([QaWin]::GetAncestor([QaWin]::GetForegroundWindow(),2).ToInt64() -eq $window){return}
  Start-Sleep -Milliseconds 50
 }
 # Windows denies foreground changes from background helpers. Temporarily
 # share input only with an already foreground OWNED test window's queue.
 $foreground=[QaWin]::GetAncestor([QaWin]::GetForegroundWindow(),2)
 if($foreground.ToInt64() -in $script:ownedRoots){
  [uint32]$ownerId=0;$thread=[QaWin]::GetWindowThreadProcessId($foreground,[ref]$ownerId);$current=[QaWin]::GetCurrentThreadId()
  $attached=[QaWin]::AttachThreadInput($current,$thread,$true)
  try{if($attached){$null=[QaWin]::SetForegroundWindow([IntPtr]$window)}}finally{if($attached){$null=[QaWin]::AttachThreadInput($current,$thread,$false)}}
 }
 for($i=0;$i -lt 20;$i++){
  if([QaWin]::GetAncestor([QaWin]::GetForegroundWindow(),2).ToInt64() -eq $window){return}
  Start-Sleep -Milliseconds 50
 }
 $actual=[QaWin]::GetForegroundWindow();$actualRoot=[QaWin]::GetAncestor($actual,2);[uint32]$actualOwner=0;$null=[QaWin]::GetWindowThreadProcessId($actualRoot,[ref]$actualOwner)
 throw "Input blocked: test source is not foreground (expected=$window, root=$([QaWin]::GetAncestor([IntPtr]$window,2)), actual=$actualRoot, owner=$actualOwner)"
}
$shell=New-Object -ComObject Shell.Application
function Own-Explorer {
 if(!$Handle -or !$Folder){throw 'Explicit test Explorer handle and fixture folder are required'}
 $resolved=(Resolve-Path -LiteralPath $Folder).Path
 foreach($window in @($shell.Windows())){try{if($window.HWND -eq $Handle -and $window.Document.Folder.Self.Path -eq $resolved){return $window}}catch{}}
 throw 'Test Explorer window/folder mismatch'
}
if($Action -eq 'Arrange'){
 Assert-Desktop
 $app=Assert-App
 $resolved=(Resolve-Path -LiteralPath $Folder).Path
 Start-Process -FilePath explorer.exe -ArgumentList ('/n,"'+$resolved+'"') -WindowStyle Normal
 $explorer=$null
 for($i=0;$i -lt 60 -and !$explorer;$i++){
  foreach($window in @($shell.Windows())){try{if($window.Document.Folder.Self.Path -eq $resolved){$explorer=$window;break}}catch{}}
  if(!$explorer){Start-Sleep -Milliseconds 100}
 }
 if(!$explorer){throw 'Own Explorer window not found'}
 $script:ownedRoots=@($app.ToInt64(),[long]$explorer.HWND)
 try{
 $null=[QaWin]::ShowWindow($app,9)
 if(![QaWin]::MoveWindow($app,10,20,$AppWidth,850,$true)){throw 'Could not arrange test app'}
 $null=[QaWin]::ShowWindow([IntPtr]$explorer.HWND,9)
 $explorerX=10+$AppWidth;$explorerWidth=[Math]::Min(850,[QaWin]::GetSystemMetrics(0)-$explorerX-10)
 if($explorerWidth -lt 450){throw 'Desktop is too narrow for this test layout'}
 if(![QaWin]::MoveWindow([IntPtr]$explorer.HWND,$explorerX,20,$explorerWidth,850,$true)){throw 'Could not arrange test Explorer'}
 Activate ([long]$explorer.HWND)
 $point=New-Object QaWin+Point
 if(![QaWin]::ClientToScreen($app,[ref]$point)){throw 'Cannot determine test app client origin'}
 $ep=New-Object QaWin+Point;$er=New-Object QaWin+Rect
 if(![QaWin]::ClientToScreen([IntPtr]$explorer.HWND,[ref]$ep) -or ![QaWin]::GetClientRect([IntPtr]$explorer.HWND,[ref]$er)){throw 'Cannot determine test Explorer geometry'}
 @{appHandle=$app.ToInt64();explorerHandle=[long]$explorer.HWND;clientX=$point.X;clientY=$point.Y;dropX=$ep.X+[int](($er.Right-$er.Left)/2);dropY=$ep.Y+$er.Bottom-100}|ConvertTo-Json -Compress
 }catch{$explorer.Quit();throw}
}elseif($Action -eq 'Item'){
 Assert-Desktop
 $window=Own-Explorer
 $script:ownedRoots=@((Assert-App).ToInt64(),$Handle)
 Activate $Handle
 $names=$File.Split('|')
 for($i=0;$i -lt $names.Length;$i++){$item=$window.Document.Folder.ParseName($names[$i]);if(!$item){throw 'Fixture item missing'};$window.Document.SelectItem($item,$(if($i -eq 0){29}else{1}))}
 $root=[System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$Handle)
 $elements=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
 $found=$null
 foreach($element in $elements){if($element.Current.ControlType -eq [System.Windows.Automation.ControlType]::ListItem -and ($element.Current.Name -eq $names[0] -or $element.Current.Name -eq [IO.Path]::GetFileNameWithoutExtension($names[0]))){$found=$element;break}}
 if(!$found){throw 'Test Explorer item not found'}
 $rect=$found.Current.BoundingRectangle;$x=[int]($rect.X+[Math]::Min(45,$rect.Width/2));$y=[int]($rect.Y+$rect.Height/2)
 Assert-Point $x $y $Handle
 @{x=$x;y=$y}|ConvertTo-Json -Compress
}elseif($Action -eq 'Drag'){
 Assert-Desktop
 $app=Assert-App
 $null=Own-Explorer
 $allowed=@($app.ToInt64(),$Handle)
 $script:ownedRoots=$allowed
 if($SourceHandle -notin $allowed -or $TargetHandle -notin $allowed){throw 'Source/target are not owned test windows'}
 # Validate both endpoints before moving the cursor or sending any input.
 Assert-Point $FromX $FromY $SourceHandle
 Assert-Point $ToX $ToY $TargetHandle
 Activate $SourceHandle
 Assert-Point $FromX $FromY $SourceHandle
 $key=if($Modifier -eq 'Ctrl'){17}elseif($Modifier -eq 'Shift'){16}else{0}
 $pressed=$false
 $modifierHeld=$false
 try{
  if($key){[QaWin]::keybd_event([byte]$key,0,0,[UIntPtr]::Zero);$modifierHeld=$true}
  if(![QaWin]::SetCursorPos($FromX,$FromY)){throw 'Cannot position cursor in test source'}
  Assert-Point $FromX $FromY $SourceHandle
  [QaWin]::mouse_event(2,0,0,0,[UIntPtr]::Zero);$pressed=$true
  for($i=1;$i -le 35;$i++){
   $x=[int]($FromX+($ToX-$FromX)*$i/35);$y=[int]($FromY+($ToY-$FromY)*$i/35)
   if((Root-At $x $y).ToInt64() -notin $allowed){throw 'Drag path obstructed by a non-test window'}
   if([QaWin]::GetAncestor([QaWin]::GetForegroundWindow(),2).ToInt64() -notin $allowed){throw 'A non-test window became foreground'}
   $null=[QaWin]::SetCursorPos($x,$y);Start-Sleep -Milliseconds 20
  }
  Assert-Point $ToX $ToY $TargetHandle
  if($Cancel){
   # Ctrl+Escape is a Windows shortcut, not a plain drag cancellation.
   if($modifierHeld){[QaWin]::keybd_event([byte]$key,0,2,[UIntPtr]::Zero);$modifierHeld=$false}
   # Hold Escape like a real key press and let the drag loop see it before the button goes up: a
   # down+up with no gap, followed at once by the release, could reach the loop as a plain drop
   # (with Ctrl already up, a move).
   [QaWin]::keybd_event(27,0,0,[UIntPtr]::Zero);Start-Sleep -Milliseconds 100;[QaWin]::keybd_event(27,0,2,[UIntPtr]::Zero);Start-Sleep -Milliseconds 300
  }
 }catch{
  if($pressed){
   if($modifierHeld){[QaWin]::keybd_event([byte]$key,0,2,[UIntPtr]::Zero);$modifierHeld=$false}
   # Cancel only after reacquiring our own source; never send Escape to another app.
   Activate $SourceHandle
   if((Root-At $FromX $FromY).ToInt64() -eq $SourceHandle){$null=[QaWin]::SetCursorPos($FromX,$FromY);[QaWin]::keybd_event(27,0,0,[UIntPtr]::Zero);[QaWin]::keybd_event(27,0,2,[UIntPtr]::Zero)}
  }
  throw
 }finally{
  if($pressed){[QaWin]::mouse_event(4,0,0,0,[UIntPtr]::Zero);Start-Sleep -Milliseconds 300}
  if($modifierHeld){[QaWin]::keybd_event([byte]$key,0,2,[UIntPtr]::Zero)}
 }
 'Dragged with verified test window ownership'
}elseif($Action -eq 'AppArrange'){
 # App-only variants (no Explorer window): real mouse input inside the test app itself.
 Assert-Desktop
 $app=Assert-App
 $script:ownedRoots=@($app.ToInt64())
 $null=[QaWin]::ShowWindow($app,9)
 if(![QaWin]::MoveWindow($app,10,20,$AppWidth,850,$true)){throw 'Could not arrange test app'}
 Activate ($app.ToInt64())
 $point=New-Object QaWin+Point
 if(![QaWin]::ClientToScreen($app,[ref]$point)){throw 'Cannot determine test app client origin'}
 @{appHandle=$app.ToInt64();clientX=$point.X;clientY=$point.Y}|ConvertTo-Json -Compress
}elseif($Action -eq 'AppDrag'){
 Assert-Desktop
 $app=(Assert-App).ToInt64()
 $script:ownedRoots=@($app)
 Assert-Point $FromX $FromY $app
 Assert-Point $ToX $ToY $app
 Activate $app
 Assert-Point $FromX $FromY $app
 $pressed=$false
 try{
  if(![QaWin]::SetCursorPos($FromX,$FromY)){throw 'Cannot position cursor in test app'}
  Start-Sleep -Milliseconds 80
  [QaWin]::mouse_event(2,0,0,0,[UIntPtr]::Zero);$pressed=$true
  for($i=1;$i -le 25;$i++){
   $x=[int]($FromX+($ToX-$FromX)*$i/25);$y=[int]($FromY+($ToY-$FromY)*$i/25)
   if((Root-At $x $y).ToInt64() -ne $app){throw 'Drag path obstructed by a non-test window'}
   if([QaWin]::GetAncestor([QaWin]::GetForegroundWindow(),2).ToInt64() -ne $app){throw 'A non-test window became foreground'}
   $null=[QaWin]::SetCursorPos($x,$y);Start-Sleep -Milliseconds 20
  }
 }finally{
  if($pressed){[QaWin]::mouse_event(4,0,0,0,[UIntPtr]::Zero);Start-Sleep -Milliseconds 200}
 }
 'Dragged inside the verified test app'
}elseif($Action -eq 'AppMove'){
 # Hover only (no button): glide the real cursor from From to To inside the test app.
 Assert-Desktop
 $app=(Assert-App).ToInt64()
 $script:ownedRoots=@($app)
 Assert-Point $FromX $FromY $app
 Assert-Point $ToX $ToY $app
 Activate $app
 if(![QaWin]::SetCursorPos($FromX,$FromY)){throw 'Cannot position cursor in test app'}
 Start-Sleep -Milliseconds 60
 for($i=1;$i -le 15;$i++){
  $x=[int]($FromX+($ToX-$FromX)*$i/15);$y=[int]($FromY+($ToY-$FromY)*$i/15)
  if((Root-At $x $y).ToInt64() -ne $app){throw 'Move path obstructed by a non-test window'}
  $null=[QaWin]::SetCursorPos($x,$y);Start-Sleep -Milliseconds 20
 }
 'Moved inside the verified test app'
}elseif($Action -eq 'Close'){
 $window=Own-Explorer
 $window.Quit()
}
