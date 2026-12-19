param(
  [string]$ExePath = (Join-Path $env:LOCALAPPDATA 'Programs\Marky\Marky.exe'),
  [switch]$CleanupLegacyMarkora = $false,
  [string]$LegacyMarkoraExe = '',
  [switch]$OpenDefaultApps = $false
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $ExePath -PathType Leaf)) {
  throw "Marky executable not found: $ExePath"
}
$ExePath = (Resolve-Path -LiteralPath $ExePath).Path

$InstallDir = Split-Path -Parent $ExePath
$AppName = 'Marky'
$ProgId = 'Marky.Document'
$AppUserModelId = 'Marky.Editor'
$Extensions = @('.md', '.markdown', '.mdown', '.mkd', '.mkdn')
$IconValue = "`"$ExePath`",0"
$OpenCmd = "`"$ExePath`" `"%1`""

function Ensure-RegKey {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) {
    New-Item -Path $Path -Force | Out-Null
  }
}

Write-Host '1. Registering per-user ProgID (HKCU\Software\Classes\Marky.Document)...'
$progKey = "HKCU:\Software\Classes\$ProgId"
Ensure-RegKey $progKey
Set-ItemProperty -LiteralPath $progKey -Name '(Default)' -Value 'Marky Markdown Document'
Set-ItemProperty -LiteralPath $progKey -Name 'AppUserModelID' -Value $AppUserModelId

$progIconKey = "$progKey\DefaultIcon"
Ensure-RegKey $progIconKey
Set-ItemProperty -LiteralPath $progIconKey -Name '(Default)' -Value $IconValue

$progShellKey = "$progKey\shell"
Ensure-RegKey $progShellKey
Set-ItemProperty -LiteralPath $progShellKey -Name '(Default)' -Value 'open'

$progOpenCmdKey = "$progKey\shell\open\command"
Ensure-RegKey $progOpenCmdKey
Set-ItemProperty -LiteralPath $progOpenCmdKey -Name '(Default)' -Value $OpenCmd

Write-Host '2. Registering Applications\Marky.exe (Open With & SupportedTypes)...'
$appKey = 'HKCU:\Software\Classes\Applications\Marky.exe'
Ensure-RegKey $appKey
Set-ItemProperty -LiteralPath $appKey -Name 'FriendlyAppName' -Value $AppName

Ensure-RegKey "$appKey\DefaultIcon"
Set-ItemProperty -LiteralPath "$appKey\DefaultIcon" -Name '(Default)' -Value $IconValue

Ensure-RegKey "$appKey\shell\open\command"
Set-ItemProperty -LiteralPath "$appKey\shell\open\command" -Name '(Default)' -Value $OpenCmd

$suppKey = "$appKey\SupportedTypes"
Ensure-RegKey $suppKey
foreach ($ext in $Extensions) {
  Set-ItemProperty -LiteralPath $suppKey -Name $ext -Value ''
}

Write-Host '3. Registering Capabilities & RegisteredApplications for Windows Default Apps...'
$capKey = 'HKCU:\Software\Marky\Capabilities'
Ensure-RegKey $capKey
Set-ItemProperty -LiteralPath $capKey -Name 'ApplicationName' -Value $AppName
Set-ItemProperty -LiteralPath $capKey -Name 'ApplicationDescription' -Value 'Marky - Typora-style local Markdown editor'
Set-ItemProperty -LiteralPath $capKey -Name 'ApplicationIcon' -Value $IconValue

$faKey = "$capKey\FileAssociations"
Ensure-RegKey $faKey
foreach ($ext in $Extensions) {
  Set-ItemProperty -LiteralPath $faKey -Name $ext -Value $ProgId
}

Ensure-RegKey 'HKCU:\Software\RegisteredApplications'
Set-ItemProperty -LiteralPath 'HKCU:\Software\RegisteredApplications' -Name $AppName -Value 'Software\Marky\Capabilities'

