# Automatic Updates Guide (GitHub Releases)

Leagutility has a built-in signed updater powered by Tauri v2 and GitHub Releases. Your **Riot API key**, **Discord webhook**, and **signing private key** never appear in your public GitHub repository.

## Why a Public Repo Is Safe
- **Riot API key**: Lives only in `%APPDATA%\Leagutility\.env` on your own PC (`.env*` is ignored by Git).
- **Discord webhook**: Lives only in your local app storage on your PC.
- **Signing private key**: Stored only inside GitHub's encrypted **Actions Secrets**. Only the harmless **public verification key** is embedded in the compiled installer so Leagutility can prove updates came from you.

---

## One-Time Setup (5 Minutes)

### 1. Generate a signing keypair on your PC
Open PowerShell and run:
```powershell
npx --yes @tauri-apps/cli@2 signer generate -w "$env:USERPROFILE\.tauri\leagutility.key"
```
This creates two files:
- `leagutility.key` (**private** — never commit or share this)
- `leagutility.key.pub` (**public** — safe to put in GitHub Variables)

*(Press Enter twice if you don't want a key password, or pick one and save it in step 2.)*

### 2. Add the keys to your GitHub Repository
On GitHub, open your **public** repository → **Settings → Secrets and variables → Actions**:

1. Under **Secrets → New repository secret**:
   - Name: `TAURI_SIGNING_PRIVATE_KEY`
   - Value: paste the **entire contents** of `leagutility.key`
   - *(Optional, only if you set a password)* Name: `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, Value: your password

2. Under **Variables → New repository variable**:
   - Name: `TAURI_UPDATER_PUBLIC_KEY`
   - Value: paste the **entire contents** of `leagutility.key.pub`

### 3. Publish your first auto-updating release
Run these two commands inside your project folder:
```powershell
git tag v1.0.1
git push origin v1.0.1
```
GitHub Actions automatically builds the Windows installer, signs it, generates `latest.json`, and publishes a **Release**. Install that release once from the **Releases** tab—every future update will appear automatically inside Leagutility!

---

## How to Push Future Updates
Whenever you make changes and push them to GitHub:
1. Create a higher version tag (for example `v1.0.2`):
   ```powershell
   git tag v1.0.2
   git push origin v1.0.2
   ```
2. Wait ~5 minutes for GitHub Actions to publish the release.
3. Installed copies of Leagutility automatically spot the update on launch (or when clicking **Check for Updates** in **Settings → Desktop & Hotkeys**) and show an **Update & Restart** button.
