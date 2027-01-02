# Security Scanning for Extension Publishing

## Overview

The CI/CD workflows include automated security scanning to prevent accidentally publishing sensitive files to the VS Code Marketplace. The scan, `scripts/check-package.mjs`, reads the packaged `.vsix` file itself, before it is published.

## What Files Are Checked

The security scan checks for the following types of sensitive files:

### Environment & Configuration Files

- `.env` - Environment variables file
- `.env.*` - Environment file variants (`.env.local`, `.env.production`, etc.)
- `.envrc` - direnv configuration

### Certificates & Keys

- `*.pem` - Privacy Enhanced Mail certificate/key files
- `*.key` - Private key files
- `*.p12` - PKCS#12 certificate files
- `*.pfx` - Personal Information Exchange files
- `*.cer` - Certificate files
- `*.crt` - Certificate files
- `*.der` - Distinguished Encoding Rules files

### SSH Keys

- `id_rsa` - RSA private key
- `id_dsa` - DSA private key
- `id_ecdsa` - ECDSA private key
- `id_ed25519` - Ed25519 private key
- Any file containing `privatekey` or `private.key`

### Cloud & Service Credentials

- `credentials.json` - Generic credentials file
- `service-account*.json` - Service account keys (GCP, etc.)
- `gcloud.json` - Google Cloud credentials
- `aws-credentials` - AWS credentials file
- `auth.json` - Authentication configuration

### Package Manager Credentials

- `.npmrc` - npm configuration (may contain auth tokens)
- `.pypirc` - PyPI credentials
- `.dockercfg` - Docker registry credentials
- `.docker/config.json` - Docker configuration

### Password & Secret Files

- Files containing `password`
- `secrets.*` - Secret configuration files
- Files containing `token`

### Database Files

- `*.db` - Generic database files
- `*.sqlite` - SQLite database files
- `*.sqlite3` - SQLite 3 database files

### Backup Files

- `*.bak` - Backup files
- `*.backup` - Backup files

The names are compared in upper and lower case alike, in every folder of the package. The scan also
fails if the package lacks the extension's own files, and warns if it is larger than 50 MB.

## Workflow Integration

The scan is a step of the `package` job in `checks.yaml`, which both workflows call:

- **PR Validation** (`pr-validation.yaml`): on every pull request
- **CI/CD** (`ci.yaml`): on every push to `main`. A release publishes the very file that was scanned, and only if the scan passed

## What Happens When Sensitive Files Are Detected

If the scan detects any sensitive files, it will:

1. **Stop the workflow** - Exit with error code 1
2. **List the files** it found

Example output:

```
ctrl-q-qvd-viewer-1.7.0.vsix: 29 files, 1.2 MB

These files in the package look like they hold secrets:
  - extension/dist/server.pem

Leave them out with .vscodeignore. If one holds a real secret, check that it was never
committed, and replace the secret. See docs/SECURITY_SCANNING.md.
```

## How to Fix Issues

If sensitive files are detected:

1. **Add to `.vscodeignore`**:

   ```
   .env
   *.key
   *.pem
   credentials.json
   ```

2. **Verify the file is not committed**:

   ```bash
   git status
   git log --all --full-history -- path/to/sensitive/file
   ```

3. **If already committed**, remove from history:

   ```bash
   git filter-branch --force --index-filter \
     'git rm --cached --ignore-unmatch path/to/sensitive/file' \
     --prune-empty --tag-name-filter cat -- --all
   ```

4. **Rotate any exposed credentials**:

   - API keys
   - Access tokens
   - Passwords
   - Certificates

5. **Add to `.gitignore`** to prevent future commits:
   ```
   .env
   *.key
   *.pem
   ```

## Testing Locally

You can test the security scan locally before pushing:

```bash
# List files that will be included in the package
npx vsce ls

# Package the extension and check
npx vsce package
node scripts/check-package.mjs ctrl-q-qvd-viewer-X.Y.Z.vsix
```

The script uses `unzip`, which macOS and most Linux systems have.

## Customizing the Scan

If you need to add more patterns or exclude certain files from the scan, edit the `SENSITIVE_PATTERNS` array in `scripts/check-package.mjs`, and add an example to `test/checkPackage.test.js`.

## Best Practices

1. **Never commit sensitive files** to the repository
2. **Use `.gitignore`** for local sensitive files
3. **Use `.vscodeignore`** to exclude from extension package
4. **Use secrets management** for credentials (GitHub Secrets, environment variables)
5. **Rotate credentials** if they've been exposed
6. **Review package contents** regularly using `npx vsce ls`

## Related Documentation

- [Publishing Extensions](PUBLISHING.md)
- [CI/CD Pipeline](CI_CD.md)
- [VS Code Extension Guidelines](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#advanced-usage)
