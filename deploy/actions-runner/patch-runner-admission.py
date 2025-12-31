#!/usr/bin/env python3
"""Apply one fail-closed admission patch to the pinned upstream Worker source.

This produces a build candidate, not permission to register or run a runner.
The complete compiled artifact still needs independent review and replay.
"""

import argparse
import hashlib
import json
from pathlib import Path
import shutil


UPSTREAM_COMMIT = json.loads(Path(__file__).with_name('runner-version.json').read_text())['commit']
JOB_RUNNER_SHA256 = '006421e85af890f4ac2192d494992582ca155bfa8996ff94b87d3e152638d6e3'
ANCHOR = '                jobContext.Start();\n'
INSERTION = '''
                // JCV: raw server context, before workflow env/actions initialization.
                var jcvGithub = new Dictionary<string, string>(StringComparer.Ordinal);
                var jcvServer = new Dictionary<string, string>(StringComparer.Ordinal);
                bool jcvUnsupported = message.JobContainer != null || message.JobServiceContainers != null ||
                                      message.EnableDebugger || message.DebuggerTunnel != null;
                // A job without strategy arrives as JSON "matrix": null, i.e. a present C# null.
                if (message.ContextData.TryGetValue("matrix", out var jcvMatrix) && jcvMatrix != null &&
                    !(jcvMatrix is GitHub.DistributedTask.Pipelines.ContextData.DictionaryContextData matrix &&
                      matrix.Count == 0)) jcvUnsupported = true;
                if (message.ContextData.TryGetValue("github", out var jcvContext) &&
                    jcvContext is GitHub.DistributedTask.Pipelines.ContextData.DictionaryContextData github)
                {
                    foreach (var key in JcvJobAdmission.ContextKeys)
                        if (github.TryGetValue(key, out var value) &&
                            value is GitHub.DistributedTask.Pipelines.ContextData.StringContextData text)
                            jcvGithub[key] = text.Value;
                }
                foreach (var key in JcvJobAdmission.ServerKeys)
                    if (message.Variables.TryGetValue(key, out var value) && !value.IsSecret)
                        jcvServer[key] = value.Value;
                string jcvCheckRunId = null;
                if (message.ContextData.TryGetValue("job", out var jcvJob) &&
                    jcvJob is GitHub.DistributedTask.Pipelines.ContextData.DictionaryContextData job &&
                    job.TryGetValue("check_run_id", out var checkRun) &&
                    checkRun is GitHub.DistributedTask.Pipelines.ContextData.NumberContextData number &&
                    number.Value > 0 && number.Value <= 9007199254740991 &&
                    Math.Floor(number.Value) == number.Value)
                    jcvCheckRunId = ((long)number.Value).ToString(System.Globalization.CultureInfo.InvariantCulture);
                if (!JcvJobAdmission.Allows("/policy/admission.json", jcvGithub, jcvServer, jcvCheckRunId,
                        jcvUnsupported, DateTimeOffset.UtcNow, out var jcvReason))
                {
                    jobContext.Error("JCV admission refused before job initialization: " + jcvReason);
                    return await CompleteJobAsync(server, jobContext, message, TaskResult.Failed);
                }
                jobContext.Output("JCV admission approved before workflow env and action download.");
'''


def apply(root):
    source = root / 'src/Runner.Worker/JobRunner.cs'
    original = source.read_bytes()
    if hashlib.sha256(original).hexdigest() != JOB_RUNNER_SHA256:
        raise ValueError('upstream JobRunner bytes do not match the pinned source')
    text = original.decode('utf-8')
    if text.count(ANCHOR) != 1:
        raise ValueError('upstream insertion anchor is not unique')
    helper = Path(__file__).with_name('JcvJobAdmission.cs')
    source.write_bytes(text.replace(ANCHOR, ANCHOR + INSERTION).encode('utf-8'))
    shutil.copyfile(helper, source.with_name(helper.name))
    return {'upstreamCommit': UPSTREAM_COMMIT,
            'upstreamJobRunnerSha256': JOB_RUNNER_SHA256,
            'patchedJobRunnerSha256': hashlib.sha256(source.read_bytes()).hexdigest(),
            'admissionSha256': hashlib.sha256(helper.read_bytes()).hexdigest()}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    args = parser.parse_args()
    print(json.dumps(apply(args.source), indent=2))
