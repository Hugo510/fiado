# Corre video/voz.mjs con la llave de ElevenLabs pedida en un campo oculto.
# La llave vive solo en este proceso: no se muestra, no se guarda y no entra al historial.
#   & .\video\con-llave.ps1 voces
param([Parameter(ValueFromRemainingArguments = $true)] [string[]] $Resto)
if (-not $env:ELEVENLABS_API_KEY) {
  $segura = Read-Host -AsSecureString 'Pega la llave de ElevenLabs (no se muestra) y presiona Enter'
  $env:ELEVENLABS_API_KEY = [System.Net.NetworkCredential]::new('', $segura).Password
}
try {
  node "$PSScriptRoot\voz.mjs" @Resto
  Write-Host "--- terminado (codigo $LASTEXITCODE) ---"
} finally {
  Remove-Item Env:ELEVENLABS_API_KEY -ErrorAction SilentlyContinue
}
