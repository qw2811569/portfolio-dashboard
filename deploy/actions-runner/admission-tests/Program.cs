using GitHub.Runner.Worker;
using System.Text.Json;

var now = DateTimeOffset.Parse("2026-10-06T12:00:00Z");
var github = new Dictionary<string, string> {
    ["repository"] = "qw2811569/portfolio-dashboard", ["sha"] = new string('a', 40),
    ["ref"] = "refs/heads/infra/three-vm-ci-20261006",
    ["workflow_ref"] = "qw2811569/portfolio-dashboard/.github/workflows/ci-queue-slo.yml@refs/heads/infra/three-vm-ci-20261006",
    ["workflow_sha"] = new string('a', 40), ["run_id"] = "123", ["run_attempt"] = "1",
    ["event_name"] = "workflow_dispatch", ["repository_id"] = "123456"
};
var server = new Dictionary<string, string> {
    ["system.github.job"] = "runner-bootstrap",
    ["system.workflowFileFullPath"] = "qw2811569/portfolio-dashboard/.github/workflows/ci-queue-slo.yml",
    ["system.workflowFileSha"] = new string('a', 40)
};
var root = Path.Combine(Path.GetTempPath(), "jcv-admission-" + Guid.NewGuid());
Directory.CreateDirectory(root);
var policyPath = Path.Combine(root, "admission.json");
int cases = 0;

void Policy(string expiry = "2026-10-06T13:00:00Z") =>
    File.WriteAllText(policyPath, JsonSerializer.Serialize(new {
        schemaVersion = 1, expiresUtc = expiry, checkRunId = "456", github, server
    }));

void Check(string name, bool expected, Dictionary<string, string> context,
           string checkRunId = "456", bool unsupported = false,
           Dictionary<string, string> variables = null)
{
    bool actual = JcvJobAdmission.Allows(policyPath, context, variables ?? server,
                                       checkRunId, unsupported, now, out var reason);
    if (actual != expected) throw new Exception("FAIL " + name + ": " + reason);
    Console.WriteLine("PASS " + name);
    cases++;
}

try
{
    Policy();
    Check("exact identity", true, github);
    foreach (var key in JcvJobAdmission.ContextKeys)
    {
        var changed = new Dictionary<string, string>(github) { [key] = "different" };
        Check("wrong " + key, false, changed);
        changed.Remove(key);
        Check("missing " + key, false, changed);
    }
    foreach (var key in JcvJobAdmission.ServerKeys)
    {
        var changed = new Dictionary<string, string>(server) { [key] = "different" };
        Check("wrong " + key, false, github, variables: changed);
        changed.Remove(key);
        Check("missing " + key, false, github, variables: changed);
    }
    Check("wrong check_run_id", false, github, "different");
    Check("missing check_run_id", false, github, null);
    Check("matrix/container refused", false, github, unsupported: true);
    Policy("2026-10-06T12:00:00Z");
    Check("expiry inclusive", false, github);
    Policy("2026-10-06T11:59:59Z");
    Check("expired", false, github);
    Policy("2026-10-06T13:00:00");
    Check("missing UTC zone", false, github);
    File.WriteAllText(policyPath, "{broken");
    Check("broken policy", false, github);
    File.WriteAllText(policyPath, "{}");
    Check("empty policy", false, github);
    Policy();
    File.AppendAllText(policyPath, new string(' ', 16385));
    Check("oversized policy", false, github);
    File.Delete(policyPath);
    Check("missing policy", false, github);
    Console.WriteLine(JsonSerializer.Serialize(new { passed = true, cases }));
}
finally
{
    Directory.Delete(root, true);
}
