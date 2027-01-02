# CI/CD Setup Guide

This document explains the CI/CD setup for the Ctrl-Q QVD Viewer extension.

## Overview

The project uses GitHub Actions for:

- ✅ Automated testing and linting
- ✅ Version management with Release Please
- ✅ Extension packaging
- ✅ Publishing to VS Code Marketplace
- ✅ SBOM (Software Bill of Materials) generation

## Workflows

### 1. Checks (`.github/workflows/checks.yaml`)

What every pull request and every push to `main` goes through. It doesn't start by itself: the two
workflows below call it, and say which systems to test on.

**Jobs:**

1. **test**: Builds the extension, runs ESLint, the unit tests and the tests in VS Code
2. **package**: Builds what a release publishes
   - Packages the extension (`.vsix` file) with the repository's own vsce
   - Checks the package with `scripts/check-package.mjs`: no file that looks like a secret, the extension's own files in it, and a warning above 50 MB. See [SECURITY_SCANNING.md](SECURITY_SCANNING.md)
   - Generates an SPDX SBOM
   - Keeps both for 30 days as the run's artifacts, `vsix` and `sbom`. The `vsix` of a pull request can be installed to try the change out

### 2. Main CI/CD Workflow (`.github/workflows/ci.yaml`)

Triggers on:

- Push to `main` branch
- Manual workflow dispatch, which runs the checks only

**Jobs:**

1. **checks**: The checks above, on Linux

2. **release-please**: Runs on pushes to `main`, after the checks pass

   - Creates/updates release PR
   - Bumps version based on conventional commits
   - Updates CHANGELOG.md
   - Creates GitHub release when PR is merged

3. **publish**: Runs when a release is created. It builds nothing: it takes the package and the SBOM that the checks job built from the same commit
   - Uploads both to the GitHub release
   - Publishes that same `.vsix` file to VS Code Marketplace with Trusted Publishing (no stored token)
   - Optionally publishes to Open VSX

### 3. PR Validation Workflow (`.github/workflows/pr-validation.yaml`)

Triggers on pull request events, and runs the checks above on Linux and Windows. A new push to the
pull request stops the run of the one before.

### 4. VS Code Minimum Workflow (`.github/workflows/vscode-minimum.yaml`)

Runs on the first day of each quarter, and by hand. It compares the minimum VS Code version,
`engines.vscode`, with the support window, the newest VS Code release that is at least 12 months
old, and opens an issue when the minimum is due to move. See [VSCODE_SUPPORT.md](VSCODE_SUPPORT.md).

## Release Please Configuration

### Conventional Commits

