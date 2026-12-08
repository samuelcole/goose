import { describe, expect, it } from 'vitest';
import {
  computeDevOnlyNames,
  diffLockVersions,
  generateWrapperPyproject,
  parseLockPackages,
  parseUvSources,
  resolveUvTarget,
  sha256Hex,
  prepareMemoryRuntime,
} from '../../scripts/prepare-memory-runtime.mjs';

describe('resolveUvTarget', () => {
  it('pins the arm64 target, URL and hash', () => {
    expect(resolveUvTarget('arm64')).toEqual({
      target: 'aarch64-apple-darwin',
      sha256: 'd905e1a64548255c3ed1235fc933e5f7d0d5b7351d2b458c715d47577fe1412c',
      url: 'https://github.com/astral-sh/uv/releases/download/0.13.12/uv-aarch64-apple-darwin.tar.gz',
    });
  });

  it('pins the x64 target, URL and hash', () => {
    expect(resolveUvTarget('x64')).toEqual({
      target: 'x86_64-apple-darwin',
      sha256: 'ed4e96c5b2c69dc1d3f0866ad5e3b659eeb6bd3e0f2dcf60b7c7d8fa39e77e72',
      url: 'https://github.com/astral-sh/uv/releases/download/0.13.12/uv-x86_64-apple-darwin.tar.gz',
    });
  });

  it('rejects an unsupported arch', () => {
    expect(() => resolveUvTarget('arm32')).toThrow(/Unsupported arch/);
  });
});

describe('sha256Hex', () => {
  it('hashes a buffer', () => {
    expect(sha256Hex(Buffer.from('hello'))).toBe(
      '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'
    );
  });
});

describe('parseUvSources', () => {
  it('parses the heams git sources from a pyproject.toml', () => {
    const pyproject = `[project]
name = "skink-memory"

[tool.uv.sources]
heams = { git = "https://github.com/milatechtransfer/heams", rev = "abc123", subdirectory = "python_package" }
heams-memory-milamem = { git = "https://github.com/milatechtransfer/heams", rev = "abc123", subdirectory = "memory_plugins/heams_memory_milamem" }
heams-memory-example = { git = "https://github.com/milatechtransfer/heams", rev = "abc123", subdirectory = "memory_plugins/heams_memory_example" }

[dependency-groups]
dev = ["pytest"]
`;

    expect(parseUvSources(pyproject)).toEqual({
      heams: {
        git: 'https://github.com/milatechtransfer/heams',
        rev: 'abc123',
        subdirectory: 'python_package',
      },
      'heams-memory-milamem': {
        git: 'https://github.com/milatechtransfer/heams',
        rev: 'abc123',
        subdirectory: 'memory_plugins/heams_memory_milamem',
      },
      'heams-memory-example': {
        git: 'https://github.com/milatechtransfer/heams',
        rev: 'abc123',
        subdirectory: 'memory_plugins/heams_memory_example',
      },
    });
  });

  it('returns an empty object when there is no sources table', () => {
    expect(parseUvSources('[project]\nname = "x"\n')).toEqual({});
  });
});

const BASE_LOCK = `version = 1
requires-python = ">=3.12.6"

[[package]]
name = "skink-memory"
version = "0.1.0"
source = { editable = "." }
dependencies = [
    { name = "heams" },
]

[package.dev-dependencies]
dev = [
    { name = "pytest" },
]

[[package]]
name = "heams"
version = "1.0.0"
source = { registry = "https://pypi.org/simple" }
dependencies = [
    { name = "packaging" },
]

[[package]]
name = "packaging"
version = "26.0"
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "pytest"
version = "9.2.0"
source = { registry = "https://pypi.org/simple" }
dependencies = [
    { name = "iniconfig" },
    { name = "packaging" },
]

[[package]]
name = "iniconfig"
version = "2.0.0"
source = { registry = "https://pypi.org/simple" }
`;

