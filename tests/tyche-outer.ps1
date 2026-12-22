$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '..\tools\Test-TycheOuter.ps1')

# No real browser, password store or network access.
function New-TestResponse([int]$Code, [string]$Body, [string]$Scheme='Basic') {
    $response=[Net.Http.HttpResponseMessage]::new([Net.HttpStatusCode]$Code)
    if ($Code -eq 401) {
        $response.Headers.WwwAuthenticate.ParseAdd($Scheme+' realm="Input password"')
    }
    $response.Content=[Net.Http.StringContent]::new($Body,[Text.Encoding]::UTF8,'text/html')
    [Threading.Tasks.Task]::FromResult($response)
}
$fake=[pscustomobject]@{Reads=0;Auth=0;Scheme='Basic';Code=200;Page='<title>Tyche</title><a id="home_page">'}
$fake | Add-Member ScriptMethod GetAsync {
    param($Uri)
    if ($Uri.AbsoluteUri -ne 'http://166.111.236.164:6080/tyche/') {throw 'Wrong target'}
    $this.Reads++
    New-TestResponse 401 '' $this.Scheme
}
$fake | Add-Member ScriptMethod SendAsync {
    param($Request)
    $this.Auth++
    $header=$Request.Headers.Authorization
    if ($Request.RequestUri.AbsoluteUri -ne 'http://166.111.236.164:6080/tyche/' -or
        $header.Scheme -ne 'Basic' -or
        [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($header.Parameter)) -cne 'demo:fixture') {
        throw 'Unexpected target or Basic credentials'
    }
    New-TestResponse $this.Code $this.Page
}
$account=[pscredential]::new('HOST\demo',(ConvertTo-SecureString 'fixture' -AsPlainText -Force))
$probe=Invoke-TycheOuterCheck $fake -ChallengeOnly
if ($probe.State -ne 'BasicRequired' -or $fake.Auth -ne 0) {throw 'Anonymous mode'}
$fake.Scheme='Digest'
if ((Invoke-TycheOuterCheck $fake $account).State -ne 'UnexpectedChallenge' -or $fake.Auth) {throw 'Challenge guard'}
$fake.Scheme='Basic'
$fake.Reads=0
$ok=Invoke-TycheOuterCheck $fake $account
if ($ok.State -ne 'OuterAccepted' -or $fake.Reads -ne 2 -or $fake.Auth -ne 1) {throw 'Acceptance'}
if (($ok | ConvertTo-Json) -match 'demo|fixture|home_page') {throw 'Leaked data'}
$fake.Code=401
if ((Invoke-TycheOuterCheck $fake $account).State -ne 'Rejected' -or $fake.Auth -ne 2) {throw 'Rejection'}
$fake.Code=302
if ((Invoke-TycheOuterCheck $fake $account).State -ne 'UnexpectedResponse') {throw 'Redirect'}
$fake.Code=200
$fake.Page='<title>Portal</title>'
if ((Invoke-TycheOuterCheck $fake $account).State -ne 'UnexpectedResponse') {throw 'Unexpected HTML'}
