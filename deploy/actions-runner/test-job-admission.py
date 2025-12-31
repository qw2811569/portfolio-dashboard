#!/usr/bin/env python3
"""Run upstream JobRunner with crafted server messages and mock IJobExtension.

Uses a fresh build tree. Only the policy pathname is substituted in this test
build, so it can run without root. It is not a deployable runner artifact.
"""

import argparse
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tarfile


VERSION = json.loads(Path(__file__).with_name('runner-version.json').read_text())
SOURCE_SHA256 = VERSION['sourceSha256']
GH_KEYS = ['repository', 'sha', 'ref', 'workflow_ref', 'workflow_sha', 'run_id',
           'run_attempt', 'event_name', 'repository_id']
SERVER_KEYS = ['system.github.job', 'system.workflowFileFullPath', 'system.workflowFileSha']

TEST_BODY = r'''
        private Dictionary<string, string> GithubExpected() => new() {
            ["repository"] = "qw2811569/portfolio-dashboard", ["sha"] = new string('a', 40),
            ["ref"] = "refs/heads/infra/three-vm-ci-20261006",
            ["workflow_ref"] = "qw2811569/portfolio-dashboard/.github/workflows/ci-queue-slo.yml@refs/heads/infra/three-vm-ci-20261006",
            ["workflow_sha"] = new string('a', 40), ["run_id"] = "123", ["run_attempt"] = "1",
            ["event_name"] = "workflow_dispatch", ["repository_id"] = "123456"
        };
        private Dictionary<string, string> ServerExpected() => new() {
            ["system.github.job"] = "runner-bootstrap",
            ["system.workflowFileFullPath"] = "qw2811569/portfolio-dashboard/.github/workflows/ci-queue-slo.yml",
            ["system.workflowFileSha"] = new string('a', 40)
        };

        [Theory]
        @CASES@
        [Trait("Level", "L0")]
        public async Task AdmissionBeforeJobExtension(string scenario)
        {
            using (TestHostContext hc = CreateTestContext())
            {
                var message = GetMessage();
                var gh = new Pipelines.ContextData.DictionaryContextData();
                foreach (var pair in GithubExpected())
                    gh[pair.Key] = new Pipelines.ContextData.StringContextData(pair.Value);
                message.ContextData["github"] = gh;
                var job = new Pipelines.ContextData.DictionaryContextData();
                job["check_run_id"] = new Pipelines.ContextData.NumberContextData(456);
                message.ContextData["job"] = job;
                foreach (var pair in ServerExpected())
                    message.Variables[pair.Key] = new VariableValue(pair.Value, false);
                var policyPath = @POLICY_PATH@;
                System.IO.Directory.CreateDirectory(System.IO.Path.GetDirectoryName(policyPath));
                string expiry = DateTimeOffset.UtcNow.AddMinutes(20).ToString("yyyy-MM-dd'T'HH:mm:ss'Z'");
                string expectedId = "456";
                var ids = new Dictionary<string, (double Number, string Expected)> {
                    ["valid-big-check-id"] = (1234567890123456, "1234567890123456"),
                    ["big-check-id-collision"] = (1234567890123456, "1234567890123460"),
                    ["valid-max-check-id"] = (9007199254740991, "9007199254740991"),
                    ["zero-check-id"] = (0, "0"),
                    ["negative-check-id"] = (-1, "-1"),
                    ["above-max-check-id"] = (9007199254740992, "9007199254740992")
                };
                if (ids.TryGetValue(scenario, out var id)) {
                    job["check_run_id"] = new Pipelines.ContextData.NumberContextData(id.Number);
                    expectedId = id.Expected;
                }
                if (scenario == "null-policy-check-id") {
                    expectedId = null;
                    message.ContextData["job"] = new Pipelines.ContextData.DictionaryContextData();
                }
                if (scenario == "expired") expiry = "2000-01-01T00:00:00Z";
                System.IO.File.WriteAllText(policyPath, System.Text.Json.JsonSerializer.Serialize(new {
                    schemaVersion = scenario == "unknown-schema" ? 2 : 1,
                    expiresUtc = expiry, checkRunId = expectedId,
                    github = GithubExpected(), server = ServerExpected()
                }));
                if (scenario.StartsWith("gh-wrong:"))
                    gh[scenario.Substring(9)] = new Pipelines.ContextData.StringContextData("different");
                if (scenario.StartsWith("gh-missing:")) {
                    var reduced = new Pipelines.ContextData.DictionaryContextData();
                    foreach (var pair in gh)
                        if (pair.Key != scenario.Substring(11)) reduced[pair.Key] = pair.Value;
                    message.ContextData["github"] = reduced;
                }
                if (scenario.StartsWith("gh-type:"))
                    gh[scenario.Substring(8)] = new Pipelines.ContextData.NumberContextData(123);
                if (scenario.StartsWith("server-wrong:"))
                    message.Variables[scenario.Substring(13)] = new VariableValue("different", false);
                if (scenario.StartsWith("server-missing:")) message.Variables.Remove(scenario.Substring(15));
                if (scenario.StartsWith("server-secret:"))
                    message.Variables[scenario.Substring(14)].IsSecret = true;
                if (scenario == "wrong-check-id") job["check_run_id"] = new Pipelines.ContextData.NumberContextData(457);
                if (scenario == "missing-check-id") message.ContextData["job"] = new Pipelines.ContextData.DictionaryContextData();
                if (scenario == "string-check-id") job["check_run_id"] = new Pipelines.ContextData.StringContextData("456");
                if (scenario == "fraction-check-id") job["check_run_id"] = new Pipelines.ContextData.NumberContextData(456.1);
                if (scenario == "debugger") message.EnableDebugger = true;
                if (scenario == "debugger-tunnel") message.DebuggerTunnel = new Pipelines.DebuggerTunnelInfo();
                if (scenario == "matrix") {
                    var matrix = new Pipelines.ContextData.DictionaryContextData();
                    matrix["os"] = new Pipelines.ContextData.StringContextData("linux");
                    message.ContextData["matrix"] = matrix;
                }
                if (scenario == "matrix-type") message.ContextData["matrix"] = new Pipelines.ContextData.StringContextData("wrong");
                if (scenario == "container" || scenario == "service") {
                    var token = new GitHub.DistributedTask.ObjectTemplating.Tokens.StringToken(null, null, null, "image");
                    typeof(Pipelines.AgentJobRequestMessage).GetProperty(scenario == "container" ? "JobContainer" : "JobServiceContainers").SetValue(message, token);
                }
                if (scenario == "callee")
                    message.Variables["system.workflowFileFullPath"] = new VariableValue("other/repo/.github/workflows/other.yml", false);
                if (scenario == "broken-policy") System.IO.File.WriteAllText(policyPath, "{broken");
                if (scenario == "oversize-policy") System.IO.File.AppendAllText(policyPath, new string(' ', 16385));
                if (scenario == "missing-policy") System.IO.File.Delete(policyPath);
                var nonempty = new Pipelines.ContextData.DictionaryContextData();
                nonempty["os"] = new Pipelines.ContextData.StringContextData("linux");
                var jsonMatrix = new Dictionary<string, (string Json, string Observed)> {
                    ["valid-null-matrix"] = ("null", "null"),
                    ["valid-empty-matrix"] = (GitHub.Runner.Sdk.StringUtil.ConvertToJson(new Pipelines.ContextData.DictionaryContextData()), "DictionaryContextData:0"),
                    ["matrix-json-nonempty"] = (GitHub.Runner.Sdk.StringUtil.ConvertToJson(nonempty), "DictionaryContextData:1"),
                    ["matrix-json-array"] = (GitHub.Runner.Sdk.StringUtil.ConvertToJson(new Pipelines.ContextData.ArrayContextData()), "ArrayContextData"),
                    ["matrix-json-untyped-object"] = ("{}", "StringContextData"),
                    ["matrix-json-string-null"] = ("\"null\"", "StringContextData"),
                    ["matrix-json-string-object"] = ("\"{}\"", "StringContextData"),
                    ["matrix-json-string-wrong"] = ("\"wrong\"", "StringContextData"),
                    ["matrix-json-zero"] = ("0", "NumberContextData"),
                    ["matrix-json-number"] = ("1", "NumberContextData"),
                    ["matrix-json-false"] = ("false", "BooleanContextData"),
                    ["matrix-json-true"] = ("true", "BooleanContextData")
                };
                string expectedLog = null;
                if (jsonMatrix.TryGetValue(scenario.StartsWith("null-matrix+") ? "valid-null-matrix" : scenario, out var raw)) {
                    if (scenario == "null-matrix+a2-server-shape") {
                        message.Variables.Remove("system.workflowFileFullPath");
                        message.Variables.Remove("system.workflowFileSha");
                    }
                    if (scenario.StartsWith("null-matrix+server-missing:")) message.Variables.Remove(scenario.Substring(27));
                    // Same seam as Worker.cs: broker JSON body -> StringUtil.ConvertFromJson<AgentJobRequestMessage>.
                    var body = Newtonsoft.Json.Linq.JObject.Parse(GitHub.Runner.Sdk.StringUtil.ConvertToJson(message));
                    var context = (Newtonsoft.Json.Linq.JObject)body.GetValue("contextData", StringComparison.OrdinalIgnoreCase);
                    context["matrix"] = Newtonsoft.Json.Linq.JToken.Parse(raw.Json);
                    message = GitHub.Runner.Sdk.StringUtil.ConvertFromJson<Pipelines.AgentJobRequestMessage>(body.ToString());
                    Assert.True(message.ContextData.TryGetValue("matrix", out var parsed));
                    string observed = parsed == null ? "null" : parsed.GetType().Name +
                        (parsed is Pipelines.ContextData.DictionaryContextData map ? ":" + map.Count : "");
                    System.IO.File.AppendAllText(@OBSERVATIONS_PATH@, scenario + "\t" +
                        Newtonsoft.Json.Linq.JToken.Parse(raw.Json).ToString(Newtonsoft.Json.Formatting.None) + "\t" + observed + "\n");
                    Assert.Equal(raw.Observed, observed);
                    expectedLog = scenario.StartsWith("valid") ? "JCV admission approved" :
                        scenario == "null-matrix+a2-server-shape" ? "server-identity-refused:system.workflowFileFullPath" :
                        scenario.StartsWith("null-matrix+") ? "server-identity-refused:" + scenario.Substring(27) :
                        "job-topology-refused";
                }
                await _jobRunner.RunAsync(message, _tokenSource.Token);
                bool approved = scenario.StartsWith("valid");
                _jobExtension.Verify(x => x.InitializeJob(It.IsAny<IExecutionContext>(), It.IsAny<Pipelines.AgentJobRequestMessage>()),
                                     approved ? Times.Once() : Times.Never());
                _stepRunner.Verify(x => x.RunAsync(It.IsAny<IExecutionContext>()),
                                   approved ? Times.Once() : Times.Never());
                Assert.Equal(approved ? TaskResult.Succeeded : TaskResult.Failed, _jobEc.Result);
                if (expectedLog != null)
                    _logger.Verify(x => x.Write(It.Is<string>(line => line != null && line.Contains(expectedLog))), Times.AtLeastOnce());
            }
        }
    }
}
'''