describe('parseLockPackages', () => {
  it('extracts name, version, root marker, dependencies and dev-dependencies', () => {
    const packages = parseLockPackages(BASE_LOCK);
    expect(packages).toEqual([
      {
        name: 'skink-memory',
        version: '0.1.0',
        isRoot: true,
        dependencies: ['heams'],
        devDependencies: ['pytest'],
      },
      {
        name: 'heams',
        version: '1.0.0',
        isRoot: false,
        dependencies: ['packaging'],
        devDependencies: [],
      },
      { name: 'packaging', version: '26.0', isRoot: false, dependencies: [], devDependencies: [] },
      {
        name: 'pytest',
        version: '9.2.0',
        isRoot: false,
        dependencies: ['iniconfig', 'packaging'],
        devDependencies: [],
      },
      { name: 'iniconfig', version: '2.0.0', isRoot: false, dependencies: [], devDependencies: [] },
    ]);
  });
});

describe('computeDevOnlyNames', () => {
  it('finds packages reachable only from the dev group', () => {
    const packages = parseLockPackages(BASE_LOCK);
    // pytest is dev-only; iniconfig is reachable only through pytest; packaging
    // is reachable from the main dependency graph too, so it isn't dev-only.
    expect(computeDevOnlyNames(packages)).toEqual(new Set(['pytest', 'iniconfig']));
  });
});

describe('diffLockVersions', () => {
  it('reports no differences when the new lock matches and drops only dev-only packages', () => {
    const newLock = `[[package]]
name = "skink-memory-runtime"
version = "0.1.0"
source = { editable = "." }

[[package]]
name = "skink-memory"
version = "0.1.0"
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "heams"
version = "1.0.0"
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "packaging"
version = "26.0"
source = { registry = "https://pypi.org/simple" }
`;

    expect(diffLockVersions(BASE_LOCK, newLock)).toEqual([]);
  });

  it('reports a version mismatch', () => {
    const newLock = `[[package]]
name = "packaging"
version = "27.0"
source = { registry = "https://pypi.org/simple" }
`;

    expect(diffLockVersions(BASE_LOCK, newLock)).toContain(
      'packaging: base has 26.0, new lock has 27.0'
    );
  });

  it('reports a non-dev package missing from the new lock', () => {
    expect(diffLockVersions(BASE_LOCK, '')).toContain(
      'heams: missing from the new lock (base has 1.0.0)'
    );
  });

  it('reports a package the new lock has but the base lock does not', () => {
    const newLock = `[[package]]
name = "mystery"
version = "1.0.0"
source = { registry = "https://pypi.org/simple" }
`;

    expect(diffLockVersions(BASE_LOCK, newLock)).toContain(
      'mystery: in the new lock at 1.0.0 but not in the base lock'
    );
  });
});

describe('generateWrapperPyproject', () => {
  it('matches the agreed wrapper template', () => {
    const toml = generateWrapperPyproject({
      'skink-memory': 'skink_memory-0.1.0-py3-none-any.whl',
      heams: 'heams-1.0.0-py3-none-any.whl',
      'heams-memory-milamem': 'heams_memory_milamem-1.0.0-py3-none-any.whl',
      'heams-memory-example': 'heams_memory_example-1.0.0-py3-none-any.whl',
    });

    expect(toml).toBe(`[project]
name = "skink-memory-runtime"
version = "0.1.0"
requires-python = ">=3.12.6,<3.13"
dependencies = ["skink-memory", "heams", "heams-memory-milamem", "heams-memory-example"]

[tool.uv]
package = false

[tool.uv.sources]
skink-memory = { path = "wheels/skink_memory-0.1.0-py3-none-any.whl" }
heams = { path = "wheels/heams-1.0.0-py3-none-any.whl" }
heams-memory-milamem = { path = "wheels/heams_memory_milamem-1.0.0-py3-none-any.whl" }
heams-memory-example = { path = "wheels/heams_memory_example-1.0.0-py3-none-any.whl" }
`);
  });

  it('throws when a wheel filename is missing', () => {
    expect(() => generateWrapperPyproject({ heams: 'heams-1.0.0-py3-none-any.whl' })).toThrow(
      /Missing wheel filename for skink-memory/
    );
  });
});

describe('prepareMemoryRuntime', () => {
  it('refuses to prepare a macOS runtime on another platform, before downloading anything', async () => {
    await expect(prepareMemoryRuntime({ arch: 'x64', platform: 'linux' })).rejects.toThrow(/macOS/);
  });
});
