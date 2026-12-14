// The maintainer chose this address for colleagues' feedback, knowing it ships in every build.
export const SKINK_FEEDBACK_EMAIL = 'sam@mozilla.org';

// encodeURIComponent, not URLSearchParams: mail apps show URLSearchParams' "+" literally.
export function feedbackMailto(subject: string, body: string): string {
  return `mailto:${SKINK_FEEDBACK_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

export function bugReportMailto(version: string): string {
  return feedbackMailto(
    'Skink bug',
    `Version: ${version}\n\nWhat happened:\n\nWhat you expected:\n`
  );
}

export function ideaMailto(version: string): string {
  return feedbackMailto('Skink idea', `Version: ${version}\n\nWhat you'd like Skink to do:\n`);
}
