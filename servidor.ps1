# Servidor local simples para testar o site (não precisa de Node nem Python).
# Uso:  powershell -ExecutionPolicy Bypass -File .\servidor.ps1   (ou pwsh .\servidor.ps1)
# Depois abra http://localhost:8765
param([int]$Porta = 8765)

$raiz = Split-Path -Parent $MyInvocation.MyCommand.Path
$tipos = @{
  '.html' = 'text/html; charset=utf-8'; '.css' = 'text/css; charset=utf-8'
  '.js' = 'application/javascript; charset=utf-8'; '.json' = 'application/json'
  '.svg' = 'image/svg+xml'; '.png' = 'image/png'; '.ico' = 'image/x-icon'
}

$listener = [System.Net.HttpListener]::new()
$listener.Prefixes.Add("http://localhost:$Porta/")
try { $listener.Start() } catch {
  Write-Host "Não foi possível usar a porta $Porta (provavelmente já está em uso). Tente: .\servidor.ps1 -Porta 9000"
  exit 1
}
Write-Host "Buscador de atas rodando em http://localhost:$Porta  (Ctrl+C para parar)"

try {
  while ($listener.IsListening) {
    $ctx = $listener.GetContext()
    try {
      $caminho = [Uri]::UnescapeDataString($ctx.Request.Url.AbsolutePath.TrimStart('/'))
      if ([string]::IsNullOrEmpty($caminho)) { $caminho = 'index.html' }
      $arquivo = [System.IO.Path]::GetFullPath((Join-Path $raiz $caminho))

      if ($arquivo.StartsWith($raiz) -and (Test-Path $arquivo -PathType Leaf)) {
        [byte[]]$bytes = [System.IO.File]::ReadAllBytes($arquivo)
        $ext = [System.IO.Path]::GetExtension($arquivo).ToLower()
        $ctx.Response.ContentType = $(if ($tipos[$ext]) { $tipos[$ext] } else { 'application/octet-stream' })
        $ctx.Response.ContentLength64 = $bytes.Length
        if ($ctx.Request.HttpMethod -ne 'HEAD') {
          $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
        }
      } else {
        $ctx.Response.StatusCode = 404
      }
    } catch {
      Write-Host "Erro ao responder $($ctx.Request.Url): $($_.Exception.Message)"
    } finally {
      try { $ctx.Response.Close() } catch { }
    }
  }
} finally {
  $listener.Stop()
}
