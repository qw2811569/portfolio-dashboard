using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text.Json;

namespace GitHub.Runner.Worker
{
    // Called before JobExtension evaluates workflow env or downloads actions.
    // The controller binds /policy read-only from a root-owned approval.
    public static class JcvJobAdmission
    {
        public static readonly string[] ContextKeys = {
            "repository", "sha", "ref", "workflow_ref", "workflow_sha",
            "run_id", "run_attempt", "event_name", "repository_id"
        };
        public static readonly string[] ServerKeys = {
            "system.github.job", "system.workflowFileFullPath", "system.workflowFileSha"
        };

        public static bool Allows(string path, IDictionary<string, string> github,
                                  IDictionary<string, string> server, string checkRunId,
                                  bool unsupportedTopology,
                                  DateTimeOffset now, out string reason)
        {
            reason = "policy-invalid";
            try
            {
                if (unsupportedTopology || github == null || server == null)
                {
                    reason = "job-topology-refused";
                    return false;
                }
                using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
                if (file.Length > 16384) return false;
                using var document = JsonDocument.Parse(file);
                var policy = document.RootElement;
                if (policy.GetProperty("schemaVersion").GetInt32() != 1) return false;
                var expires = policy.GetProperty("expiresUtc").GetString();
                if (!DateTimeOffset.TryParseExact(expires, "yyyy-MM-dd'T'HH:mm:ss'Z'",
                        CultureInfo.InvariantCulture,
                        DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal,
                        out var deadline) || deadline <= now)
                {
                    reason = "policy-expired";
                    return false;
                }
                if (!String.Equals(policy.GetProperty("checkRunId").GetString(), checkRunId,
                                   StringComparison.Ordinal) || String.IsNullOrEmpty(checkRunId))
                {
                    reason = "check-run-id-refused";
                    return false;
                }
                var expected = policy.GetProperty("github");
                foreach (var key in ContextKeys)
                {
                    var value = expected.GetProperty(key).GetString();
                    if (String.IsNullOrEmpty(value) || !github.TryGetValue(key, out var actual) ||
                        !String.Equals(value, actual, StringComparison.Ordinal))
                    {
                        reason = "identity-refused:" + key;
                        return false;
                    }
                }
                expected = policy.GetProperty("server");
                foreach (var key in ServerKeys)
                {
                    var value = expected.GetProperty(key).GetString();
                    if (String.IsNullOrEmpty(value) || !server.TryGetValue(key, out var actual) ||
                        !String.Equals(value, actual, StringComparison.Ordinal))
                    {
                        reason = "server-identity-refused:" + key;
                        return false;
                    }
                }
                reason = "approved";
                return true;
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException ||
                     error is JsonException || error is KeyNotFoundException ||
                     error is InvalidOperationException || error is FormatException)
            {
                // No policy contents, GitHub context, token or workflow env in logs.
                return false;
            }
        }
    }
}
