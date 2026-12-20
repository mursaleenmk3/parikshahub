param(
    [string]$Project = "parikshahub",
    [string]$Scenario = "all"
)

$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

$config = ConvertFrom-StringData (Get-Content .env.example -Raw)

$composeArgs = @(
    "compose",
    "--env-file", ".env.example",
    "-p", $Project,
    "-f", "compose.yaml",
    "-f", "compose.runtime.yaml"
)

function Invoke-Stack {
    & docker @composeArgs @args

    if ($LASTEXITCODE -ne 0) {
        throw "Docker command failed: $args"
    }
}

$tests = @("01", "02", "04", "07", "10", "candidate", "random")

if ($Scenario -ne "all") {
    if ($Scenario -notin $tests) {
        throw "Unknown scenario: $Scenario"
    }

    $tests = @($Scenario)
}

$admitStopped = $false
$passed = 0

try {
    foreach ($test in $tests) {
        Write-Host "`nRunning scenario $test"

        switch ($test) {
            "01" {
                Invoke-Stack exec -T `
                    -e "TEST_GATEWAY_URL=http://payment-gateway:4001" `
                    -e "TEST_DB_HOST=postgres" `
                    -e "TEST_DB_PORT=5432" `
                    -e "APP_DB_PASSWORD=$($config.APP_DB_PASSWORD)" `
                    -e "GATEWAY_DB_PASSWORD=$($config.GATEWAY_DB_PASSWORD)" `
                    application-api node tests/scenario-01.mjs
            }

            "02" {
                Invoke-Stack exec -T logistics-api `
                    node --import tsx tests/scenario-02.ts
            }

            "04" {
                Invoke-Stack stop admit-worker
                $admitStopped = $true

                $queues = Invoke-Stack exec -T -u rabbitmq rabbitmq `
                    rabbitmqctl -q list_queues name messages_ready messages_unacknowledged consumers

                $queue = $queues |
                    Where-Object { $_ -match '^logistics\.admit-card-jobs\s+' }

                if ($queue -notmatch '^logistics\.admit-card-jobs\s+0\s+0\s+0\s*$') {
                    throw "Admit card queue must be empty before scenario 04"
                }

                Invoke-Stack exec -T logistics-api `
                    node --import tsx tests/scenario-04.ts

                Invoke-Stack start admit-worker
                $admitStopped = $false
            }

            "07" {
                Invoke-Stack exec -T evaluation-api `
                    node --import tsx tests/scenario-07.ts
            }

            "10" {
                Invoke-Stack exec -T evaluation-api `
                    node --import tsx tests/scenario-10.ts
            }

            "candidate" {
                Invoke-Stack exec -T evaluation-api `
                    node --import tsx --test tests/candidate-allocated.ts
            }

            "random" {
                Invoke-Stack exec -T logistics-api `
                    node --import tsx tests/randomized-allocation.ts
            }
        }

        $passed++
        Write-Host "PASS: $test" -ForegroundColor Green
    }

    Write-Host "`n$passed/$($tests.Count) tests passed"
}
finally {
    if ($admitStopped) {
        Invoke-Stack start admit-worker
    }
}