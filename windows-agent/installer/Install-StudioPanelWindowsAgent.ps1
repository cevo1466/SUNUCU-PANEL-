<#
.SYNOPSIS
  Studio Panel Windows Hosting Ajanı Kurucusu (v3.3.0).
  Rutin kullanım için PowerShell kopyalatmaz; çift tıklandığında görsel eşleştirme penceresi açar.
  Kalıcı Windows yönetici parolasını panelde saklamaz; tek kullanımlık eşleştirme kodu ile mTLS kurar.
  Mevcut IIS sitelerine, SQL verilerine ve güvenlik duvarı portlarına (RDP/SMB/WinRM/1433) dokunmaz.
#>
[CmdletBinding()]
param(
  [string]$PanelUrl = "",
  [string]$PairingCode = "",
  [string]$InstallDir = "$env:ProgramFiles\StudioPanel\WindowsAgent",
  [int]$ListenPort = 9445,
  [switch]$Unattended
)

$ErrorActionPreference = 'Stop'

# Yönetici yetkisi kontrolü
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw "Kurulum için yerel Windows Yönetici (Administrator) onayı gereklidir."
}

# Görsel pencere (etkileşimli kullanımda)
if (-not $Unattended -and ([string]::IsNullOrWhiteSpace($PanelUrl) -or [string]::IsNullOrWhiteSpace($PairingCode))) {
  Add-Type -AssemblyName System.Windows.Forms
  $form = New-Object System.Windows.Forms.Form
  $form.Text = "Studio Panel - Windows Hosting Kurucusu"
  $form.Width = 520; $form.Height = 290; $form.StartPosition = "CenterScreen"
  $form.FormBorderStyle = "FixedDialog"; $form.MaximizeBox = $false

  $lblUrl = New-Object System.Windows.Forms.Label
  $lblUrl.Text = "Studio Panel Adresi (https://panel.alanadiniz.com):"; $lblUrl.Left = 20; $lblUrl.Top = 20; $lblUrl.Width = 460
  $txtUrl = New-Object System.Windows.Forms.TextBox
  $txtUrl.Text = $PanelUrl; $txtUrl.Left = 20; $txtUrl.Top = 45; $txtUrl.Width = 460

  $lblCode = New-Object System.Windows.Forms.Label
  $lblCode.Text = "Tek Kullanımlık Eşleştirme Kodu:"; $lblCode.Left = 20; $lblCode.Top = 85; $lblCode.Width = 460
  $txtCode = New-Object System.Windows.Forms.TextBox
  $txtCode.Text = $PairingCode; $txtCode.Left = 20; $txtCode.Top = 110; $txtCode.Width = 460

  $lblInfo = New-Object System.Windows.Forms.Label
  $lblInfo.Text = "Bu kurulum yalnızca dar yetkili StudioPanelWindowsAgent servisini kurar.`nMevcut IIS siteleriniz, SQL verileriniz ve RDP/1433 portlarınız değiştirilmez."
  $lblInfo.Left = 20; $lblInfo.Top = 148; $lblInfo.Width = 460; $lblInfo.Height = 40

  $btnOk = New-Object System.Windows.Forms.Button
  $btnOk.Text = "Eşleştir ve Kur"; $btnOk.Left = 270; $btnOk.Top = 200; $btnOk.Width = 110; $btnOk.DialogResult = [System.Windows.Forms.DialogResult]::OK
  $btnCancel = New-Object System.Windows.Forms.Button
  $btnCancel.Text = "Vazgeç"; $btnCancel.Left = 390; $btnCancel.Top = 200; $btnCancel.Width = 90; $btnCancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel

  $form.Controls.AddRange(@($lblUrl, $txtUrl, $lblCode, $txtCode, $lblInfo, $btnOk, $btnCancel))
  $form.AcceptButton = $btnOk; $form.CancelButton = $btnCancel
  if ($form.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 0 }
  $PanelUrl = $txtUrl.Text.Trim().TrimEnd('/')
  $PairingCode = $txtCode.Text.Trim()
}

if ([string]::IsNullOrWhiteSpace($PanelUrl) -or [string]::IsNullOrWhiteSpace($PairingCode)) {
  throw "Panel adresi ve tek kullanımlık eşleştirme kodu zorunludur."
}

$serviceName = "StudioPanelWindowsAgent"
$dataDir = "$env:ProgramData\StudioPanel"
$certDir = Join-Path $dataDir "certs"
New-Item -ItemType Directory -Path $InstallDir, $dataDir, $certDir -Force | Out-Null

# Zaten kurulu ajan varsa tekrar servis oluşturma (idempotent)
$existing = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
if ($existing -and $existing.Status -eq 'Running') {
  Stop-Service -Name $serviceName -Force
}

# Tek kullanımlık eşleştirme kodu ile mTLS sertifikası ve taşıyıcı belirteç değişimi
$pairUri = "$($PanelUrl.TrimEnd('/'))/api/windows/pair/complete"
$body = @{ pairing_code = $PairingCode; machine_name = $env:COMPUTERNAME; listen_port = $ListenPort } | ConvertTo-Json
$resp = Invoke-RestMethod -Uri $pairUri -Method Post -ContentType "application/json" -Body $body

$caPath = Join-Path $certDir "ca.crt"
$agentCertPath = Join-Path $certDir "agent.crt"
$agentKeyPath = Join-Path $certDir "agent.key"
$tokenPath = Join-Path $certDir "agent.token"

Set-Content -Path $caPath -Value $resp.ca_cert_pem -Encoding ascii
Set-Content -Path $agentCertPath -Value $resp.agent_cert_pem -Encoding ascii
Set-Content -Path $agentKeyPath -Value $resp.agent_key_pem -Encoding ascii
Set-Content -Path $tokenPath -Value $resp.token -Encoding ascii

# Sertifika klasörünü yalnızca SYSTEM ve Administrators erişimine kilitle
& icacls.exe $certDir /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" /grant:r "BUILTIN\Administrators:(OI)(CI)F" | Out-Null

$exePath = Join-Path $InstallDir "StudioPanel.WindowsAgent.exe"
if (-not $existing) {
  sc.exe create $serviceName binPath= "`"$exePath`"" start= auto DisplayName= "Studio Panel Windows Hosting Agent" | Out-Null
  sc.exe description $serviceName "Studio Panel icin dar yetkili IIS ve istege bagli MSSQL yonetim ajani." | Out-Null
}

# Yalnızca panel ajan portu için yerel kural (RDP/SMB/WinRM/1433 ASLA otomatik açılmaz)
if (-not (Get-NetFirewallRule -DisplayName "Studio Panel Windows Agent ($ListenPort)" -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -DisplayName "Studio Panel Windows Agent ($ListenPort)" -Direction Inbound -Protocol TCP -LocalPort $ListenPort -Action Allow -Profile Any | Out-Null
}

Write-Output "StudioPanelWindowsAgent kurulumu ve eşleştirmesi tamamlandı."
