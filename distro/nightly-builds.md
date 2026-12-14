# Nightly builds

Every evening, Skink's one GitHub workflow ([`skink-nightly.yml`](../.github/workflows/skink-nightly.yml)) builds `Skink.app` from `skink` and publishes it on the fork's rolling **`nightly`** prerelease:

<https://github.com/samuelcole/goose/releases/tag/nightly>

That link is the one to share. Coworkers download `Skink.zip`, open it, and drag Skink into Applications. The release notes walk them through anything macOS asks for.

## When it runs

- Scheduled for 23:17 UTC every day (6:17pm Eastern in winter, 7:17pm in summer), but on this fork GitHub delivers it hours late: the Dec 12 and Dec 13 runs started around 10–11am UTC the next morning, and the Dec 11 run never started. That's accepted. A build around 5–6am Eastern picks up the merges from a late evening. A scheduled run is never guaranteed, so run the workflow by hand if you need a nightly sooner. It skips the build when `skink` hasn't changed since the last nightly; the `nightly` tag records the commit it was built from.
- The build needs a hosted macOS arm64 runner (`macos-latest`). When GitHub is short of them, the job waits about 15 minutes and is cancelled with "The job was not acquired by Runner of type hosted": no code ran, so wait it out and run it again later, or let the next scheduled run pick it up.
- On demand: **Actions → Skink nightly → Run workflow**, with **force** to rebuild an unchanged `skink`.
- On a pull request into `skink` that changes the workflow, `forge.config.ts`, `package.json` or the update feed: it builds and launch-tests the app but publishes nothing.
- GitHub runs scheduled workflows only from the repository's default branch, so the workflow has to be on that branch for the schedule to fire.

It builds for Apple silicon only, with macOS 13 or later.

## What a nightly contains

- `Skink.zip`: the app, including the fork's `goose` built from the same commit.
- `mac-update-requirements.json`: the version and minimum macOS, which the updater checks before offering an update.
- The release title is the version: the build's UTC date, `YYYY.MMDD.HHMM` with the last two parts stripped of leading zeros so it parses as semver ([`scripts/nightly-version.sh`](../scripts/nightly-version.sh)), for example `2026.1212.435` for a build at 04:35 UTC on December 12, 2026. Two builds on the same day still sort in order, since the time is the patch number. The tag never moves to a new name, so the updater reads the version from the title. The workflow changes the title only after the new assets are uploaded, and the release notes repeat the version, so the build date is visible on the release itself even when GitHub's own "published" date doesn't move (the workflow reuses one release and replaces its assets).
- This is Skink's own version, not goose's: the nightly workflow no longer touches `Cargo.toml`, so the `goose` it bundles keeps reporting whatever version is checked in at that commit (SKK-193). Nothing was found that compares goose's reported version for compatibility, so this is a pure decoupling, not a workaround for one.

Releases on the fork are public. The release notes say which commit was built and how to install it, and nothing else.

## Updates

Skink's updater checks the `nightly` release, never upstream goose, whose releases would replace Skink with stock goose and drop consumer mode. The feed is set in [`ui/desktop/src/skinkUpdateFeed.ts`](../ui/desktop/src/skinkUpdateFeed.ts).

- The native updater (Squirrel.Mac) looks for `latest-mac.yml` on the release. Nightlies don't publish one, so it falls back to goose's GitHub updater, which downloads `Skink.zip`, swaps the app in place and relaunches.
- Before the swap, the fallback checks the downloaded app ([`updateSignature.ts`](../ui/desktop/src/utils/updateSignature.ts)): `codesign` must verify it, its Developer ID team must match the running app's, Gatekeeper (`spctl`) must accept it as notarized, and the version in its own `Info.plist` must be the one the release advertised and newer than the running app's. The release's title is never trusted on its own, so an older, genuinely signed build can't be installed as the latest. Anything else is refused, the reason is logged, and the user sees "This update couldn't be verified." The installed app is left alone. Only after those checks pass does it clear the quarantine flag on the new copy.
- The team comes from the running app, not from a fixed ID. So an ad hoc signed build (one made without the signing secrets, or a dev build) never updates itself. Installs from before nightlies were signed have to download the signed build once by hand.

## Signing

The workflow signs and notarizes when the signing secrets are present. Without them, it signs the app ad hoc, so macOS asks coworkers to click **Open Anyway** once in System Settings → Privacy & Security. The release notes then explain that step.

### Setting up a Developer ID

This takes the Apple Developer Program's Account Holder, and about fifteen minutes. Gatekeeper shows the account's name as the developer.

1. **Create the certificate.** On a Mac, open Keychain Access → Certificate Assistant → *Request a Certificate From a Certificate Authority*, and save the request to disk. At [developer.apple.com → Certificates](https://developer.apple.com/account/resources/certificates/add), choose **Developer ID Application** (profile type G2 Sub-CA), upload the request, and download the certificate. Double-click it to add it to the login keychain.
2. **Export it.** In Keychain Access, under *My Certificates*, select **Developer ID Application: <name> (<team ID>)** together with its private key, then *Export* as a `.p12` with a strong password.
3. **Make an app-specific password** for notarization at [account.apple.com](https://account.apple.com) → Sign-In and Security → App-Specific Passwords.
4. **Add the repository secrets** on `samuelcole/goose` (Settings → Secrets and variables → Actions), or with `gh secret set --repo samuelcole/goose <NAME>`:

   | Secret | Value |
   | --- | --- |
   | `APPLE_CERTIFICATE_BASE64` | `base64 -i DeveloperID.p12` |
   | `APPLE_CERTIFICATE_PASSWORD` | the `.p12` password |
   | `APPLE_ID` | the Apple Account email |
   | `APPLE_ID_PASSWORD` | the app-specific password |
   | `APPLE_TEAM_ID` | the 10-character team ID, shown in the certificate's name |

5. **Run the workflow with force**, and check that its *Verify the bundle* step shows `spctl` accepting the app as *Notarized Developer ID*.

Delete the exported `.p12` and the request file afterwards. The certificate stays in the login keychain.
