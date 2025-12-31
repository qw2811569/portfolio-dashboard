// JS port of scripts/redact-secrets-stream.sh for dispatcher-captured output.
export function redactSecrets(value) {
  return String(value ?? '')
    .replace(/(Bearer )[^\s'"`;|&()<>]{16,}/g, '$1<REDACTED>')
    .replace(/(Authorization: Bearer )[^\s'"`;|&()<>]{16,}/g, '$1<REDACTED>')
    .replace(/vercel_blob_rw_[^\s'"`;|&()<>]{16,}/g, '<REDACTED-vercel-blob>')
    .replace(/sk-ant-[^\s'"`;|&()<>]{16,}/g, '<REDACTED-anthropic>')
    .replace(/(ghp|gho|ghu|ghr|ghs)_[^\s'"`;|&()<>]{16,}/g, '<REDACTED-gh>')
    .replace(/(AKIA|ASIA)[A-Z0-9]{16}/g, '<REDACTED-aws>')
    .replace(/(BRIDGE[_A-Z]*TOKEN[_A-Z]*[ =:][ ]*['"]*)[^\s'"`;|&()<>]{16,}/g, '$1<REDACTED>')
    .replace(/(BRIDGE[_A-Z]*PIN[ =:][ ]*['"]*)[0-9]{4,}/g, '$1<REDACTED>')
    .replace(/(API_KEY[ =:][ ]*['"]*)[^\s'"`;|&()<>]{16,}/g, '$1<REDACTED>')
    .replace(/(_TOKEN[ =:][ ]*['"]*)[^\s'"`;|&()<>]{16,}/g, '$1<REDACTED>')
    .replace(/(_SECRET[ =:][ ]*['"]*)[^\s'"`;|&()<>]{16,}/g, '$1<REDACTED>')
    .replace(/eyJ[^\s'"`;|&()<>]{16,}\.[^\s'"`;|&()<>]{16,}\.[^\s'"`;|&()<>]{16,}/g, '<REDACTED-jwt>')
}
