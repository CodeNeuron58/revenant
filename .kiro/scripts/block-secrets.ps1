# PreToolUse hook: block a write whose new content contains a private key or an API key.
# Reads the hook event JSON from stdin. Exit 2 blocks the write; exit 0 allows it.
# Only new content is scanned. Old content (oldStr and similar) and paths are skipped,
# so a write that removes a secret is allowed. Matched values are never printed.

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
$raw = [Console]::In.ReadToEnd()

# Keys whose values are not new content.
$skipKeys = @('oldStr', 'old_str', 'oldText', 'old_string', 'path', 'file_path', 'filePath',
  'cwd', 'session_id', 'sessionId', 'transcript_path', 'hook_event_name', 'tool_name', 'toolName')

$texts = New-Object System.Collections.Generic.List[string]

function Collect($node) {
  if ($null -eq $node) { return }
  if ($node -is [string]) { $texts.Add($node); return }
  if ($node -is [System.Collections.IEnumerable] -and -not ($node -is [System.Management.Automation.PSCustomObject])) {
    foreach ($item in $node) { Collect $item }
    return
  }
  if ($node -is [System.Management.Automation.PSCustomObject]) {
    foreach ($p in $node.PSObject.Properties) {
      if ($skipKeys -notcontains $p.Name) { Collect $p.Value }
    }
  }
}

try {
  Collect ($raw | ConvertFrom-Json)
} catch {
  # Not JSON: scan the raw input instead.
  $texts.Add($raw)
}

$rules = @(
  @{ Name = 'private key block';      Pattern = '-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----' },
  @{ Name = 'AWS access key ID';      Pattern = '\b(?:AKIA|ASIA)[0-9A-Z]{16}\b' },
  @{ Name = 'GitHub token';           Pattern = '\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b' },
  @{ Name = 'Anthropic API key';      Pattern = '\bsk-ant-[A-Za-z0-9_\-]{20,}' },
  @{ Name = 'OpenAI API key';         Pattern = '\bsk-(?:proj-)?[A-Za-z0-9_\-]{32,}' },
  @{ Name = 'Stripe secret key';      Pattern = '\b[sr]k_live_[A-Za-z0-9]{20,}' },
  @{ Name = 'Google API key';         Pattern = '\bAIza[0-9A-Za-z_\-]{35}\b' },
  @{ Name = 'Slack token';            Pattern = '\bxox[abprs]-[A-Za-z0-9\-]{10,}' },
  @{ Name = 'npm token';              Pattern = '\bnpm_[A-Za-z0-9]{36}\b' },
  @{ Name = 'Cloudflare/other token'; Pattern = '\b(?:CF|cf)_[A-Za-z0-9]{37,}\b' }
)

# Generic "apiKey = 'literal'" assignment. Requires a quoted literal of 24+ chars with
# both letters and digits, so env lookups and placeholders like 'your-api-key-here' pass.
$generic = '(?i)\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key)\b["'']?\s*[:=]\s*["'']([A-Za-z0-9_\-/+=.]{24,})["'']'

$found = New-Object System.Collections.Generic.List[string]
foreach ($t in $texts) {
  foreach ($r in $rules) {
    if ($t -cmatch $r.Pattern -and -not $found.Contains($r.Name)) { $found.Add($r.Name) }
  }
  foreach ($m in [regex]::Matches($t, $generic)) {
    $v = $m.Groups[1].Value
    if ($v -match '[A-Za-z]' -and $v -match '[0-9]' -and -not $found.Contains('hard-coded API key or secret')) {
      $found.Add('hard-coded API key or secret')
    }
  }
}

if ($found.Count -gt 0) {
  [Console]::Error.WriteLine("Blocked: the content looks like it contains a secret ($($found -join ', ')). Read it from an environment variable or a vault instead of writing it to a file.")
  exit 2
}
exit 0
