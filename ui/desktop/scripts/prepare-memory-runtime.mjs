#!/usr/bin/env node
// Builds `src/skink-memory-runtime/`: a self-contained uv project the packaged
// app ships so it can run skink-memory without the end user installing
// Python, uv or git. See distro/memory/pyproject.toml for the HEAMS source
// pins this script reads instead of hardcoding.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const UV_VERSION = '0.13.12';

const UV_TARGETS = {
  arm64: {
    target: 'aarch64-apple-darwin',
    sha256: 'd905e1a64548255c3ed1235fc933e5f7d0d5b7351d2b458c715d47577fe1412c',
  },
  x64: {
    target: 'x86_64-apple-darwin',
    sha256: 'ed4e96c5b2c69dc1d3f0866ad5e3b659eeb6bd3e0f2dcf60b7c7d8fa39e77e72',
  },
};

const WRAPPER_PACKAGE_NAME = 'skink-memory-runtime';
const DEV_DEPENDENCY_GROUP = 'dev';

export function resolveUvTarget(arch) {
  const target = UV_TARGETS[arch];
  if (!target) {
    throw new Error(`Unsupported arch for the pinned uv download: ${arch}`);
  }
  return {
    target: target.target,
    sha256: target.sha256,
    url: `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-${target.target}.tar.gz`,
  };
}

export function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

// Parses the single-line inline tables under `[tool.uv.sources]` in a
// pyproject.toml, e.g. `heams = { git = "...", rev = "...", subdirectory = "..." }`.
export function parseUvSources(pyprojectText) {
  const sectionMatch = pyprojectText.match(/\[tool\.uv\.sources\]\n([\s\S]*?)(?=\n\[|$)/);
  if (!sectionMatch) {
    return {};
  }

  const sources = {};
  for (const line of sectionMatch[1].split('\n')) {
    const entryMatch = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*\{(.*)\}\s*$/);
    if (!entryMatch) {
      continue;
    }
    const [, name, inner] = entryMatch;
    const entry = {};
    for (const kv of inner.matchAll(/([A-Za-z0-9_.-]+)\s*=\s*"([^"]*)"/g)) {
      entry[kv[1]] = kv[2];
    }
    sources[name] = entry;
  }
  return sources;
}

function collectInlineTableNames(lines, startIndex) {
  const names = [];
  let i = startIndex;
  while (i < lines.length && lines[i].trim() !== ']') {
    const nameMatch = lines[i].match(/name\s*=\s*"([^"]+)"/);
    if (nameMatch) {
      names.push(nameMatch[1]);
    }
    i++;
  }
  return { names, nextIndex: i + 1 };
}

// Parses the `[[package]]` tables of a uv.lock into {name, version, isRoot,
// dependencies, devDependencies}. Only the fields the comparison below needs.
export function parseLockPackages(lockText) {
  const lines = lockText.split('\n');
  const packages = [];
  let current = null;
  let inDevDependenciesTable = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed === '[[package]]') {
      current = { name: null, version: null, isRoot: false, dependencies: [], devDependencies: [] };
      packages.push(current);
      inDevDependenciesTable = false;
      continue;
    }

    if (!current) {
      continue;
    }

    if (trimmed.startsWith('[') && trimmed !== '[package.dev-dependencies]') {
      inDevDependenciesTable = false;
    }

    const nameMatch = line.match(/^name = "(.*)"$/);
    if (nameMatch) {
      current.name = nameMatch[1];
      continue;
    }

    const versionMatch = line.match(/^version = "(.*)"$/);
    if (versionMatch) {
      current.version = versionMatch[1];
      continue;
    }

    if (/^source = \{.*editable\s*=\s*"\."/.test(line)) {
      current.isRoot = true;
      continue;
    }

    if (trimmed === 'dependencies = [') {
      const { names, nextIndex } = collectInlineTableNames(lines, i + 1);
      current.dependencies.push(...names);
      i = nextIndex - 1;
      continue;
    }

    if (trimmed === '[package.dev-dependencies]') {
      inDevDependenciesTable = true;
      continue;
    }

    if (inDevDependenciesTable && trimmed === `${DEV_DEPENDENCY_GROUP} = [`) {
      const { names, nextIndex } = collectInlineTableNames(lines, i + 1);
      current.devDependencies.push(...names);
      i = nextIndex - 1;
      continue;
    }
  }

  return packages;
}

function reachableNames(packages, rootNames) {
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));
  const reachable = new Set();
  const queue = [...rootNames];
  while (queue.length > 0) {
    const name = queue.pop();
    if (reachable.has(name)) {
      continue;
    }
    reachable.add(name);
    const pkg = byName.get(name);
    if (pkg) {
      queue.push(...pkg.dependencies);
    }
  }
  return reachable;
}

