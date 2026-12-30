$ErrorActionPreference = "Stop"

$workbookPath = Join-Path $PSScriptRoot "..\docs\docsR\JUEVES 20 SEM 34 (1).xls"
$outputPath = Join-Path $PSScriptRoot "..\data\workers.json"
$tabanoName = "T" + [char]0x00e1 + "bano"
$farmSources = @(
  [pscustomobject]@{ Company = "TABANO"; Farm = $tabanoName },
  [pscustomobject]@{ Company = "VENECIA"; Farm = "Venecia" }
)
$excel = $null
$workbook = $null
$sheet = $null

try {
  if (-not (Test-Path -LiteralPath $workbookPath -PathType Leaf)) {
    throw "No se encontró el archivo Excel: $workbookPath"
  }

  $excel = New-Object -ComObject Excel.Application
  $excel.Visible = $false
  $workbook = $excel.Workbooks.Open((Resolve-Path -LiteralPath $workbookPath).Path, 0, $true)
  $sheet = $workbook.Worksheets.Item("Lista_Trabaja")
  $values = $sheet.UsedRange.Value2
  $rowCount = $sheet.UsedRange.Rows.Count
  $rosters = [ordered]@{}

  foreach ($farmSource in $farmSources) {
    $workers = New-Object System.Collections.Generic.List[object]
    $codes = New-Object 'System.Collections.Generic.HashSet[string]'

    for ($row = 2; $row -le $rowCount; $row++) {
      $company = ([string]$values[$row, 3]).Trim()
      $status = ([string]$values[$row, 4]).Trim()
      if ($company -ine $farmSource.Company -or $status -ine "Activo") {
        continue
      }

      $rawCode = $values[$row, 1]
      if ($null -eq $rawCode) {
        throw "Hay un trabajador activo de $($farmSource.Farm) sin código en la fila $row."
      }
      if ($rawCode -is [ValueType]) {
        $code = [Convert]::ToString($rawCode, [Globalization.CultureInfo]::InvariantCulture)
        if ($rawCode -is [double] -and $rawCode % 1 -eq 0) {
          $code = ([long]$rawCode).ToString([Globalization.CultureInfo]::InvariantCulture)
        }
      } else {
        $code = ([string]$rawCode).Trim()
      }
      $name = ([string]$values[$row, 2]).Trim()
      if (-not $code -or -not $name) {
        throw "Hay un trabajador activo de $($farmSource.Farm) con código o nombre vacío en la fila $row."
      }
      if (-not $codes.Add($code)) {
        throw "El código $code está duplicado en el padrón activo de $($farmSource.Farm)."
      }
      $workers.Add([pscustomobject]@{ code = $code; name = $name })
    }

    if ($workers.Count -eq 0) {
      throw "No se encontraron trabajadores activos de $($farmSource.Farm) en la hoja Lista_Trabaja."
    }
    $rosters[$farmSource.Farm] = $workers.ToArray()
  }

  $outputDirectory = Split-Path -Parent $outputPath
  New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null
  $json = ConvertTo-Json -InputObject $rosters -Depth 5
  $encoding = [System.Text.UTF8Encoding]::new($false)
  [System.IO.File]::WriteAllText($outputPath, $json, $encoding)
  $summary = $farmSources | ForEach-Object { "$($_.Farm): $($rosters[$_.Farm].Count)" }
  Write-Output "Importados trabajadores activos: $($summary -join ', '). Archivo: $outputPath"
} finally {
  if ($workbook) {
    $workbook.Close($false)
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($workbook)
  }
  if ($sheet) {
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($sheet)
  }
  if ($excel) {
    $excel.Quit()
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($excel)
  }
  [GC]::Collect()
  [GC]::WaitForPendingFinalizers()
}
