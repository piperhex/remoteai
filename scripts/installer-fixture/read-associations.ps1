param([Parameter(Mandatory)][string]$Msi)
$ErrorActionPreference = 'Stop'
# Open the MSI read-only. This test never runs the installer.
$installer = New-Object -ComObject WindowsInstaller.Installer
$database = $installer.OpenDatabase($Msi, 0)
$view = $database.OpenView('SELECT `Root`, `Key`, `Name`, `Value` FROM `Registry`')
$view.Execute()
$values = @{}
while ($record = $view.Fetch()) {
    $values["$($record.IntegerData(1))\$($record.StringData(2))\$($record.StringData(3))"] = $record.StringData(4)
}
$view.Close()
$values | ConvertTo-Json -Compress
