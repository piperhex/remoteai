# Optional Windows interoperability check. Only create / inspect this suite's local fixtures.
param(
    [Parameter(Mandatory)][ValidateSet('Create', 'Verify')][string]$Operation
)
$ErrorActionPreference = 'Stop'
$directory = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../../.artifacts/excel-integration'))
New-Item -Path $directory -ItemType Directory -Force | Out-Null
$source = Join-Path $directory 'excel-source.xlsx'
$export = Join-Path $directory 'excel-export.xlsx'

function New-WorkbookFixture($excel) {
    $book = $excel.Workbooks.Add(-4167)
    try {
        $sheet = $book.Worksheets.Item(1)
        $sheet.Name = '明细'
        $summary = $book.Worksheets.Add([Type]::Missing, $sheet)
        $summary.Name = '汇总'
        $sheet.Activate()
        $sheet.Range('A1').Value2 = '项目'
        $sheet.Range('B1').Value2 = '金额'
        $sheet.Range('A2').Value2 = '交通'
        $sheet.Range('A3').Value2 = '餐饮'
        $sheet.Range('A4').Value2 = '住宿'
        $sheet.Range('B2').Value2 = 120.0
        $sheet.Range('B3').Value2 = 80.0
        $sheet.Range('B4').Value2 = 360.0
        $sheet.Range('A1:B1').Font.Bold = $true
        $sheet.Range('A1:B1').Interior.Color = 4616993
        $sheet.Range('A1:B1').Font.Color = 16777215
        $sheet.Range('A:B').ColumnWidth = 17
        $sheet.Range('B2:B4').NumberFormat = '#,##0.00'
        $sheet.Range('B2').AddComment('保留批注') | Out-Null
        $sheet.Range('B2:B4').Validation.Add(1, 1, 1, '1', '5000')
        $condition = $sheet.Range('B2:B4').FormatConditions.Add(1, 5, '100')
        $condition.Interior.Color = 13434828
        $sheet.Range('A1:B4').AutoFilter() | Out-Null
        $excel.ActiveWindow.SplitRow = 1
        $excel.ActiveWindow.FreezePanes = $true
        $chart = $sheet.ChartObjects().Add(225, 42, 345, 202).Chart
        $chart.ChartType = 51
        $chart.SetSourceData($sheet.Range('A1:B4'))
        $chart.HasTitle = $true
        $chart.ChartTitle.Text = '差旅费用'
        $summary.Range('A1').Value2 = '合计'
        $summary.Range('B1').Formula = "=SUM('明细'!B2:B4)"
        $summary.Range('B2').Formula = "='明细'!`$B`$2"
        $sheet.Range('A1').Select() | Out-Null
        $book.SaveAs($source, 51)
        Write-Output "Created $source"
    } finally { $book.Close($false) }
}

function Test-WorkbookFixture($excel) {
    $book = $excel.Workbooks.Open($export, 0, $true)
    try {
        $sheet = $book.Worksheets.Item('明细')
        $summary = $book.Worksheets.Item('汇总')
        $sheet.Activate()
        $excel.CalculateFull()
        $checks = [ordered]@{
            sheets = $book.Worksheets.Count -eq 2
            edited = $sheet.Range('B2').Value2 -eq 140
            numberFormat = $sheet.Range('B2').NumberFormat -eq '#,##0.00'
            header = $sheet.Range('A1').Font.Bold
            chart = $sheet.ChartObjects().Count -eq 1
            comment = $sheet.Range('B2').Comment.Text().Contains('保留批注')
            frozen = $excel.ActiveWindow.FreezePanes -and $excel.ActiveWindow.SplitRow -eq 1
            filter = $sheet.AutoFilterMode
            validation = $sheet.Range('B2').Validation.Type -eq 1
            conditional = $sheet.Range('B2').FormatConditions.Count -eq 1
            crossSheet = $summary.Range('B1').HasFormula -and $summary.Range('B1').Value2 -eq 580
            absolute = $summary.Range('B2').HasFormula -and $summary.Range('B2').Value2 -eq 140
        }
        $checks | ConvertTo-Json
        if ($checks.Values -contains $false) { throw 'Excel interoperability check failed' }
    } finally { $book.Close($false) }
}

$app = New-Object -ComObject Excel.Application
try {
    $app.Visible = $false
    $app.DisplayAlerts = $false
    $app.AutomationSecurity = 3
    $app.EnableEvents = $false
    Write-Output "Excel $($app.Version) build $($app.Build)"
    if ($Operation -eq 'Create') { New-WorkbookFixture $app } else { Test-WorkbookFixture $app }
} finally {
    $app.Quit()
    [Runtime.InteropServices.Marshal]::FinalReleaseComObject($app) | Out-Null
}
