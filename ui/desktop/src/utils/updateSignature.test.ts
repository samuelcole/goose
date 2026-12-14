import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CommandResult,
  RunCommand,
  verifyUpdateSignature,
  verifyUpdateVersion,
} from './updateSignature';

const RUNNING = '/Applications/Skink.app';
const PAYLOAD = '/tmp/goose-update-x/extracted/Skink.app';

function signedBy(team: string | null): CommandResult {
  return {
    code: 0,
    output: `Executable=x\nAuthority=Developer ID Application\nTeamIdentifier=${team ?? 'not set'}\n`,
  };
}

interface FakeTools {
  runningApp?: CommandResult;
  payload?: CommandResult;
  verify?: CommandResult;
  gatekeeper?: CommandResult;
}

function fakeTools(tools: FakeTools = {}) {
  const calls: Array<{ command: string; args: string[] }> = [];
  const run: RunCommand = async (command, args) => {
    calls.push({ command, args });
    const target = args[args.length - 1];
    if (command === '/usr/bin/codesign' && args[0] === '-dv') {
      return target === RUNNING
        ? (tools.runningApp ?? signedBy('249EBRA29N'))
        : (tools.payload ?? signedBy('249EBRA29N'));
    }
    if (command === '/usr/bin/codesign' && args[0] === '--verify') {
      return tools.verify ?? { code: 0, output: '' };
    }
    if (command === '/usr/sbin/spctl') {
      return tools.gatekeeper ?? { code: 0, output: '' };
    }
    throw new Error(`unexpected command ${command} ${args.join(' ')}`);
  };
  return { run, calls };
}

describe('verifyUpdateSignature', () => {
  it('accepts an update signed by the running app’s team that Gatekeeper accepts', async () => {
    const { run, calls } = fakeTools();

    await expect(verifyUpdateSignature(PAYLOAD, RUNNING, run)).resolves.toBeUndefined();

    expect(calls).toContainEqual({
      command: '/usr/bin/codesign',
      args: ['--verify', '--deep', '--strict', PAYLOAD],
    });
    expect(calls).toContainEqual({
      command: '/usr/sbin/spctl',
      args: ['--assess', '--type', 'execute', PAYLOAD],
    });
  });

  it('refuses everything when the running app has no Developer ID team', async () => {
    const { run } = fakeTools({ runningApp: signedBy(null), payload: signedBy(null) });
    await expect(verifyUpdateSignature(PAYLOAD, RUNNING, run)).rejects.toThrow(/running app/);
  });

  it('refuses everything when the running app is not signed at all', async () => {
    const { run } = fakeTools({
      runningApp: { code: 1, output: 'code object is not signed at all' },
    });
    await expect(verifyUpdateSignature(PAYLOAD, RUNNING, run)).rejects.toThrow(/running app/);
  });

  it('refuses an update whose signature does not verify', async () => {
    const { run } = fakeTools({
      verify: { code: 1, output: 'a sealed resource is missing or invalid' },
    });
    await expect(verifyUpdateSignature(PAYLOAD, RUNNING, run)).rejects.toThrow(
      /sealed resource is missing/
    );
  });

  it('refuses an update signed by a different team', async () => {
    const { run } = fakeTools({ payload: signedBy('ABCDE12345') });
    await expect(verifyUpdateSignature(PAYLOAD, RUNNING, run)).rejects.toThrow(
      /ABCDE12345.*249EBRA29N/
    );
  });

  it('refuses an ad hoc signed update', async () => {
    const { run } = fakeTools({ payload: signedBy(null) });
    await expect(verifyUpdateSignature(PAYLOAD, RUNNING, run)).rejects.toThrow(/249EBRA29N/);
  });

  it('refuses an update Gatekeeper rejects', async () => {
    const { run } = fakeTools({ gatekeeper: { code: 3, output: `${PAYLOAD}: rejected` } });
    await expect(verifyUpdateSignature(PAYLOAD, RUNNING, run)).rejects.toThrow(/Gatekeeper/);
  });
});

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

function realRun(command: string, args: string[]): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(command, args, (error, stdout, stderr) => {
      resolve({ code: error ? Number(error.code) : 0, output: `${stdout}${stderr}` });
    });
  });
}