The project uses [Conventional Commits](https://www.conventionalcommits.org/) for version management:

```bash
# Patch version (0.0.X)
fix: resolve pagination bug

# Minor version (0.X.0)
feat: add export to CSV functionality

# Major version (X.0.0)
feat!: redesign extension API

BREAKING CHANGE: Configuration format changed
```

### Configuration Files

**`release-please-config.json`**: Main configuration

- Release type: node
- Package name: ctrl-q-qvd-viewer
- Changelog sections and formatting
- Version bump rules

**`.release-please-manifest.json`**: Version tracking

- Tracks current version
- Updated automatically by Release Please

## Setting Up CI/CD

### Step 1: Repository Settings

No special configuration needed - the workflows use `GITHUB_TOKEN` automatically.

### Step 2: Configure Marketplace Publishing

See [PUBLISHING.md](./PUBLISHING.md) for detailed instructions:

1. Sign in to the Marketplace with an account that is a member of the Ptarmigan Labs publisher
2. Create a Trusted Publishing policy for this repository and `ci.yaml`

### Step 3: Optional - Open VSX Publishing

1. Create account at https://open-vsx.org/
2. Generate access token
3. Add `OPEN_VSX_TOKEN` to GitHub secrets
4. Uncomment Open VSX steps in `ci.yaml`

## How Releases Work

### Automatic Release Process

1. **Developer makes changes** using conventional commits:

   ```bash
   git commit -m "feat: add dark theme support"
   git push origin feature-branch
   ```

2. **Create PR and merge** to main:

   - PR validation runs automatically
   - Code is reviewed and merged

3. **Release Please creates release PR**:

   - Analyzes commits since last release
   - Determines version bump (patch/minor/major)
   - Updates `package.json` version
   - Generates/updates `CHANGELOG.md`
   - Creates PR titled "chore: release X.Y.Z"

4. **Review and merge release PR**:

   - Review changelog entries
   - Merge the PR

5. **Automated publishing**:
   - The merge commit is tested, and its package (.vsix) and SBOM are built
   - GitHub release is created with tag
   - The package and the SBOM are attached to the release
   - The same package is published to VS Code Marketplace

If the `publish` job fails, run it again with "Re-run failed jobs" on the run's page. It takes the
same package again, for the 30 days the run keeps it. Don't re-run all jobs: Release Please finds the
release already made, and the `publish` job is skipped.

## Monitoring CI/CD

### GitHub Actions

View workflow runs:

- Repository → Actions tab
- See status of all workflows
- View logs for debugging

### Release Status

Check release status:

- Repository → Releases
- See all versions and assets
- Download VSIX files

### Marketplace Status

After publishing:

- [Your extension page](https://marketplace.visualstudio.com/items?itemName=ptarmiganlabs.ctrl-q-qvd-viewer)
- Downloads and ratings
- User reviews and Q&A

## Workflow Badges

Add these to your README.md:

```markdown
[![CI/CD](https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer/actions/workflows/ci.yaml/badge.svg)](https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer/actions/workflows/ci.yaml)
[![PR Validation](https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer/actions/workflows/pr-validation.yaml/badge.svg)](https://github.com/ptarmiganlabs/ctrl-q-qvd-viewer/actions/workflows/pr-validation.yaml)
```

## Troubleshooting

### Build Failures

**Tests fail on CI but pass locally:**

- Check Node.js version matches (22.x)
- Ensure all dependencies are in package.json
- Check for environment-specific issues

**Linting errors:**

- Run `npm run lint` locally first
- Fix issues before pushing
- Consider auto-formatting on commit

### Release Issues

**Release Please not creating PR:**

- Check commit message format
- Ensure commits follow conventional commits
- Verify you're on main branch
- May need at least one feature/fix commit

**Version not bumping correctly:**

- Review commit types (feat vs fix)
- Check for breaking change markers
- See release-please-config.json for rules

**Publishing fails:**

- Check the Trusted Publishing policy matches this repository and `ci.yaml`
- Check the `publish` job has the `id-token: write` permission
- Ensure publisher account exists
- Review marketplace guidelines

### SBOM Generation

**The "Generate SBOM" step fails:**

- Check that the version and the checksum of sbom-tool in `checks.yaml` belong together: the release page of [sbom-tool](https://github.com/microsoft/sbom-tool/releases) shows the checksum of `sbom-tool-linux-x64`
- Dependabot doesn't update sbom-tool, so a new version is set by hand

## Security Best Practices

### Secrets Management

- Never commit secrets or tokens
- Rotate PATs regularly (every 90 days)
- Use minimal required permissions
- Store all secrets in GitHub Secrets

### Dependency Security

- Dependabot opens version updates every week, as set in `.github/dependabot.yml`, and security updates when an advisory affects a dependency
- Merge Dependabot's PRs with a merge commit that has an empty body: `gh pr merge <number> --merge --body ""`. The body is otherwise the PR's title, which is a Conventional Commits subject, so the changelog would list the update twice. Don't use GitHub's rebase merge, which leaves unsigned commits on `main`
- If a Dependabot PR's commit is older than the last release, comment `@dependabot rebase` on the PR and wait for its checks before you merge it. release-please doesn't read commits older than the last release, so the changelog would leave the update out
- Review and merge security updates
- Keep Node.js version current
- Monitor SBOM for vulnerabilities

## Customization

### Adding New Jobs

Edit `.github/workflows/ci.yaml`:

```yaml
my-custom-job:
  runs-on: ubuntu-latest
  needs: checks # Run after the checks pass
  steps:
    # Actions are pinned to a commit, with the version in a comment. A tag is refused
    - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
    - name: My custom step
      run: echo "Custom logic here"
```

### Changing Release Rules

Edit `release-please-config.json`:

```json
{
  "packages": {
    ".": {
      "release-type": "node",
      "bump-minor-pre-major": false, // Change version bump rules
      "bump-patch-for-minor-pre-major": false
    }
  }
}
```

### Adding Changelog Sections

Edit `release-please-config.json`:

```json
{
  "changelog-sections": [
    {
      "type": "security",
      "section": "Security Fixes",
      "hidden": false
    }
  ]
}
```

## Resources

- [GitHub Actions Documentation](https://docs.github.com/en/actions)
- [Release Please Documentation](https://github.com/googleapis/release-please)
- [VS Code Extension API](https://code.visualstudio.com/api)
- [Conventional Commits Specification](https://www.conventionalcommits.org/)
- [Semantic Versioning](https://semver.org/)
