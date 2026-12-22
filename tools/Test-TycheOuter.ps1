# Run with Windows PowerShell 5.1 or PowerShell 7. No browser state is accessed.
[CmdletBinding(DefaultParameterSetName='Login')]
param(
    [Parameter(ParameterSetName='Login')][PSCredential]$Credential,
    [Parameter(ParameterSetName='Challenge')][switch]$AnonymousOnly
)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Net.Http

function Invoke-TycheOuterCheck {
    param($Client, [PSCredential]$Account, [switch]$ChallengeOnly)

    # Group.html and Login.html in the fragment are client-side routes.
    $target=[uri]'http://166.111.236.164:6080/tyche/'
    $result=[ordered]@{
        State='UnexpectedChallenge'
        AnonymousStatus=$null
        BasicStatus=$null
        TychePage=$false
        RecheckStatus=$null
    }
    $first=$Client.GetAsync($target).GetAwaiter().GetResult()
    try {
        $result.AnonymousStatus=[int]$first.StatusCode
        if ($result.AnonymousStatus -ne 401 -or
            $first.Headers.WwwAuthenticate.ToString() -ne 'Basic realm="Input password"') {
            return [pscustomobject]$result
        }
    } finally { $first.Dispose() }
    if ($ChallengeOnly) {
        $result.State='BasicRequired'
        return [pscustomobject]$result
    }

    if (!$Account) {
        $Account=Get-Credential -Message "THU-Homework: Tyche HTTP Basic only, $target (unencrypted HTTP). Do not enter your student account."
    }
    if (!$Account) { throw 'No credentials supplied.' }
    $login=$Account.GetNetworkCredential()
    # The Windows credential dialog can qualify a bare account with a domain.
    if (!$login.UserName -or !$login.Password -or $login.UserName.Contains(':')) {
        throw 'A valid outer username and password are required.'
    }
    $request=[System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Get,$target)
    try {
        $bytes=[Text.Encoding]::UTF8.GetBytes($login.UserName+':'+$login.Password)
        try {
            $request.Headers.Authorization=[Net.Http.Headers.AuthenticationHeaderValue]::new(
                'Basic',[Convert]::ToBase64String($bytes))
        } finally { [Array]::Clear($bytes,0,$bytes.Length) }
        $response=$Client.SendAsync($request).GetAwaiter().GetResult()
        try {
            $result.BasicStatus=[int]$response.StatusCode
            if ($result.BasicStatus -eq 401) {
                $result.State='Rejected'
                return [pscustomobject]$result
            }
            $result.State='UnexpectedResponse'
            if ($result.BasicStatus -ne 200 -or $response.Content.Headers.ContentType.MediaType -ne 'text/html') {
                return [pscustomobject]$result
            }
            $html=$response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
            $result.TychePage=($html -match '<title>\s*Tyche\s*</title>' -and $html -match 'home_page')
            if (!$result.TychePage) { return [pscustomobject]$result }
        } finally { $response.Dispose() }
    } finally { $request.Dispose() }

    # A second anonymous request verifies that no session was implicitly reused.
    $last=$Client.GetAsync($target).GetAwaiter().GetResult()
    try {
        $result.RecheckStatus=[int]$last.StatusCode
        $result.State=if ($result.RecheckStatus -eq 401 -and
            $last.Headers.WwwAuthenticate.ToString() -eq 'Basic realm="Input password"') {
            'OuterAccepted'
        } else { 'UnexpectedRecheck' }
    } finally { $last.Dispose() }
    return [pscustomobject]$result
}

if ($MyInvocation.InvocationName -ne '.') {
    $handler=[Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect=$false
    $handler.UseCookies=$false
    $handler.UseDefaultCredentials=$false
    $client=[Net.Http.HttpClient]::new($handler)
    $client.Timeout=[TimeSpan]::FromSeconds(12)
    $client.MaxResponseContentBufferSize=1048576
    $client.DefaultRequestHeaders.CacheControl=[Net.Http.Headers.CacheControlHeaderValue]::new()
    $client.DefaultRequestHeaders.CacheControl.NoCache=$true
    try {
        Invoke-TycheOuterCheck -Client $client -Account $Credential -ChallengeOnly:$AnonymousOnly
    } finally { $client.Dispose() }
}