async function makeBundle(root: string, executable: 'mach-o' | 'script'): Promise<string> {
  const bundle = path.join(root, 'Goose.app');
  const macOsDir = path.join(bundle, 'Contents', 'MacOS');
  await fs.mkdir(macOsDir, { recursive: true });
  await fs.writeFile(
    path.join(bundle, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Goose</string>
<key>CFBundleIdentifier</key><string>dev.goose.signature.test</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
`
  );
  const exe = path.join(macOsDir, 'Goose');
  if (executable === 'mach-o') {
    await fs.copyFile('/usr/bin/true', exe);
    await fs.chmod(exe, 0o755);
    const signed = await realRun('/usr/bin/codesign', ['-f', '-s', '-', bundle]);
    if (signed.code !== 0) {
      throw new Error(`ad hoc signing failed: ${signed.output}`);
    }
  } else {
    await fs.writeFile(exe, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  }
  return bundle;
}

// Real codesign and spctl, with only the running app's team faked: a test can't sign with a
// Developer ID, but everything about the downloaded payload goes through the real tools.
function realToolsWithRunningTeam(runningApp: string, team: string): RunCommand {
  return async (command, args) =>
    command === '/usr/bin/codesign' && args[0] === '-dv' && args[args.length - 1] === runningApp
      ? signedBy(team)
      : realRun(command, args);
}

describe.skipIf(process.platform !== 'darwin')('verifyUpdateSignature with real tools', () => {
  async function workspace() {
    const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'goose-sig-test-'));
    tempDirs.push(dir);
    const running = await makeBundle(path.join(dir, 'running'), 'mach-o');
    return { dir, running };
  }

  it('refuses any update when the running app is only ad hoc signed', async () => {
    const { dir, running } = await workspace();
    const payload = await makeBundle(path.join(dir, 'payload'), 'mach-o');
    await expect(verifyUpdateSignature(payload, running, realRun)).rejects.toThrow(/running app/);
  });

  it('refuses an unsigned update', async () => {
    const { dir, running } = await workspace();
    const payload = await makeBundle(path.join(dir, 'payload'), 'script');
    await expect(
      verifyUpdateSignature(payload, running, realToolsWithRunningTeam(running, '249EBRA29N'))
    ).rejects.toThrow();
  });

  it('refuses an update changed after it was signed', async () => {
    const { dir, running } = await workspace();
    const payload = await makeBundle(path.join(dir, 'payload'), 'mach-o');
    await fs.writeFile(path.join(payload, 'Contents', 'MacOS', 'extra'), 'added later');
    await expect(
      verifyUpdateSignature(payload, running, realToolsWithRunningTeam(running, '249EBRA29N'))
    ).rejects.toThrow(/sealed resource/);
  });

  it('refuses a validly ad hoc signed update because it carries no team', async () => {
    const { dir, running } = await workspace();
    const payload = await makeBundle(path.join(dir, 'payload'), 'mach-o');
    await expect(
      verifyUpdateSignature(payload, running, realToolsWithRunningTeam(running, '249EBRA29N'))
    ).rejects.toThrow(/249EBRA29N/);
  });
});

describe('verifyUpdateVersion', () => {
  function plutil(result: CommandResult) {
    const calls: Array<{ command: string; args: string[] }> = [];
    const run: RunCommand = async (command, args) => {
      calls.push({ command, args });
      return result;
    };
    return { run, calls };
  }

  it('reads the signed bundle’s own version and accepts a newer, advertised one', async () => {
    const { run, calls } = plutil({ code: 0, output: '1.62.0\n' });

    await expect(verifyUpdateVersion(PAYLOAD, '1.62.0', '1.61.0', run)).resolves.toBeUndefined();

    expect(calls).toEqual([
      {
        command: '/usr/bin/plutil',
        args: [
          '-extract',
          'CFBundleShortVersionString',
          'raw',
          '-o',
          '-',
          path.join(PAYLOAD, 'Contents', 'Info.plist'),
        ],
      },
    ]);
  });

  it('refuses when plutil cannot read the version', async () => {
    const { run } = plutil({ code: 1, output: 'No value at that key path or invalid key path' });

    await expect(verifyUpdateVersion(PAYLOAD, '1.62.0', '1.61.0', run)).rejects.toThrow(
      /no readable version/
    );
  });

  it('refuses when the running app’s version cannot be compared', async () => {
    const { run } = plutil({ code: 0, output: '1.62.0\n' });

    await expect(verifyUpdateVersion(PAYLOAD, '1.62.0', 'dev', run)).rejects.toThrow(/not newer/);
  });

  it('refuses a bundle version that differs from the advertised one only by a v prefix', async () => {
    const { run } = plutil({ code: 0, output: '1.62.0\n' });

    await expect(verifyUpdateVersion(PAYLOAD, 'v1.62.0', '1.61.0', run)).rejects.toThrow(
      /was offered/
    );
  });

  // SKK-193: nightlies moved from goose's own version plus a timestamp to the build's UTC date.
  it('accepts a date-versioned update over a running app still on the old goose-based scheme', async () => {
    const { run } = plutil({ code: 0, output: '2026.1212.435\n' });

    await expect(
      verifyUpdateVersion(PAYLOAD, '2026.1212.435', '1.63.0-nightly.202612120400', run)
    ).resolves.toBeUndefined();
  });

  it('accepts a later same-day build over an earlier one', async () => {
    const { run } = plutil({ code: 0, output: '2026.1212.900\n' });

    await expect(
      verifyUpdateVersion(PAYLOAD, '2026.1212.900', '2026.1212.435', run)
    ).resolves.toBeUndefined();
  });

  it('refuses an earlier same-day build offered over a later one', async () => {
    const { run } = plutil({ code: 0, output: '2026.1212.5\n' });

    await expect(verifyUpdateVersion(PAYLOAD, '2026.1212.5', '2026.1212.435', run)).rejects.toThrow(
      /not newer/
    );
  });
});
