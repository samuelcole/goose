import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntlTestWrapper } from '../../i18n/test-utils';

const openWebPaneByUser = vi.fn(async () => true);
vi.mock('../../acp/webPane', () => ({ openWebPaneByUser }));

const openExternal = vi.fn(async () => ({}));
Object.defineProperty(window, 'electron', {
  value: { openExternal, showMessageBox: vi.fn() },
  writable: true,
});

const { default: MarkdownContent } = await import('../MarkdownContent');
const { WebPaneLinks } = await import('./webPaneLinks');

function renderInChat(content: string) {
  render(
    <IntlTestWrapper>
      <WebPaneLinks sessionId="s1">
        <MarkdownContent content={content} />
      </WebPaneLinks>
    </IntlTestWrapper>
  );
  return screen.getByRole('link');
}

describe('links in a chat', () => {
  beforeEach(() => {
    openWebPaneByUser.mockClear();
    openExternal.mockClear();
  });

  it("open in the chat's web pane, as the user", () => {
    fireEvent.click(renderInChat('[Amtrak](https://www.amtrak.com/)'));

    expect(openWebPaneByUser).toHaveBeenCalledWith('s1', 'https://www.amtrak.com/');
    expect(openExternal).not.toHaveBeenCalled();
  });

  it.each([{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }])(
    'still go to the system browser with a modifier: %o',
    (modifier) => {
      fireEvent.click(renderInChat('[Amtrak](https://www.amtrak.com/)'), modifier);

      expect(openExternal).toHaveBeenCalledWith('https://www.amtrak.com/');
      expect(openWebPaneByUser).not.toHaveBeenCalled();
    }
  );

  it('that are not web pages still go to the system', () => {
    fireEvent.click(renderInChat('[Write](mailto:someone@example.com)'));

    expect(openExternal).toHaveBeenCalledWith('mailto:someone@example.com');
    expect(openWebPaneByUser).not.toHaveBeenCalled();
  });

  it('outside a chat still go to the system browser', () => {
    render(
      <IntlTestWrapper>
        <MarkdownContent content="[Amtrak](https://www.amtrak.com/)" />
      </IntlTestWrapper>
    );
    fireEvent.click(screen.getByRole('link'));

    expect(openExternal).toHaveBeenCalledWith('https://www.amtrak.com/');
    expect(openWebPaneByUser).not.toHaveBeenCalled();
  });
});
