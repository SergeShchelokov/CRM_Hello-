param([Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$Digest)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$clip = [Windows.Forms.Clipboard]::GetDataObject()
$tagFormat = 'application/x-td-field-tags'
$textFormat = 'application/x-td-field-text'
if (!$clip -or !$clip.GetDataPresent($tagFormat, $false)) { return }
function Get-FormatBytes($format) {
    $data = $clip.GetData($format, $false)
    if ($data -is [IO.MemoryStream] -and $data.Length -le 262144) { return ,$data.ToArray() }
    if ($data -is [byte[]] -and $data.Length -le 262144) { return ,$data }
    if ($data -is [string] -and $data.Length -le 16384) { return ,([Text.Encoding]::UTF8.GetBytes($data)) }
}
if ($clip.GetDataPresent($textFormat, $false)) {
    $bytes = Get-FormatBytes $textFormat
    if (!$bytes) { return }
    $source = [Text.Encoding]::UTF8.GetString($bytes).TrimEnd([char]0)
} else {
    $source = $clip.GetData('UnicodeText', $false)
}
if ($source -isnot [string] -or $source.Length -gt 16384) { return }
$source = $source.Replace(([string][char]13 + [char]10), [string][char]10)
$sha = [Security.Cryptography.SHA256]::Create()
try { $actual = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($source))).Replace('-', '') }
finally { $sha.Dispose() }
if ($actual -ne $Digest) { return }
$tags = Get-FormatBytes $tagFormat
if ($tags) { [Console]::Write([Convert]::ToBase64String($tags)) }
