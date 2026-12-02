param([Parameter(Mandatory = $true)][string]$Workbook)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::OpenRead($Workbook)

function Read-XmlPart([string]$Name) {
    $entry = $archive.GetEntry($Name)
    if ($null -eq $entry) { return $null }
    $reader = [IO.StreamReader]::new($entry.Open())
    try { return [xml]$reader.ReadToEnd() } finally { $reader.Dispose() }
}

try {
    $table = Read-XmlPart 'xl/tables/table1.xml'
    $sheet = Read-XmlPart 'xl/worksheets/sheet1.xml'
    if ($table.DocumentElement.GetAttribute('name') -ne 'InfluencerContacts' -or
        $table.DocumentElement.GetAttribute('ref') -notmatch '^A5:[JK](\d+)$' -or !$sheet) {
        throw 'The InfluencerContacts table could not be found.'
    }
    $lastRow = [int]$Matches[1]
    $ns = [Xml.XmlNamespaceManager]::new($sheet.NameTable)
    $ns.AddNamespace('s', $sheet.DocumentElement.NamespaceURI)
    $shared = Read-XmlPart 'xl/sharedStrings.xml'
    $strings = @()
    if ($shared) {
        $strings = @(foreach ($item in $shared.SelectNodes('/s:sst/s:si', $ns)) {
            ($item.SelectNodes('.//s:t', $ns) | ForEach-Object InnerText) -join ''
        })
    }

    $rows = @(foreach ($row in $sheet.SelectNodes('/s:worksheet/s:sheetData/s:row', $ns)) {
        $number = [int]$row.GetAttribute('r')
        if ($number -lt 5 -or $number -gt $lastRow) { continue }
        $values = [string[]]::new(11)
        $formulas = [string[]]::new(2)
        foreach ($cell in $row.SelectNodes('s:c', $ns)) {
            $reference = $cell.GetAttribute('r')
            if ($reference -notmatch '^[A-K][0-9]+$') { continue }
            $column = [int][char]$reference[0] - [int][char]'A'
            $value = $cell.SelectSingleNode('s:v', $ns)
            switch ($cell.GetAttribute('t')) {
                's' { if ($value) { $values[$column] = $strings[[int]$value.InnerText] } }
                'inlineStr' { $values[$column] = ($cell.SelectNodes('s:is//s:t', $ns) | ForEach-Object InnerText) -join '' }
                default { if ($value) { $values[$column] = $value.InnerText } }
            }
            if ($column -lt 2) {
                $formula = $cell.SelectSingleNode('s:f', $ns)
                if ($formula) { $formulas[$column] = $formula.InnerText }
            }
        }
        @{ number = $number - 5; values = $values; formulas = $formulas }
    })
    ConvertTo-Json -InputObject $rows -Depth 4 -Compress
} finally {
    $archive.Dispose()
}
