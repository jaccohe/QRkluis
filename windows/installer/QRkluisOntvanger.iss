; Installatieprogramma voor QRkluis Ontvanger (Inno Setup 6).
; Installeert per gebruiker in %LOCALAPPDATA%\Programs: er zijn GEEN beheerdersrechten nodig.
; Het installatieprogramma van de virtuele USB-driver (usbip-win2) gaat mee naar {app}\driver;
; het programma start dat pas als je de virtuele COM-poort aanzet (dan vraagt Windows eenmalig om toestemming).
;
; Bouwen: iscc /DAppVersion=1.0.0 /DSourceDir=<publish-map> /DDriverDir=<map met USBip-*.exe> QRkluisOntvanger.iss

#ifndef AppVersion
  #define AppVersion "1.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\QRkluisOntvanger\bin\Release\net48"
#endif

[Setup]
AppId={{6C1E7C52-6C59-4C3E-9A2B-5D7C1B0E9F41}
AppName=QRkluis Ontvanger
AppVersion={#AppVersion}
AppVerName=QRkluis Ontvanger {#AppVersion}
AppPublisher=QRkluis
AppPublisherURL=https://github.com/jaccohe/QRkluis
AppSupportURL=https://github.com/jaccohe/QRkluis/tree/main/windows
DefaultDirName={autopf}\QRkluis Ontvanger
DefaultGroupName=QRkluis Ontvanger
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputBaseFilename=QRkluisOntvanger-Setup-{#AppVersion}
SetupIconFile=..\QRkluisOntvanger\app.ico
UninstallDisplayIcon={app}\QRkluisOntvanger.exe
UninstallDisplayName=QRkluis Ontvanger
WizardStyle=modern
Compression=lzma2
SolidCompression=yes
AppMutex=Local\QRkluisOntvanger
CloseApplications=yes

[Languages]
Name: "nl"; MessagesFile: "compiler:Languages\Dutch.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Excludes: "*.pdb"; Flags: ignoreversion recursesubdirs createallsubdirs
#ifdef DriverDir
Source: "{#DriverDir}\USBip*.exe"; DestDir: "{app}\driver"; Flags: ignoreversion
Source: "{#DriverDir}\LICENSE-usbip-win2.txt"; DestDir: "{app}\driver"; Flags: ignoreversion skipifsourcedoesntexist
#endif

[Icons]
Name: "{autoprograms}\QRkluis Ontvanger"; Filename: "{app}\QRkluisOntvanger.exe"
Name: "{autodesktop}\QRkluis Ontvanger"; Filename: "{app}\QRkluisOntvanger.exe"; Tasks: desktopicon

[Registry]
; Alleen opruimen: "Starten met Windows" zet het programma zelf aan of uit.
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "QRkluis Ontvanger"; Flags: uninsdeletevalue dontcreatekey

[Run]
Filename: "{app}\QRkluisOntvanger.exe"; Description: "{cm:LaunchProgram,QRkluis Ontvanger}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{localappdata}\QRkluis Ontvanger\WebView2"