def main(args):
    archive = args.archive.read_bytes()
    if hashlib.sha256(archive).hexdigest() != SOURCE_SHA256:
        raise ValueError('upstream source archive mismatch')
    args.output.mkdir(parents=True, exist_ok=False)
    with tarfile.open(fileobj=io.BytesIO(archive)) as file:
        file.extractall(args.output / 'source', filter='data')
    root = next((args.output / 'source').iterdir())
    module_path = Path(__file__).with_name('patch-runner-admission.py')
    spec = importlib.util.spec_from_file_location('runner_patch', module_path)
    patch = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(patch)
    receipt = patch.apply(root)
    source = root / 'src/Runner.Worker/JobRunner.cs'
    policy = (args.output / 'policy/admission.json').resolve()
    source.write_text(source.read_text().replace('"/policy/admission.json"', json.dumps(str(policy))))
    fixture = (root / 'src/Test/L0/Worker/JobRunnerL0.cs').read_text()
    prefix = fixture[:fixture.index('        [Fact]')].replace('sealed class JobRunnerL0', 'sealed class JcvJobRunnerL0')
    cases = ['valid']
    cases += [f'gh-{kind}:{key}' for key in GH_KEYS for kind in ['wrong', 'missing', 'type']]
    cases += [f'server-{kind}:{key}' for key in SERVER_KEYS for kind in ['wrong', 'missing', 'secret']]
    cases += ['wrong-check-id', 'missing-check-id', 'string-check-id', 'fraction-check-id',
              'debugger', 'debugger-tunnel', 'matrix', 'matrix-type', 'container', 'service',
              'callee', 'expired', 'broken-policy', 'oversize-policy', 'missing-policy']
    cases += ['valid-big-check-id', 'big-check-id-collision', 'valid-max-check-id',
              'zero-check-id', 'negative-check-id', 'above-max-check-id',
              'null-policy-check-id', 'unknown-schema']
    cases += ['valid-null-matrix', 'valid-empty-matrix', 'matrix-json-nonempty', 'matrix-json-array',
              'matrix-json-untyped-object', 'matrix-json-string-null', 'matrix-json-string-object',
              'matrix-json-string-wrong', 'matrix-json-zero', 'matrix-json-number', 'matrix-json-false',
              'matrix-json-true', 'null-matrix+a2-server-shape']
    cases += [f'null-matrix+server-missing:{key}' for key in SERVER_KEYS]
    observations = (args.output / 'matrix-observations.tsv').resolve()
    body = TEST_BODY.replace('@CASES@', '\n        '.join(f'[InlineData("{x}")]' for x in cases))
    body = body.replace('@POLICY_PATH@', json.dumps(str(policy)))
    body = body.replace('@OBSERVATIONS_PATH@', json.dumps(str(observations)))
    (root / 'src/Test/L0/Worker/JcvJobRunnerL0.cs').write_text(prefix + body)
    env = {**os.environ, 'DOTNET_CLI_TELEMETRY_OPTOUT': '1'}
    command = [str(args.dotnet), 'test', str(root / 'src/Test/Test.csproj'),
               '-c', 'Release', '-p:PackageRuntime=linux-x64', '-p:Version=' + VERSION['version'],
               '-p:SourceRevisionId=' + VERSION['commit'],
               '--filter', 'FullyQualifiedName~JcvJobRunnerL0', '--logger', 'trx']
    result = subprocess.run(command, env=env)
    receipt.update({'deployable': False, 'testPolicyPathSubstitution': str(policy),
                    'cases': len(cases), 'exitCode': result.returncode,
                    'testSourceSha256': hashlib.sha256((prefix + body).encode()).hexdigest()})
    (args.output / 'receipt.json').write_text(json.dumps(receipt, indent=2) + '\n')
    return result.returncode


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--archive', type=Path, required=True)
    parser.add_argument('--dotnet', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    raise SystemExit(main(parser.parse_args()))
