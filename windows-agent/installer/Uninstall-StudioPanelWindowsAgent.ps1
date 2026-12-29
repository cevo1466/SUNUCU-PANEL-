<#
.SYNOPSIS
  Studio Panel Windows Hosting Ajanını güvenli biçimde kaldırır.
  Mevcut IIS sitelerini, Application Pool'ları, müşteri dosyalarını ve SQL Server verilerini SİLMEZ.
#>
[CmdletBinding()]
param(
  [string]$InstallDir = "$env:ProgramFiles\StudioPanel\WindowsAgent",
  [int]$ListenPort = 9445
)

$ErrorActionPreference = 'Stop'
$serviceName = "StudioPanelWindowsAgent"

$svc = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
if ($svc) {
  if ($svc.Status -ne 'Stopped') { Stop-Service -Name $serviceName -Force }
  sc.exe delete $serviceName | Out-Null
}

Get-NetFirewallRule -DisplayName "Studio Panel Windows Agent ($ListenPort)" -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue

$certDir = "$env:ProgramData\StudioPanel\certs"
if (Test-Path $certDir) { Remove-Item -Path $certDir -Recurse -Force }
if (Test-Path $InstallDir) { Remove-Item -Path $InstallDir -Recurse -Force }

Write-Output "StudioPanelWindowsAgent kaldırıldı. Mevcut IIS siteleri, dosyalar ve SQL veritabanları korundu."
