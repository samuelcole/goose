import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IntlTestWrapper } from '../../../i18n/test-utils';
import McpAppRenderer from '../McpAppRenderer';

vi.mock('@mcp-ui/client', () => ({
  AppBridge: class {
    onmessage = null;
    connect = vi.fn(() => new Promise(() => {}));
    close = vi.fn();
  },
  PostMessageTransport: class {},
}));

vi.mock('../../../acp/mcp-apps', () => ({
  readMcpAppResource: vi.fn(() => new Promise(() => {})),
  callMcpAppTool: vi.fn(),
}));

vi.mock('../../../contexts/ThemeContext', () => ({
  useTheme: () => ({ resolvedTheme: 'light', mcpHostStyles: {} }),
}));

vi.mock('../../settings/extensions/subcomponents/ExtensionList', () => ({
  formatExtensionName: (name: string) => name,
}));

vi.mock('../../FlyingBird', () => ({ default: () => <div data-testid="goose-flying-bird" /> }));

describe('McpAppRenderer while the app loads', () => {
  const electron = window.electron as unknown as Record<string, unknown>;

  beforeEach(() => {
    electron.getAcpUrl = vi.fn(async () => 'ws://127.0.0.1:3000/acp');
    electron.getSecretKey = vi.fn(async () => 'secret');
    window.matchMedia = vi
      .fn()
      .mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia;
    window.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });

  afterEach(() => {
    delete electron.getAcpUrl;
    delete electron.getSecretKey;
  });

  it("shows the skink, not goose's flying bird", () => {
    render(
      <McpAppRenderer
        resourceUri="ui://bench/app"
        extensionName="bench"
        sessionId="session-a"
        displayMode="inline"
      />,
      { wrapper: IntlTestWrapper }
    );

    expect(screen.queryByTestId('goose-flying-bird')).toBeNull();
    expect(screen.getByTestId('skink-logo')).toBeInTheDocument();
  });
});