Write-Host '4. Registering extension OpenWithProgids (preserving existing defaults & never touching UserChoice)...'
foreach ($ext in $Extensions) {
  $extKey = "HKCU:\Software\Classes\$ext"
  Ensure-RegKey $extKey
  $owpKey = "$extKey\OpenWithProgids"
  Ensure-RegKey $owpKey
  # Create zero-length REG_NONE value per Microsoft OpenWithProgids specification
  $regKeyObj = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Software\Classes\$ext\OpenWithProgids")
  try {
    $regKeyObj.SetValue($ProgId, [byte[]]@(), [Microsoft.Win32.RegistryValueKind]::None)
  } finally {
    $regKeyObj.Close()
  }
}

Write-Host '5. Creating Desktop and Start Menu shortcuts with AppUserModelID...'
if (-not ('ShortcutHelper' -as [type])) {
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class ShortcutHelper {
  [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
  private class ShellLink {}

  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214F9-0000-0000-C000-000000000046")]
  private interface IShellLinkW {
    void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszFile, int cchMaxPath, IntPtr pfd, uint fFlags);
    void GetIDList(out IntPtr ppidl);
    void SetIDList(IntPtr pidl);
    void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszName, int cchMaxName);
    void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);
    void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszDir, int cchMaxPath);
    void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);
    void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszArgs, int cchMaxPath);
    void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);
    void GetHotkey(out short pwHotkey);
    void SetHotkey(short wHotkey);
    void GetShowCmd(out int piShowCmd);
    void SetShowCmd(int iShowCmd);
    void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszIconPath, int cchIconPath, out int piIcon);
    void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);
    void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, uint dwReserved);
    void Resolve(IntPtr hwnd, uint fFlags);
    void SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);
  }

  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("0000010b-0000-0000-C000-000000000046")]
  private interface IPersistFile {
    void GetClassID(out Guid pClassID);
    void IsDirty();
    void Load([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, uint dwMode);
    void Save([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, bool fRemember);
    void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string pszFileName);
    void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string ppszFileName);
  }

  [StructLayout(LayoutKind.Sequential, Pack = 4)]
  private struct PropertyKey {
    public Guid fmtid;
    public uint pid;
  }

  // Exact 24-byte x64 / 16-byte x86 native PROPVARIANT layout so PropVariantClear never overflows the stack
  [StructLayout(LayoutKind.Explicit)]
  private struct PropVariant {
    [FieldOffset(0)] public ushort vt;
    [FieldOffset(8)] public IntPtr ptr;
    [FieldOffset(16)] public IntPtr ptr2;
  }

  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
  private interface IPropertyStore {
    void GetCount(out uint cProps);
    void GetAt(uint iProp, out PropertyKey pkey);
    void GetValue(ref PropertyKey key, out PropVariant pv);
    void SetValue(ref PropertyKey key, ref PropVariant pv);
    void Commit();
  }

  [DllImport("ole32.dll")]
  private static extern int PropVariantClear(ref PropVariant pvar);

  [DllImport("shell32.dll")]
  public static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);

  public static void CreateShortcut(string lnkPath, string targetExe, string workDir, string desc, string iconPath, string aumid) {
    IShellLinkW link = (IShellLinkW)new ShellLink();
    try {
      link.SetPath(targetExe);
      link.SetWorkingDirectory(workDir);
      link.SetDescription(desc);
      link.SetIconLocation(iconPath, 0);

      IPropertyStore store = (IPropertyStore)link;
      PropertyKey key = new PropertyKey { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 };
      PropVariant pv = new PropVariant { vt = 31, ptr = Marshal.StringToCoTaskMemUni(aumid), ptr2 = IntPtr.Zero };
      try {
        store.SetValue(ref key, ref pv);
        store.Commit();
      } finally {
        PropVariantClear(ref pv);
      }

      IPersistFile file = (IPersistFile)link;
      file.Save(lnkPath, true);
    } finally {
      if (Marshal.IsComObject(link)) Marshal.FinalReleaseComObject(link);
    }
  }
}
"@
}

$desktopLnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Marky.lnk'
$startMenuLnk = Join-Path ([Environment]::GetFolderPath('Programs')) 'Marky.lnk'

[ShortcutHelper]::CreateShortcut($desktopLnk, $ExePath, $InstallDir, 'Marky Markdown Editor', $ExePath, $AppUserModelId)
[ShortcutHelper]::CreateShortcut($startMenuLnk, $ExePath, $InstallDir, 'Marky Markdown Editor', $ExePath, $AppUserModelId)

if ($CleanupLegacyMarkora -and $LegacyMarkoraExe) {
  Write-Host '6. Cleaning up verified legacy Markora shortcuts and HKCU registry entries...'
  $expectedOldExe = $LegacyMarkoraExe
  $wsh = New-Object -ComObject WScript.Shell
  foreach ($oldLnk in @(
    (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Markora.lnk'),
    (Join-Path ([Environment]::GetFolderPath('Programs')) 'Markora.lnk')
  )) {
    if (Test-Path -LiteralPath $oldLnk) {
      $target = $wsh.CreateShortcut($oldLnk).TargetPath
      if ($target -ieq $expectedOldExe) {
        Remove-Item -LiteralPath $oldLnk -Force
      }
    }
  }

  $oldProgCmd = [string](Get-ItemProperty -LiteralPath 'HKCU:\Software\Classes\Markora.Document\shell\open\command' -ErrorAction SilentlyContinue).'(default)'
  if ($oldProgCmd.IndexOf($expectedOldExe, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
    Remove-Item -LiteralPath 'HKCU:\Software\Classes\Markora.Document' -Recurse -Force -ErrorAction SilentlyContinue
  }
  $oldAppCmd = [string](Get-ItemProperty -LiteralPath 'HKCU:\Software\Classes\Applications\Markora.exe\shell\open\command' -ErrorAction SilentlyContinue).'(default)'
  if ($oldAppCmd.IndexOf($expectedOldExe, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
    Remove-Item -LiteralPath 'HKCU:\Software\Classes\Applications\Markora.exe' -Recurse -Force -ErrorAction SilentlyContinue
  }
  $oldCapIcon = [string](Get-ItemProperty -LiteralPath 'HKCU:\Software\Markora\Capabilities' -Name 'ApplicationIcon' -ErrorAction SilentlyContinue).ApplicationIcon
  if ($oldCapIcon.IndexOf($expectedOldExe, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
    Remove-Item -LiteralPath 'HKCU:\Software\Markora\Capabilities' -Recurse -Force -ErrorAction SilentlyContinue
  }

  $regApps = 'HKCU:\Software\RegisteredApplications'
  if (Test-Path -LiteralPath $regApps) {
    $regVal = (Get-ItemProperty -LiteralPath $regApps -Name 'Markora' -ErrorAction SilentlyContinue).Markora
    if ($regVal -eq 'Software\Markora\Capabilities') {
      Remove-ItemProperty -LiteralPath $regApps -Name 'Markora' -ErrorAction SilentlyContinue
    }
  }

  foreach ($ext in $Extensions) {
    $owp = "HKCU:\Software\Classes\$ext\OpenWithProgids"
    if (Test-Path -LiteralPath $owp) {
      Remove-ItemProperty -LiteralPath $owp -Name 'Markora.Document' -ErrorAction SilentlyContinue
    }
  }
}

Write-Host '7. Refreshing Windows Shell file association cache...'
[ShortcutHelper]::SHChangeNotify(0x08000000, 0x0000, [IntPtr]::Zero, [IntPtr]::Zero)

if ($OpenDefaultApps) {
  Start-Process 'ms-settings:defaultapps?registeredAppUser=Marky'
}

Write-Host 'Marky Windows file associations & shortcuts registered successfully!'
