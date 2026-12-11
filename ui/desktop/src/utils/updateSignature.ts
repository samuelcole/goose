import { execFile } from 'child_process';
import * as path from 'path';
import { compareVersions, validateStrict } from 'compare-versions';

export interface CommandResult {
  code: number;
  output: string;
}

export type RunCommand = (command: string, args: string[]) => Promise<CommandResult>;

const CODESIGN = '/usr/bin/codesign';
const SPCTL = '/usr/sbin/spctl';
const PLUTIL = '/usr/bin/plutil';

function runCapturingOutput(command: string, args: string[]): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    execFile(command, args, (error, stdout, stderr) => {
      if (error && typeof error.code !== 'number') {
        reject(error);
        return;
      }
      resolve({ code: error ? Number(error.code) : 0, output: `${stdout}${stderr}` });
    });
  });
}

async function teamIdentifier(appPath: string, run: RunCommand): Promise<string | null> {
  const { code, output } = await run(CODESIGN, ['-dv', '--verbose=2', appPath]);
  if (code !== 0) {
    return null;
  }
  const team = output.match(/^TeamIdentifier=(.+)$/m)?.[1].trim();
  return team && team !== 'not set' ? team : null;
}

// The updater clears the quarantine flag on what it installs, so Gatekeeper never sees the new
// copy at launch. This check stands in for it: the update must be intact, signed by the same
// Developer ID team as the running app, and accepted by Gatekeeper. A running app without a
// team (ad hoc or a dev build) has nothing to compare with, so it installs nothing.
export async function verifyUpdateSignature(
  payloadPath: string,
  runningAppPath: string,
  run: RunCommand = runCapturingOutput
): Promise<void> {
  const expectedTeam = await teamIdentifier(runningAppPath, run);
  if (!expectedTeam) {
    throw new Error(
      `the running app at ${runningAppPath} has no Developer ID team to check the update against`
    );
  }

  const integrity = await run(CODESIGN, ['--verify', '--deep', '--strict', payloadPath]);
  if (integrity.code !== 0) {
    throw new Error(`codesign rejected the update: ${integrity.output.trim()}`);
  }

  const updateTeam = await teamIdentifier(payloadPath, run);
  if (updateTeam !== expectedTeam) {
    throw new Error(
      `the update is signed by team ${updateTeam ?? '(none)'}, but the running app by ${expectedTeam}`
    );
  }

  const gatekeeper = await run(SPCTL, ['--assess', '--type', 'execute', payloadPath]);
  if (gatekeeper.code !== 0) {
    throw new Error(`Gatekeeper rejected the update: ${gatekeeper.output.trim()}`);
  }
}

// The version the updater advertised comes from the release, which anyone who can publish to it
// controls. Only the signed bundle's own version is trustworthy, so an older but genuinely signed
// build can't be installed as the latest. Call this after verifyUpdateSignature, which seals
// Info.plist.
export async function verifyUpdateVersion(
  payloadPath: string,
  advertisedVersion: string,
  runningVersion: string,
  run: RunCommand = runCapturingOutput
): Promise<void> {
  const infoPlist = path.join(payloadPath, 'Contents', 'Info.plist');
  const { code, output } = await run(PLUTIL, [
    '-extract',
    'CFBundleShortVersionString',
    'raw',
    '-o',
    '-',
    infoPlist,
  ]);
  const bundleVersion = output.trim();
  if (code !== 0 || !validateStrict(bundleVersion)) {
    throw new Error(`the update has no readable version: ${bundleVersion}`);
  }
  if (bundleVersion !== advertisedVersion) {
    throw new Error(`the update is version ${bundleVersion}, but ${advertisedVersion} was offered`);
  }
  if (!validateStrict(runningVersion) || compareVersions(bundleVersion, runningVersion) <= 0) {
    throw new Error(
      `the update's version ${bundleVersion} is not newer than the running app's ${runningVersion}`
    );
  }
}
