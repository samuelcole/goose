import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { gooseConfigDir, installWebSearchSkill, WEB_SEARCH_SKILL } from './webSearchSkill';

describe('gooseConfigDir', () => {
  it('follows goose: GOOSE_PATH_ROOT, then XDG_CONFIG_HOME, then ~/.config/goose', () => {
    expect(gooseConfigDir({ GOOSE_PATH_ROOT: '/r', XDG_CONFIG_HOME: '/x' }, 'darwin', '/h')).toBe(
      '/r/config'
    );
    expect(gooseConfigDir({ XDG_CONFIG_HOME: '/x' }, 'darwin', '/h')).toBe('/x/goose');
    expect(gooseConfigDir({}, 'darwin', '/h')).toBe('/h/.config/goose');
  });

  it("ignores a relative XDG_CONFIG_HOME, as goose's directory crate does", () => {
    expect(gooseConfigDir({ XDG_CONFIG_HOME: 'rel' }, 'linux', '/h')).toBe('/h/.config/goose');
  });

  it('ignores a relative GOOSE_PATH_ROOT, as goose does', () => {
    expect(gooseConfigDir({ GOOSE_PATH_ROOT: 'rel' }, 'darwin', '/h')).toBe('/h/.config/goose');
  });

  it("doesn't guess on Windows, where goose's folder isn't verified", () => {
    expect(gooseConfigDir({}, 'win32', 'C:\\Users\\u')).toBeUndefined();
  });
});

describe('installWebSearchSkill', () => {
  let configDir: string;
  let skillFile: string;

  beforeEach(async () => {
    configDir = await mkdtemp(path.join(tmpdir(), 'skink-skill-'));
    skillFile = path.join(configDir, 'skills', 'web-search', 'SKILL.md');
  });

  afterEach(async () => {
    await rm(configDir, { recursive: true, force: true });
  });

  it('searches in the pane, with no shell command, and answers from the opened page', async () => {
    await expect(installWebSearchSkill(configDir)).resolves.toBe('installed');

    const written = await readFile(skillFile, 'utf8');
    expect(written).toBe(WEB_SEARCH_SKILL);
    expect(written).toMatch(/^---\nname: web-search\n/);
    expect(written).toMatch(
      /^description: Search the web by opening Google in the web pane with pages__webpane_open/m
    );
    expect(written).toContain('pages__webpane_open');
    expect(written).toContain('https://www.google.com/search?udm=14&q=<query>');
    expect(written).toMatch(
      /never answer from the results page|answer from (that|the opened) page/i
    );
    expect(written).toMatch(/captcha/i);
    expect(written).not.toMatch(/```bash|uvx|curl|ddgs/);
    expect(written).toContain('managed-by: skink');
  });

  it('leaves its own current copy alone, and rewrites a stale one', async () => {
    await installWebSearchSkill(configDir);
    await expect(installWebSearchSkill(configDir)).resolves.toBe('unchanged');

    await writeFile(skillFile, '---\nname: web-search\nmetadata:\n  managed-by: skink\n---\nold\n');
    await expect(installWebSearchSkill(configDir)).resolves.toBe('updated');
    expect(await readFile(skillFile, 'utf8')).toBe(WEB_SEARCH_SKILL);
  });

  it('never overwrites a web-search skill the user wrote', async () => {
    const theirs = '---\nname: web-search\ndescription: mine\n---\nmy own search\n';
    await mkdir(path.dirname(skillFile), { recursive: true });
    await writeFile(skillFile, theirs);

    await expect(installWebSearchSkill(configDir)).resolves.toBe('kept-user-skill');
    expect(await readFile(skillFile, 'utf8')).toBe(theirs);
  });

  it('counts the mark only in the frontmatter, so a skill that quotes it stays the user’s', async () => {
    const theirs =
      '---\nname: web-search\ndescription: mine\n---\nSkink marks its copy with\nmanaged-by: skink\n';
    await mkdir(path.dirname(skillFile), { recursive: true });
    await writeFile(skillFile, theirs);

    await expect(installWebSearchSkill(configDir)).resolves.toBe('kept-user-skill');
    expect(await readFile(skillFile, 'utf8')).toBe(theirs);
  });

  it("doesn't write when it can't read what's there", async () => {
    await mkdir(skillFile, { recursive: true });

    await expect(installWebSearchSkill(configDir)).rejects.toThrow();
  });
});