// Packages reachable only from the `dev` dependency group, never from the
// root package's own dependencies: pytest, pytest-asyncio and transitive
// deps used by nothing else.
export function computeDevOnlyNames(packages) {
  const root = packages.find((pkg) => pkg.isRoot);
  if (!root) {
    return new Set();
  }
  const mainReachable = reachableNames(packages, root.dependencies);
  const devReachable = reachableNames(packages, root.devDependencies);
  const devOnly = new Set();
  for (const name of devReachable) {
    if (!mainReachable.has(name)) {
      devOnly.add(name);
    }
  }
  return devOnly;
}

// Compares a generated lock against the base lock in distro/memory/uv.lock.
// Every package the new lock carries (other than the wrapper project itself)
// must match the base lock's version, and every non-dev package of the base
// lock must be present. Dev-only packages (pytest, pytest-asyncio and deps
// used only by them) may be absent from the new lock. Returns a list of
// human-readable differences; empty means the locks agree.
export function diffLockVersions(baseLockText, newLockText, wrapperName = WRAPPER_PACKAGE_NAME) {
  const basePackages = parseLockPackages(baseLockText);
  const newPackages = parseLockPackages(newLockText);
  const devOnly = computeDevOnlyNames(basePackages);

  const baseVersionByName = new Map(basePackages.map((pkg) => [pkg.name, pkg.version]));
  const newVersionByName = new Map(
    newPackages.filter((pkg) => pkg.name !== wrapperName).map((pkg) => [pkg.name, pkg.version])
  );

  const allNames = new Set([...baseVersionByName.keys(), ...newVersionByName.keys()]);
  const differences = [];

  for (const name of allNames) {
    const inBase = baseVersionByName.has(name);
    const inNew = newVersionByName.has(name);

    if (inBase && inNew) {
      const baseVersion = baseVersionByName.get(name);
      const newVersion = newVersionByName.get(name);
      if (baseVersion !== newVersion) {
        differences.push(`${name}: base has ${baseVersion}, new lock has ${newVersion}`);
      }
    } else if (inBase && !inNew) {
      if (!devOnly.has(name)) {
        differences.push(
          `${name}: missing from the new lock (base has ${baseVersionByName.get(name)})`
        );
      }
    } else if (!inBase && inNew) {
      differences.push(
        `${name}: in the new lock at ${newVersionByName.get(name)} but not in the base lock`
      );
    }
  }

  return differences.sort();
}

// Generates the wrapper pyproject.toml that depends on the four prebuilt
// wheels by their actual (version-bearing) filenames.
export function generateWrapperPyproject(wheelFilenames) {
  const names = ['skink-memory', 'heams', 'heams-memory-milamem', 'heams-memory-example'];
  for (const name of names) {
    if (!wheelFilenames[name]) {
      throw new Error(`Missing wheel filename for ${name}`);
    }
  }

  const dependencies = names.map((name) => `"${name}"`).join(', ');
  const sources = names
    .map((name) => `${name} = { path = "wheels/${wheelFilenames[name]}" }`)
    .join('\n');

  return `[project]
name = "${WRAPPER_PACKAGE_NAME}"
version = "0.1.0"
requires-python = ">=3.12.6,<3.13"
dependencies = [${dependencies}]

[tool.uv]
package = false

[tool.uv.sources]
${sources}
`;
}

function scriptPaths() {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const desktopDir = path.resolve(scriptDir, '..');
  const repoRoot = path.resolve(desktopDir, '..', '..');
  return {
    desktopDir,
    repoRoot,
    distroMemoryDir: path.join(repoRoot, 'distro', 'memory'),
    outputDir: path.join(desktopDir, 'src', 'skink-memory-runtime'),
  };
}

async function downloadFile(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to download ${url}: HTTP ${response.status}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

async function downloadAndVerifyUv(arch, destDir) {
  const { url, sha256: expectedSha256 } = resolveUvTarget(arch);
  console.log(`Downloading uv ${UV_VERSION} from ${url}`);
  const archiveBuffer = await downloadFile(url);
  const actualSha256 = sha256Hex(archiveBuffer);
  if (actualSha256 !== expectedSha256) {
    throw new Error(
      `uv ${UV_VERSION} archive checksum mismatch: expected ${expectedSha256}, got ${actualSha256}`
    );
  }

  const archivePath = path.join(destDir, 'uv.tar.gz');
  fs.writeFileSync(archivePath, archiveBuffer);
  const extractDir = path.join(destDir, 'uv-extract');
  fs.mkdirSync(extractDir, { recursive: true });
  execFileSync('tar', ['-xzf', archivePath, '-C', extractDir]);

  const uvBinary = findFileByName(extractDir, 'uv');
  if (!uvBinary) {
    throw new Error('Downloaded uv archive did not contain a uv binary');
  }
  return uvBinary;
}

function findFileByName(dir, name) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFileByName(entryPath, name);
      if (found) {
        return found;
      }
    } else if (entry.name === name) {
      return entryPath;
    }
  }
  return null;
}

function singleWheelIn(dir) {
  const wheel = fs.readdirSync(dir).find((name) => name.endsWith('.whl'));
  if (!wheel) {
    throw new Error(`uv build produced no wheel in ${dir}`);
  }
  return wheel;
}

