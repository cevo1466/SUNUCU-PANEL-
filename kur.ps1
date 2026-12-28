# Studio Panel'i Windows 10/11 bilgisayardan kurar.
#
#   irm https://raw.githubusercontent.com/cevo1466/SUNUCU-PANEL-/main/kur.ps1 | iex
#
# Sunucuya Windows'un kendi OpenSSH istemcisiyle baglanir, gecici kurulum
# servisini baslatir, tuneli acar ve sihirbazi varsayilan tarayicida gosterir.
# SSH parolanizi yalniz ssh sorar; bu betik gormez, saklamaz.
#
# Dosya bilerek saf ASCII: Windows PowerShell 5.1 kodlamayi yanlis tahmin edebilir.
# Turkce harfler \u kacisiyla yazilir ve T islevi cozer.

function Install-StudioPanel {
  param([string]$Target = '', [string]$User = '', [string]$Port = '', [string]$Key = '', [string]$RemotePort = '8484')

  $ErrorActionPreference = 'Stop'
  function T([string]$Text) { [regex]::Unescape($Text) }
  function Stop-Setup([string]$Text) { Write-Host ''; Write-Host ((T 'HATA: ') + $Text) -ForegroundColor Red }
  function Read-Value([string]$Question, [string]$Default) {
    $suffix = ''
    if ($Default) { $suffix = " [$Default]" }
    $answer = Read-Host ($Question + $suffix)
    if ($answer) { return $answer.Trim() }
    return $Default
  }
  # Baska program kullaniyorsa siradaki bos port secilir.
  function Get-FreePort([int]$Candidate) {
    while ($true) {
      $listener = New-Object System.Net.Sockets.TcpListener ([System.Net.IPAddress]::Loopback), $Candidate
      try { $listener.Start(); $listener.Stop(); return $Candidate } catch { $Candidate += 2 }
    }
  }

  $bootstrap = 'https://raw.githubusercontent.com/cevo1466/SUNUCU-PANEL-/main/bootstrap.sh'
  if ($env:STUDIO_PANEL_BOOTSTRAP_URL) { $bootstrap = $env:STUDIO_PANEL_BOOTSTRAP_URL }
  if (-not (Get-Command ssh -CommandType Application -ErrorAction SilentlyContinue)) {
    Stop-Setup (T 'OpenSSH istemcisi yok. Ayarlar > Sistem > \u0130ste\u011fe ba\u011fl\u0131 \u00f6zellikler b\u00f6l\u00fcm\u00fcnden "OpenSSH \u0130stemcisi" ekleyin.')
    return
  }

  if (-not $Target) {
    Write-Host (T 'Studio Panel kurulumu') -ForegroundColor Cyan
    Write-Host (T 'Panelin kurulaca\u011f\u0131 sunucunun SSH bilgilerini girin. Parola gerekirse ssh ayr\u0131ca sorar.')
    Write-Host ''
    $Target = Read-Value (T 'Sunucu IP adresi') ''
    if (-not $User -and $Target -notlike '*@*') { $User = Read-Value (T 'SSH kullan\u0131c\u0131s\u0131') 'root' }
    if (-not $Port) { $Port = Read-Value 'SSH portu' '22' }
  }
  if ($Target -like '*@*') { $User, $Target = $Target -split '@', 2 }
  if (-not $User) { $User = 'root' }
  if (-not $Port) { $Port = '22' }
  if ($Target -notmatch '^[A-Za-z0-9][A-Za-z0-9.:-]*$') { Stop-Setup (T 'Sunucu adresi ge\u00e7ersiz.'); return }
  if ($User -notmatch '^[A-Za-z_][A-Za-z0-9_.-]*$') { Stop-Setup (T 'SSH kullan\u0131c\u0131 ad\u0131 ge\u00e7ersiz.'); return }
  if ($Port -notmatch '^[0-9]{1,5}$' -or $RemotePort -notmatch '^[0-9]{4,5}$') { Stop-Setup (T 'Port ge\u00e7ersiz.'); return }
  if ($bootstrap -notmatch '^https?://[A-Za-z0-9./_:-]+$') { Stop-Setup (T 'Kurulum adresi ge\u00e7ersiz.'); return }
  if ($Key -and -not (Test-Path -LiteralPath $Key -PathType Leaf)) { Stop-Setup ((T 'Anahtar dosyas\u0131 yok: ') + $Key); return }

  $web = Get-FreePort 8484
  $panel = Get-FreePort 8485
  # Komutta cift tirnak yok: Windows PowerShell 5.1 onlari yerel programa iletirken bozar.
  $fetch = "if command -v curl >/dev/null; then curl -fsSL $bootstrap -o `$f; else wget -qO `$f $bootstrap; fi"
  $command = "exec sh -c 'f=`$(mktemp) && $fetch && bash `$f --attach --port $RemotePort; s=`$?; rm -f `$f; exit `$s'"
  $arguments = @('-p', $Port, '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4', '-o', 'ConnectTimeout=20', '-o', 'ExitOnForwardFailure=yes',
    '-L', "127.0.0.1:${web}:127.0.0.1:$RemotePort", '-L', "127.0.0.1:${panel}:127.0.0.1:80")
  if ($Key) { $arguments += @('-i', $Key) }
  # root disindaki kullanicida sudo parola sorabilir; bunun icin terminal gerekir.
  if ($User -eq 'root') { $arguments += '-T' } else { $arguments += '-tt' }
  $arguments += @("$User@$Target", $command)

  $previous = [Console]::OutputEncoding
  try {
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
    Write-Host ((T 'Ba\u011flan\u0131l\u0131yor: ') + "$User@$Target")
    while ($true) {
      $state = @{ Ready = $false; Closed = $false }
      & ssh @arguments | ForEach-Object {
        $line = "$_".TrimEnd("`r")
        if ($line -match '^STUDIO-PANEL-READY port=([0-9]+) code=([A-Z0-9-]+)$') {
          $state.Ready = $true
          $code = $Matches[2]
          Write-Host ''
          if ($Matches[1] -ne $RemotePort) {
            Write-Host ((T 'Kurulum servisi sunucuda ba\u015fka bir portta a\u00e7\u0131k: ') + $Matches[1])
            Write-Host ((T 'Bu pencereyi Ctrl+C ile kapat\u0131p yaz\u0131n: ') + "Install-StudioPanel -Target $User@$Target -Port $Port -RemotePort $($Matches[1])")
          } else {
            try { Start-Process "http://127.0.0.1:$web/#k=$code&p=$panel"; Write-Host (T 'Sihirbaz taray\u0131c\u0131n\u0131zda a\u00e7\u0131ld\u0131. A\u00e7\u0131lmad\u0131ysa:') }
            catch { Write-Host (T 'Taray\u0131c\u0131 kendili\u011finden a\u00e7\u0131lamad\u0131. Elle a\u00e7\u0131n:') }
            Write-Host "  Adres: http://127.0.0.1:$web"
            Write-Host "  Kod:   $code"
            Write-Host ''
            Write-Host (T 'Kurulum bitene kadar bu pencereyi a\u00e7\u0131k tutun.')
          }
        } elseif ($line -eq 'STUDIO-PANEL-CLOSED') {
          $state.Closed = $true
          Write-Host (T 'Kurulum servisi kapand\u0131.')
        } else {
          Write-Host $line
        }
      }
      if ($state.Closed) { return }
      if (-not $state.Ready) { Stop-Setup (T 'Kurulum servisi ba\u015flat\u0131lamad\u0131. Yukar\u0131daki iletiye bak\u0131n.'); return }
      if ($LASTEXITCODE -ne 255) { return }
      Write-Host ''
      Write-Host (T 'Ba\u011flant\u0131 koptu. Ba\u015flam\u0131\u015f kurulum sunucuda s\u00fcr\u00fcyor.')
      if ((Read-Value (T 'Yeniden ba\u011flan\u0131ls\u0131n m\u0131? (e/h)') 'e') -notmatch '^[eEyY]') { return }
    }
  } finally {
    [Console]::OutputEncoding = $previous
  }
}

Install-StudioPanel @args
