<#
  .\start-profiles.ps1 -Tag farm            # start every profile tagged "farm"
  .\start-profiles.ps1 -Name "Shop" -Url https://example.com
  .\start-profiles.ps1 -Tag farm -Stop      # stop them again

  Needs $env:FREENUT_TOKEN (Integrations -> Local API).
#>
param(
  [string]$Tag,
  [string]$Name,
  [string]$Url,
  [int]$DelaySec = 3,
  [switch]$Stop
)

$Api = if ($env:FREENUT_API) { $env:FREENUT_API } else { "http://127.0.0.1:10108" }
$Headers = @{ Authorization = "Bearer $env:FREENUT_TOKEN" }

$all = (Invoke-RestMethod -Uri "$Api/v1/profiles" -Headers $Headers).profiles
$targets = $all | Where-Object {
  (-not $Tag -or ($_.tags -contains $Tag)) -and
  (-not $Name -or $_.name -like "*$Name*")
}
if (-not $targets) { Write-Host "No matching profiles."; exit 1 }

foreach ($p in $targets) {
  if ($Stop) {
    Invoke-RestMethod -Method Post -Uri "$Api/v1/profiles/$($p.id)/kill" -Headers $Headers | Out-Null
    Write-Host "stopped  $($p.name)"
    continue
  }
  $body = @{ headless = $false }
  if ($Url) { $body.url = $Url }
  try {
    Invoke-RestMethod -Method Post -Uri "$Api/v1/profiles/$($p.id)/run" -Headers $Headers `
      -ContentType "application/json" -Body ($body | ConvertTo-Json) | Out-Null
    Write-Host "started  $($p.name)"
  } catch {
    Write-Host "failed   $($p.name): $($_.Exception.Message)" -ForegroundColor Red
  }
  Start-Sleep -Seconds $DelaySec
}
