// Skink updates from the fork's rolling `nightly` prerelease (distro/nightly-builds.md), never
// from upstream goose, whose releases would replace Skink with stock goose. The tag never
// changes, so the version lives in the release name.
const owner = 'samuelcole';
const repo = 'goose';
const tag = 'nightly';

export const skinkUpdateFeed = {
  owner,
  repo,
  tag,
  bundleName: 'Skink',
  releaseApiUrl: `https://api.github.com/repos/${owner}/${repo}/releases/tags/${tag}`,
  nativeFeedUrl: `https://github.com/${owner}/${repo}/releases/download/${tag}`,
};