function buildWheel(uv, sourceDir, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  execFileSync(uv, ['build', '--wheel', '--out-dir', outDir, sourceDir], { stdio: 'inherit' });
  return singleWheelIn(outDir);
}

function cloneHeamsAtRev(git, rev, destDir) {
  execFileSync('git', ['clone', '--quiet', git, destDir], { stdio: 'inherit' });
  execFileSync('git', ['checkout', '--quiet', rev], { cwd: destDir, stdio: 'inherit' });
}

const BUILD_ARTIFACT_NAMES = new Set(['build', '.venv', '__pycache__', '.pytest_cache']);

// `uv build` invokes setuptools, which builds in place in the given source
// directory. Build from a copy so distro/memory (a checked-in, hand-authored
// directory) doesn't pick up build/ and *.egg-info/ droppings.
function copySourceForBuild(sourceDir, destDir) {
  fs.cpSync(sourceDir, destDir, {
    recursive: true,
    filter: (src) => {
      const base = path.basename(src);
      return !BUILD_ARTIFACT_NAMES.has(base) && !base.endsWith('.egg-info');
    },
  });
}

export async function prepareMemoryRuntime({ arch, platform = process.platform }) {
  if (platform !== 'darwin') {
    throw new Error(`The memory runtime ships uv for macOS only; cannot prepare it on ${platform}`);
  }
  const { distroMemoryDir, outputDir } = scriptPaths();

  fs.rmSync(outputDir, { recursive: true, force: true });
  fs.mkdirSync(outputDir, { recursive: true });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skink-memory-runtime-'));
  try {
    const uvBinary = await downloadAndVerifyUv(arch, tmpDir);
    const binDir = path.join(outputDir, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    fs.copyFileSync(uvBinary, path.join(binDir, 'uv'));
    const pinnedUv = path.join(binDir, 'uv');
    fs.chmodSync(pinnedUv, 0o755);

    const sources = parseUvSources(
      fs.readFileSync(path.join(distroMemoryDir, 'pyproject.toml'), 'utf8')
    );
    const heamsPackages = ['heams', 'heams-memory-milamem', 'heams-memory-example'];
    const { git, rev } = sources.heams;
    for (const name of heamsPackages) {
      if (sources[name].git !== git || sources[name].rev !== rev) {
        throw new Error(
          `Expected ${name} to share heams's git source and rev; distro/memory/pyproject.toml has diverged`
        );
      }
    }

    const heamsCloneDir = path.join(tmpDir, 'heams-src');
    cloneHeamsAtRev(git, rev, heamsCloneDir);

    const wheelsDir = path.join(outputDir, 'wheels');
    fs.mkdirSync(wheelsDir, { recursive: true });

    const wheelFilenames = {};
    for (const name of heamsPackages) {
      const builtDir = path.join(tmpDir, `wheel-${name}`);
      const wheelName = buildWheel(
        pinnedUv,
        path.join(heamsCloneDir, sources[name].subdirectory),
        builtDir
      );
      fs.copyFileSync(path.join(builtDir, wheelName), path.join(wheelsDir, wheelName));
      wheelFilenames[name] = wheelName;
    }

    const skinkMemorySrcCopy = path.join(tmpDir, 'skink-memory-src');
    copySourceForBuild(distroMemoryDir, skinkMemorySrcCopy);
    const skinkMemoryBuildDir = path.join(tmpDir, 'wheel-skink-memory');
    const skinkMemoryWheel = buildWheel(pinnedUv, skinkMemorySrcCopy, skinkMemoryBuildDir);
    fs.copyFileSync(
      path.join(skinkMemoryBuildDir, skinkMemoryWheel),
      path.join(wheelsDir, skinkMemoryWheel)
    );
    wheelFilenames['skink-memory'] = skinkMemoryWheel;

    fs.writeFileSync(
      path.join(outputDir, 'pyproject.toml'),
      generateWrapperPyproject(wheelFilenames)
    );

    const baseLockPath = path.join(distroMemoryDir, 'uv.lock');
    const newLockPath = path.join(outputDir, 'uv.lock');
    fs.copyFileSync(baseLockPath, newLockPath);
    execFileSync(pinnedUv, ['lock'], { cwd: outputDir, stdio: 'inherit' });

    const differences = diffLockVersions(
      fs.readFileSync(baseLockPath, 'utf8'),
      fs.readFileSync(newLockPath, 'utf8')
    );
    if (differences.length > 0) {
      throw new Error(
        `skink-memory-runtime/uv.lock disagrees with distro/memory/uv.lock:\n${differences.join('\n')}`
      );
    }

    console.log(`Prepared ${outputDir}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function parseCliArch(argv) {
  const flagIndex = argv.indexOf('--arch');
  if (flagIndex !== -1 && argv[flagIndex + 1]) {
    return argv[flagIndex + 1];
  }
  return os.arch() === 'arm64' ? 'arm64' : 'x64';
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const arch = parseCliArch(process.argv.slice(2));
  prepareMemoryRuntime({ arch }).catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
